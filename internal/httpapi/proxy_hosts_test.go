package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/afdaan/proxy-manager/internal/store"
)

func TestWriteProxyHostErrorUsesValidationSentinelOnly(t *testing.T) {
	t.Parallel()

	server := Server{}

	t.Run("validation sentinel returns 400 with clean message", func(t *testing.T) {
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, "/api/v1/proxy-hosts", nil)
		err := fmt.Errorf("%w: at least one upstream is required", store.ErrValidation)

		if !server.writeProxyHostError(recorder, request, err) {
			t.Fatal("expected error to be handled")
		}
		if recorder.Code != http.StatusBadRequest {
			t.Fatalf("expected 400, got %d", recorder.Code)
		}
		if !strings.Contains(recorder.Body.String(), "at least one upstream is required") {
			t.Fatalf("unexpected body: %s", recorder.Body.String())
		}
	})

	t.Run("database error containing invalid does not leak as 400", func(t *testing.T) {
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, "/api/v1/proxy-hosts", nil)
		err := errors.New(`ERROR: invalid input syntax for type uuid: "bad" (SQLSTATE 22P02)`)

		if !server.writeProxyHostError(recorder, request, err) {
			t.Fatal("expected error to be handled")
		}
		if recorder.Code != http.StatusInternalServerError {
			t.Fatalf("expected 500, got %d", recorder.Code)
		}
		if strings.Contains(recorder.Body.String(), "SQLSTATE") || strings.Contains(recorder.Body.String(), "uuid") {
			t.Fatalf("leaked internal database error: %s", recorder.Body.String())
		}
	})
}

func TestProxyRequestsRejectsNonAdmin(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/v1/proxy-hosts/example/requests", nil)
	req = req.WithContext(context.WithValue(req.Context(), authContextKey{}, authContext{}))
	resp := httptest.NewRecorder()
	Server{}.proxyRequests(resp, req)
	if resp.Code != http.StatusForbidden {
		t.Fatalf("unexpected status %d", resp.Code)
	}
}
