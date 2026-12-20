package httpapi

import (
	"context"
	"errors"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/afdaan/proxy-manager/internal/model"
)

func TestReconcilerCertificateClientTimeoutCoversCertbot(t *testing.T) {
	t.Parallel()

	reconciler := NewReconciler(nil, filepath.Join(t.TempDir(), "agent.sock"), "token")
	if reconciler.certClient.Timeout < 2*time.Minute+15*time.Second {
		t.Fatalf("expected certificate client timeout > 2m15s, got %v", reconciler.certClient.Timeout)
	}
	if reconciler.client.Timeout >= reconciler.certClient.Timeout {
		t.Fatalf("expected normal client timeout (%v) shorter than cert timeout (%v)", reconciler.client.Timeout, reconciler.certClient.Timeout)
	}
}

func TestSafeCertificateErrorRedactsInternalOutput(t *testing.T) {
	t.Parallel()

	message := safeCertificateError(errors.New("issue certificate: exit status 1: /etc/letsencrypt/accounts/secret dns challenge failed"))
	if strings.Contains(message, "/etc/letsencrypt") || strings.Contains(message, "secret") {
		t.Fatalf("internal detail leaked: %q", message)
	}
	if !strings.Contains(message, "DNS") {
		t.Fatalf("expected actionable DNS hint, got %q", message)
	}
}

func TestAgentValidationErrorIsNotRetried(t *testing.T) {
	t.Parallel()

	socket := filepath.Join(t.TempDir(), "agent.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatalf("listen on agent socket: %v", err)
	}
	server := &http.Server{Handler: http.HandlerFunc(func(response http.ResponseWriter, _ *http.Request) {
		writeJSON(response, http.StatusUnprocessableEntity, map[string]string{"error": "invalid generated configuration"})
	})}
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(func() { _ = server.Close() })

	reconciler := NewReconciler(nil, socket, "token")
	err = reconciler.callAgent(context.Background(), "/v1/deployments/validate", model.GatewayConfig{})
	var failure *agentCallError
	if !errors.As(err, &failure) {
		t.Fatalf("expected agent call error, got %v", err)
	}
	if failure.retryable {
		t.Fatal("validation error must require user correction")
	}
}

func TestUnavailableAgentIsRetried(t *testing.T) {
	t.Parallel()

	reconciler := NewReconciler(nil, filepath.Join(t.TempDir(), "missing.sock"), "token")
	err := reconciler.callAgent(context.Background(), "/v1/deployments/validate", model.GatewayConfig{})
	var failure *agentCallError
	if !errors.As(err, &failure) {
		t.Fatalf("expected agent call error, got %v", err)
	}
	if !failure.retryable {
		t.Fatal("unavailable agent must be retried")
	}
}
