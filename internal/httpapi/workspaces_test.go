package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMemberUpdateRequiresExplicitRoleAndVersion(t *testing.T) {
	// A missing or null role must never be interpreted as a removal.
	for _, body := range []string{
		`{"email":"user@example.com","version":2}`,
		`{"email":"user@example.com","roleId":null,"version":2}`,
		`{"email":"user@example.com","roleId":""}`,
		`{"email":"user@example.com","roleId":"","version":1,"platformAdmin":true}`,
	} {
		out := httptest.NewRecorder()
		Server{}.setWorkspaceMember(out, httptest.NewRequest(http.MethodPut, "/", strings.NewReader(body)))
		if out.Code != http.StatusBadRequest {
			t.Fatalf("%s: got %d", body, out.Code)
		}
	}
}
