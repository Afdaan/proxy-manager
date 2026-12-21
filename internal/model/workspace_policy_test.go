package model

import (
	"net/netip"
	"testing"
)

func TestWorkspacePolicy(t *testing.T) {
	p := WorkspacePolicy{
		AllowedNetworks: []string{"192.168.255.0/24", "fd01::10"},
		AllowedPorts:    []string{"80", "8000-8080"},
		AllowedDomains:  []string{"*.School.Example.org", "exact.example.org"},
	}
	protected := []netip.Prefix{netip.MustParsePrefix("192.168.255.1/32")}
	site := Site{
		Domains:   []string{"exam.school.example.org", "a.b.school.example.org", "EXACT.example.org."},
		Upstreams: []Upstream{{URL: "http://192.168.255.10:8080"}, {URL: "http://[fd01::10]", Backup: true}},
	}
	check := func(ok bool) {
		t.Helper()
		if err := p.Check(site, protected); (err == nil) != ok {
			t.Fatalf("allowed=%v expected %v: %v", err == nil, ok, err)
		}
	}
	check(true)
	for _, d := range []string{"school.example.org", "badschool.example.org", "x.exact.example.org", "x.school.example.org.evil"} {
		site.Domains[1] = d
		check(false)
	}
	site.Domains[1] = "valid.school.example.org"
	for _, u := range []string{"http://192.168.255.10:22", "http://192.168.255.10:8081", "http://192.168.1.3", "https://192.168.255.10", "http://nas.local"} {
		site.Upstreams[1].URL = u
		check(false)
	}
	p.AllowedPorts = append(p.AllowedPorts, "443")
	site.Upstreams[1].URL = "https://192.168.255.10"
	check(true)
	site.TLS.Mode = "automatic"
	check(false)
	p.AllowSSL = true
	check(true)
	p.AllowedNetworks = []string{"0.0.0.0/0", "::/0"}
	for _, ip := range []string{"192.168.255.1", "0.0.0.1", "127.0.0.1", "169.254.169.254", "224.1.1.1", "[::]", "[::1]", "[fe80::1]", "[::ffff:127.0.0.1]", "[64:ff9b::7f00:1]"} {
		site.Upstreams[1].URL = "http://" + ip
		check(false)
	}
	site.TLS.Mode = "off"
	site.Upstreams[1].URL = "http://192.168.255.10"
	p = WorkspacePolicy{}
	check(false)
}

func TestWorkspacePolicyValidation(t *testing.T) {
	for _, p := range []WorkspacePolicy{
		{AllowedNetworks: []string{"192.168.1.10/24"}},
		{AllowedNetworks: []string{"nas.local"}},
		{AllowedDomains: []string{"*example.org"}},
		{AllowedDomains: []string{"foo.*.example.org"}},
		{AllowedPorts: []string{"0"}}, {AllowedPorts: []string{"65536"}},
		{AllowedPorts: []string{"80-22"}}, {AllowedPorts: []string{"80-"}},
		{AllowedDomains: make([]string, 129)},
	} {
		if p.Validate() == nil {
			t.Errorf("accepted invalid policy %+v", p)
		}
	}
}

func TestUnrestrictedWorkspace(t *testing.T) {
	p := WorkspacePolicy{Unrestricted: true, AllowedNetworks: []string{"10.0.0.1"}, AllowedPorts: []string{"443"}, AllowedDomains: []string{"other.example.org"}}
	protected := []netip.Prefix{netip.MustParsePrefix("192.168.1.0/24")}
	site := Site{Domains: []string{"test.example.org"}, TLS: TLSPolicy{Mode: "automatic"}, Upstreams: []Upstream{{URL: "http://10.0.0.5:8080"}}}
	if err := p.Check(site, protected); err != nil {
		t.Fatal(err)
	}
	for _, addr := range []string{"192.168.1.1", "127.0.0.1", "169.254.1.1", "[::1]", "[::ffff:192.168.1.1]", "router.local"} {
		site.Upstreams[0].URL = "http://" + addr
		if err := p.Check(site, protected); err == nil {
			t.Errorf("unsafe backend %s", addr)
		}
	}
}
