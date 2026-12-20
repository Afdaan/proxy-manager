package agent

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"net/mail"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/afdaan/proxy-manager/internal/model"
)

type CertificateRequest struct {
	Domains []string `json:"domains"`
	Email   string   `json:"email"`
	Staging bool     `json:"staging"`
}

type CertificateStatus struct {
	Exists    bool      `json:"exists"`
	ExpiresAt time.Time `json:"expiresAt,omitempty"`
	NotBefore time.Time `json:"notBefore,omitempty"`
	Domains   []string  `json:"domains,omitempty"`
	Issuer    string    `json:"issuer,omitempty"`
}

type CertificateManager struct {
	Runner         CommandRunner
	CertbotBinary  string
	ACMEWebroot    string
	CertsDir       string
	CommandTimeout time.Duration
}

func (manager CertificateManager) Issue(ctx context.Context, request CertificateRequest) error {
	if manager.Runner == nil {
		return errors.New("command runner is required")
	}
	email := strings.TrimSpace(request.Email)
	address, err := mail.ParseAddress(email)
	if err != nil || address.Address != email {
		return errors.New("certificate request requires a valid email")
	}
	domains, err := normalizeCertificateDomains(request.Domains)
	if err != nil {
		return err
	}
	if err := manager.ensureWebroot(); err != nil {
		return fmt.Errorf("prepare ACME webroot: %w", err)
	}

	primary := domains[0]
	arguments := []string{
		"certonly",
		"--webroot",
		"--webroot-path", manager.webroot(),
		"--non-interactive",
		"--agree-tos",
		"--keep-until-expiring",
		// The reconciler handles activation. Directory hooks belong to scheduled renewals.
		"--no-directory-hooks",
		"--cert-name", primary,
		"--email", email,
	}
	if request.Staging {
		arguments = append(arguments, "--staging")
	}
	for _, domain := range domains {
		arguments = append(arguments, "--domain", domain)
	}

	commandContext, cancel := context.WithTimeout(ctx, manager.timeout())
	defer cancel()
	if err := manager.Runner.Run(commandContext, manager.binary(), arguments...); err != nil {
		return fmt.Errorf("issue certificate: %w", err)
	}
	if err := manager.verifyIssuedFiles(domains); err != nil {
		return fmt.Errorf("verify issued certificate: %w", err)
	}
	return nil
}

func (manager CertificateManager) Status(rawDomain string) (CertificateStatus, error) {
	fullchainPath, err := manager.certFilePath(rawDomain, "fullchain.pem")
	if err != nil {
		return CertificateStatus{}, err
	}
	contents, err := os.ReadFile(fullchainPath)
	if errors.Is(err, os.ErrNotExist) {
		return CertificateStatus{Exists: false}, nil
	}
	if err != nil {
		return CertificateStatus{}, fmt.Errorf("read certificate: %w", err)
	}
	block, _ := pem.Decode(contents)
	if block == nil || block.Type != "CERTIFICATE" {
		return CertificateStatus{}, errors.New("certificate file does not contain a PEM certificate")
	}
	certificate, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return CertificateStatus{}, fmt.Errorf("parse certificate: %w", err)
	}
	return CertificateStatus{
		Exists:    true,
		ExpiresAt: certificate.NotAfter.UTC(),
		NotBefore: certificate.NotBefore.UTC(),
		Domains:   slices.Clone(certificate.DNSNames),
		Issuer:    certificate.Issuer.CommonName,
	}, nil
}

func (manager CertificateManager) verifyIssuedFiles(domains []string) error {
	dir := filepath.Join(manager.certsDir(), domains[0])
	pair, err := tls.LoadX509KeyPair(filepath.Join(dir, "fullchain.pem"), filepath.Join(dir, "privkey.pem"))
	if err != nil {
		return err
	}
	leaf, err := x509.ParseCertificate(pair.Certificate[0])
	if err != nil {
		return err
	}
	now := time.Now()
	if now.Before(leaf.NotBefore) || !now.Before(leaf.NotAfter) {
		return errors.New("certificate outside validity period")
	}
	for _, domain := range domains {
		if err := leaf.VerifyHostname(domain); err != nil {
			return err
		}
	}
	return nil
}

func (manager CertificateManager) certFilePath(rawDomain, filename string) (string, error) {
	domain, err := model.NormalizeDomain(rawDomain)
	if err != nil {
		return "", err
	}
	root := filepath.Clean(manager.certsDir())
	target := filepath.Join(root, domain, filename)
	if filepath.Dir(filepath.Dir(target)) != root {
		return "", errors.New("certificate path escapes live directory")
	}
	return target, nil
}

func (manager CertificateManager) ensureWebroot() error {
	webroot := manager.webroot()
	if err := os.MkdirAll(webroot, 0o755); err != nil {
		return err
	}
	return os.Chmod(webroot, 0o755)
}

func normalizeCertificateDomains(raw []string) ([]string, error) {
	if len(raw) == 0 || len(raw) > 20 {
		return nil, errors.New("certificate request requires 1 to 20 domains")
	}
	primary, err := model.NormalizeDomain(raw[0])
	if err != nil {
		return nil, err
	}
	aliases := make([]string, 0, len(raw)-1)
	for _, value := range raw[1:] {
		domain, err := model.NormalizeDomain(value)
		if err != nil {
			return nil, err
		}
		if domain != primary {
			aliases = append(aliases, domain)
		}
	}
	slices.Sort(aliases)
	aliases = slices.Compact(aliases)
	return append([]string{primary}, aliases...), nil
}

func (manager CertificateManager) binary() string {
	if manager.CertbotBinary == "" {
		return "/usr/bin/certbot"
	}
	return manager.CertbotBinary
}

func (manager CertificateManager) webroot() string {
	if manager.ACMEWebroot == "" {
		return "/var/lib/proxy-manager/acme"
	}
	return manager.ACMEWebroot
}

func (manager CertificateManager) certsDir() string {
	if manager.CertsDir == "" {
		return "/etc/letsencrypt/live"
	}
	return manager.CertsDir
}

func (manager CertificateManager) timeout() time.Duration {
	if manager.CommandTimeout == 0 {
		return 2 * time.Minute
	}
	return manager.CommandTimeout
}
