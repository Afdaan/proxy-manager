package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestProbe(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "HEAD" || r.Host != "example.org" || r.URL.Path != "/" {
			t.Error("unexpected request")
		}
		w.Header().Set("Location", "/private")
		w.WriteHeader(302)
	}))
	defer srv.Close()
	result := probe(t.Context(), "example.org", srv.URL)
	if result.Status != "online" || result.HTTPStatus != 302 {
		t.Fatal(result)
	}
	result = probe(t.Context(), "example.org", strings.Replace(srv.URL, "http:", "https:", 1))
	if result.Status != "offline" || !strings.Contains(result.Message, "received HTTP.") {
		t.Fatal(result)
	}
}
