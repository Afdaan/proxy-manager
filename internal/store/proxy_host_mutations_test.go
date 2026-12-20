package store

import "testing"

func TestAutomaticTLSDomainsChangedDetectsPrimaryAliasSwap(t *testing.T) {
	t.Parallel()

	if automaticTLSDomainsChanged("app.example.com", []string{"alt.example.com"}, []string{"app.example.com", "alt.example.com"}) {
		t.Fatal("expected identical primary and aliases to be allowed")
	}
	if !automaticTLSDomainsChanged("app.example.com", []string{"alt.example.com"}, []string{"alt.example.com", "app.example.com"}) {
		t.Fatal("expected primary/alias swap to be rejected")
	}
	if !automaticTLSDomainsChanged("app.example.com", []string{"alt.example.com"}, []string{"app.example.com"}) {
		t.Fatal("expected alias removal to be rejected")
	}
	if !automaticTLSDomainsChanged("app.example.com", nil, []string{"app.example.com", "alt.example.com"}) {
		t.Fatal("expected alias addition to be rejected")
	}
}
