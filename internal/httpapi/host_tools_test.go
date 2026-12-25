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

func TestDiagnosticsRedirectBoundary(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Set-Cookie", "secret")
		w.Header().Set("Content-Type", "text/plain")
		if r.URL.RawQuery != "" {
			t.Error("query forwarded")
		}
		if r.URL.Path == "/" {
			w.Header().Set("Location", "/next?token=secret")
		} else {
			w.Header().Set("Location", "http://127.0.0.1:1/blocked")
		}
		w.WriteHeader(302)
	}))
	defer srv.Close()
	d := diagnosticReport{Headers: make(map[string]string)}
	result := inspectUpstream(t.Context(), "example.org", srv.URL, &d)
	if result.HTTPStatus != 302 || len(d.Redirects) != 2 || d.Redirects[0] != srv.URL+"/next" || d.Headers["Set-Cookie"] != "" || d.Headers["Content-Type"] != "text/plain" || !strings.Contains(d.Notice, "external") {
		t.Fatalf("%+v %+v", result, d)
	}
}
