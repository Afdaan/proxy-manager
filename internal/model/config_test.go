package model

import "testing"

func TestSiteValidateRejectsControlCharactersInName(t *testing.T) {
	t.Parallel()

	for _, name := range []string{"App\ninclude /etc/passwd;", "App\r\nBad", "App\x00Name"} {
		site := Site{
			ID:        "app",
			Name:      name,
			Enabled:   true,
			Domains:   []string{"app.example.com"},
			Upstreams: []Upstream{{URL: "http://192.168.1.10:8080"}},
		}
		if err := site.Validate(); err == nil {
			t.Fatalf("expected name %q to be rejected", name)
		}
	}
}

func TestSiteValidateNormalizesDomainsAndKeepsPrimaryFirst(t *testing.T) {
	t.Parallel()

	site := Site{
		ID:        "cloud",
		Name:      "cloud.example.com",
		Enabled:   true,
		Domains:   []string{"CLOUD.Example.COM.", "www.cloud.example.com", "a.cloud.example.com", "cloud.example.com"},
		Upstreams: []Upstream{{URL: "http://192.168.1.11:8080"}},
	}
	if err := site.Validate(); err != nil {
		t.Fatalf("expected valid site, got %v", err)
	}
	want := []string{"cloud.example.com", "a.cloud.example.com", "www.cloud.example.com"}
	if len(site.Domains) != len(want) {
		t.Fatalf("expected %v, got %v", want, site.Domains)
	}
	for i := range want {
		if site.Domains[i] != want[i] {
			t.Fatalf("expected %v, got %v", want, site.Domains)
		}
	}
}

func TestUpstreamValidateHomelabDestinations(t *testing.T) {
	t.Parallel()

	valid := []struct {
		url    string
		scheme string
	}{
		{"http://192.168.1.11:8080", "http"},
		{"http://192.168.1.12", "http"},
		{"https://proxmox.lan:8006", "https"},
		{"http://[::1]:3000", "http"},
		{"https://[fd00::10]:8443", "https"},
		{"http://my_app.lan:3000", "http"},
		{"http://nas.local.:8080", "http"},
	}
	for _, tc := range valid {
		upstream := Upstream{URL: tc.url}
		scheme, err := upstream.Validate()
		if err != nil {
			t.Errorf("expected %q valid, got %v", tc.url, err)
		}
		if scheme != tc.scheme {
			t.Errorf("expected scheme %q for %q, got %q", tc.scheme, tc.url, scheme)
		}
	}

	invalid := []string{
		"ftp://192.168.1.11:21",
		"http://:8080",
		"http://192.168.1.11:0",
		"http://192.168.1.11:70000",
		"http://192.168.1.11:8080/subpath",
		"http://user:pass@192.168.1.11:8080",
		"http://192.168.1.11:8080?x=1",
		"http://192.168.1.11:8080#frag",
		"http://192.168.1.11;bad:8080",
		"http://[nas:8080]",
		"http://[nas:8080]:3000",
		"http://[::invalid]:8080",
		"http://-bad.lan:8080",
		"http://bad..lan:8080",
		"http://nas.local..:8080",
		"http://.:8080",
		"http://192.168.1.11:",
		"http://[::1]:",
	}
	for _, raw := range invalid {
		upstream := Upstream{URL: raw}
		if _, err := upstream.Validate(); err == nil {
			t.Errorf("expected %q to be rejected", raw)
		}
	}
}

func TestSiteValidateRejectsAllBackupUpstreams(t *testing.T) {
	t.Parallel()

	allBackup := Site{
		ID:      "media",
		Name:    "media.example.com",
		Enabled: true,
		Domains: []string{"media.example.com"},
		Upstreams: []Upstream{
			{URL: "http://192.168.1.22:8096", Backup: true},
			{URL: "http://192.168.1.23:8096", Backup: true},
		},
	}
	if err := allBackup.Validate(); err == nil {
		t.Fatal("expected all-backup upstream pool to be rejected")
	}

	mixed := allBackup
	mixed.Upstreams = []Upstream{
		{URL: "http://192.168.1.22:8096", Backup: false},
		{URL: "http://192.168.1.23:8096", Backup: true},
	}
	if err := mixed.Validate(); err != nil {
		t.Fatalf("expected pool with one non-backup upstream to pass, got %v", err)
	}
}

func TestAccessPolicyAddresses(t *testing.T) {
	policy := AccessPolicy{AllowedCIDRs: []string{" 192.168.1.0/24 ", "2001:db8::1"}, DeniedCIDRs: []string{"192.168.1.50", "fd00::/64"}}
	if err := policy.Validate(); err != nil || policy.AllowedCIDRs[0] != "192.168.1.0/24" {
		t.Fatalf("valid IP rules: %+v, %v", policy, err)
	}
	for _, value := range []string{"", "all", "10.0.0.5/24", "10.0.0.1; deny all", "fe80::1%eth0", "::ffff:192.0.2.1", "192.0.2.0/33"} {
		if (AccessPolicy{DeniedCIDRs: []string{value}}).Validate() == nil {
			t.Errorf("accepted invalid rule %q", value)
		}
	}
}
