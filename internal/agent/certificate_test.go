package agent

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

type certIssuingRunner struct {
	recordingRunner
	certsDir string
	primary  string
}

func (runner *certIssuingRunner) Run(ctx context.Context, name string, arguments ...string) error {
	if err := runner.recordingRunner.Run(ctx, name, arguments...); err != nil {
		return err
	}
	if runner.certsDir != "" && runner.primary != "" {
		writeTestCertificate(runner.certsDir, runner.primary, time.Now().UTC().Add(60*24*time.Hour))
	}
	return nil
}

func TestCertificateIssueKeepsPrimaryFirstWithCertNameAndReadableWebroot(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	webroot := filepath.Join(root, "acme")
	certsDir := filepath.Join(root, "live")
	runner := &certIssuingRunner{certsDir: certsDir, primary: "app.example.com"}
	manager := CertificateManager{
		Runner:        runner,
		CertbotBinary: "/usr/bin/certbot",
		ACMEWebroot:   webroot,
		CertsDir:      certsDir,
	}
	request := CertificateRequest{
		Domains: []string{"app.example.com", "www.example.com", "api.example.com", "app.example.com"},
		Email:   "admin@example.com",
		Staging: true,
	}

	if err := manager.Issue(context.Background(), request); err != nil {
		t.Fatalf("issue certificate: %v", err)
	}
	if len(runner.commands) != 1 {
		t.Fatalf("expected one certbot command, got %d", len(runner.commands))
	}
	command := runner.commands[0]
	if command.name != "/usr/bin/certbot" {
		t.Fatalf("unexpected command %q", command.name)
	}
	if !containsSequence(command.arguments, []string{"--cert-name", "app.example.com"}) {
		t.Fatalf("missing --cert-name primary in %v", command.arguments)
	}
	expectedDomains := []string{
		"--domain", "app.example.com",
		"--domain", "api.example.com",
		"--domain", "www.example.com",
	}
	if !containsSequence(command.arguments, expectedDomains) {
		t.Fatalf("expected primary first and sorted unique aliases in %v", command.arguments)
	}
	if !slices.Contains(command.arguments, "--no-directory-hooks") {
		t.Fatal("manual issuance must not reload nginx outside reconciliation")
	}
	if !slices.Contains(command.arguments, "--staging") {
		t.Fatalf("missing staging argument in %v", command.arguments)
	}
	info, err := os.Stat(webroot)
	if err != nil {
		t.Fatalf("stat webroot: %v", err)
	}
	if info.Mode().Perm()&0o005 != 0o005 {
		t.Fatalf("expected webroot readable/traversable by nginx, got mode %o", info.Mode().Perm())
	}
}

func TestCertificateIssueFailsIfIssuedFilesAreMissing(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	manager := CertificateManager{
		Runner:      &recordingRunner{},
		ACMEWebroot: filepath.Join(root, "acme"),
		CertsDir:    filepath.Join(root, "live"),
	}
	err := manager.Issue(context.Background(), CertificateRequest{
		Domains: []string{"app.example.com"},
		Email:   "admin@example.com",
	})
	if err == nil {
		t.Fatal("expected missing issued certificate files to fail")
	}
}

func TestCertificateStatusReadsActualExpiryAndHandlesMissing(t *testing.T) {
	t.Parallel()

	certsDir := filepath.Join(t.TempDir(), "live")
	manager := CertificateManager{CertsDir: certsDir}

	missing, err := manager.Status("missing.example.com")
	if err != nil {
		t.Fatalf("missing cert should not error: %v", err)
	}
	if missing.Exists {
		t.Fatal("expected missing cert to report Exists=false")
	}

	expiry := time.Now().UTC().Add(45 * 24 * time.Hour).Truncate(time.Second)
	writeTestCertificate(certsDir, "app.example.com", expiry)

	status, err := manager.Status("app.example.com")
	if err != nil {
		t.Fatalf("read cert status: %v", err)
	}
	if !status.Exists {
		t.Fatal("expected Exists=true")
	}
	if !status.ExpiresAt.Equal(expiry) {
		t.Fatalf("expected expiry %v, got %v", expiry, status.ExpiresAt)
	}
	if !slices.Contains(status.Domains, "app.example.com") {
		t.Fatalf("expected DNS SAN app.example.com, got %v", status.Domains)
	}
}

func TestVerifyIssuedCertificateRejectsMissingAliasAndExpiry(t *testing.T) {
	manager := CertificateManager{CertsDir: t.TempDir()}
	domain := "app.example.com"
	writeTestCertificate(manager.CertsDir, domain, time.Now().Add(time.Hour))
	if manager.verifyIssuedFiles([]string{domain, "uncovered.example.com"}) == nil {
		t.Fatal("accepted missing alias")
	}
	writeTestCertificate(manager.CertsDir, domain, time.Now().Add(-time.Minute))
	if manager.verifyIssuedFiles([]string{domain}) == nil {
		t.Fatal("accepted expired certificate")
	}
}

func TestCertificateIssueRejectsInvalidDomain(t *testing.T) {
	t.Parallel()

	runner := &recordingRunner{}
	manager := CertificateManager{Runner: runner}
	request := CertificateRequest{Domains: []string{"$(touch /tmp/nope)"}, Email: "admin@example.com"}

	if err := manager.Issue(context.Background(), request); err == nil {
		t.Fatal("expected invalid domain to fail")
	}
	if len(runner.commands) != 0 {
		t.Fatal("invalid input reached command runner")
	}
}

func writeTestCertificate(certsDir, domain string, notAfter time.Time) {
	dir := filepath.Join(certsDir, domain)
	_ = os.MkdirAll(dir, 0o755)
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: domain},
		NotBefore:    time.Now().UTC().Add(-time.Hour),
		NotAfter:     notAfter,
		DNSNames:     []string{domain, "www.example.com", "api.example.com"},
	}
	der, _ := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyDER, _ := x509.MarshalECPrivateKey(key)
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
	_ = os.WriteFile(filepath.Join(dir, "fullchain.pem"), certPEM, 0o644)
	_ = os.WriteFile(filepath.Join(dir, "privkey.pem"), keyPEM, 0o600)
}

func containsSequence(values, sequence []string) bool {
	if len(sequence) > len(values) {
		return false
	}
	for index := 0; index <= len(values)-len(sequence); index++ {
		if slices.Equal(values[index:index+len(sequence)], sequence) {
			return true
		}
	}
	return false
}
