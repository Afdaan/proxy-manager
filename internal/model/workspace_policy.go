package model

import (
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
)

type WorkspacePolicy struct {
	Unrestricted    bool     `json:"unrestricted"`
	AllowedNetworks []string `json:"allowedNetworks"`
	AllowedPorts    []string `json:"allowedPorts"`
	AllowedDomains  []string `json:"allowedDomains"`
	AllowSSL        bool     `json:"allowSSL"`
}

type portRange struct{ first, last uint64 }

type workspaceRules struct {
	networks []netip.Prefix
	ports    []portRange
	domains  []string
}

func ParseWorkspaceNetwork(raw string) (netip.Prefix, error) {
	prefix, err := netip.ParsePrefix(raw)
	if err != nil {
		addr, err := netip.ParseAddr(raw)
		if err != nil || addr.Zone() != "" {
			return netip.Prefix{}, errors.New("expected an IP address or CIDR")
		}
		prefix = netip.PrefixFrom(addr, addr.BitLen())
	}
	if prefix.Addr().Is4In6() || prefix.Masked() != prefix {
		return netip.Prefix{}, errors.New("use a canonical network address")
	}
	return prefix, nil
}

func (p WorkspacePolicy) Validate() error {
	_, err := p.rules()
	return err
}

func (p WorkspacePolicy) rules() (workspaceRules, error) {
	var rules workspaceRules
	if len(p.AllowedNetworks) > 128 || len(p.AllowedPorts) > 128 || len(p.AllowedDomains) > 128 {
		return rules, errors.New("at most 128 entries per workspace rule list")
	}
	for i, raw := range p.AllowedNetworks {
		prefix, err := ParseWorkspaceNetwork(raw)
		if err != nil {
			return rules, fmt.Errorf("network %d: %w", i+1, err)
		}
		rules.networks = append(rules.networks, prefix)
	}
	for i, raw := range p.AllowedPorts {
		a, b, ranged := strings.Cut(raw, "-")
		if !ranged {
			b = a
		}
		first, err1 := strconv.ParseUint(a, 10, 16)
		last, err2 := strconv.ParseUint(b, 10, 16)
		if err1 != nil || err2 != nil || first == 0 || first > last {
			return rules, fmt.Errorf("port %d must be a port or ascending range within 1-65535", i+1)
		}
		rules.ports = append(rules.ports, portRange{first, last})
	}
	for i, raw := range p.AllowedDomains {
		base, wildcard := strings.CutPrefix(raw, "*.")
		domain, err := NormalizeDomain(base)
		if err != nil || len(domain) > 253 || strings.TrimSpace(raw) != raw || strings.TrimSpace(base) != base {
			return rules, fmt.Errorf("domain %d must be a domain or *.example.org pattern", i+1)
		}
		if wildcard {
			domain = "." + domain
		}
		rules.domains = append(rules.domains, domain)
	}
	return rules, nil
}

// IsGlobalUnicast includes IPv4 "this network" and reserved addresses.
// Exclude these and IPv6 transition prefixes that can reach a protected IPv4 target.
var specialBackends = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("::/96"), netip.MustParsePrefix("64:ff9b::/96"),
	netip.MustParsePrefix("64:ff9b:1::/48"), netip.MustParsePrefix("2002::/16"),
}

// Check applies a workspace allowlist to all aliases and upstreams, including backups.
func (p WorkspacePolicy) Check(site Site, protected []netip.Prefix) error {
	rules, err := p.rules()
	if err != nil {
		return err
	}
	if !p.Unrestricted && !p.AllowSSL && site.TLS.Mode != "" && site.TLS.Mode != "off" {
		return errors.New("workspace does not allow public HTTPS")
	}
	if len(site.Domains) == 0 || len(site.Upstreams) == 0 {
		return errors.New("workspace requires a domain and backend")
	}
	for i, raw := range site.Domains {
		domain, err := NormalizeDomain(raw)
		if err != nil || len(domain) > 253 || !p.Unrestricted && !slices.ContainsFunc(rules.domains, func(rule string) bool {
			return domain == rule || (rule[0] == '.' && strings.HasSuffix(domain, rule))
		}) {
			return fmt.Errorf("domain %d is not allowed by this workspace", i+1)
		}
	}
	for i, upstream := range site.Upstreams {
		u, err := url.Parse(strings.TrimSpace(upstream.URL))
		if err != nil || u.User != nil || (u.Scheme != "https" && u.Scheme != "http") || strings.HasSuffix(u.Host, ":") {
			return fmt.Errorf("invalid backend %d", i+1)
		}
		addr, err := netip.ParseAddr(u.Hostname())
		contains := func(n netip.Prefix) bool { return n.Contains(addr) }
		if err != nil || !addr.IsGlobalUnicast() || addr.Is4In6() || addr.Zone() != "" ||
			(!p.Unrestricted && !slices.ContainsFunc(rules.networks, contains)) || slices.ContainsFunc(specialBackends, contains) ||
			slices.ContainsFunc(protected, contains) {
			return fmt.Errorf("backend %d requires an allowed IP address", i+1)
		}
		port := uint64(80)
		if u.Scheme == "https" {
			port = 443
		}
		if u.Port() != "" {
			port, err = strconv.ParseUint(u.Port(), 10, 16)
		}
		if err != nil || port == 0 || !p.Unrestricted && !slices.ContainsFunc(rules.ports, func(r portRange) bool { return r.first <= port && port <= r.last }) {
			return fmt.Errorf("backend %d port is not allowed by this workspace", i+1)
		}
	}
	return nil
}
