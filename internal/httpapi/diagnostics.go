package httpapi

import (
	"context"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/afdaan/proxy-manager/internal/model"
)

type diagnosticReport struct {
	Check upstreamCheck `json:"check"`
	DNS   struct {
		A     []string `json:"a"`
		AAAA  []string `json:"aaaa"`
		CNAME string   `json:"cname"`
	} `json:"dns"`
	Headers   map[string]string `json:"headers"`
	Redirects []string          `json:"redirects"`
	Chain     []CertificateInfo `json:"chain"`
	Notice    string            `json:"notice,omitempty"`
}

func (s Server) diagnostics(w http.ResponseWriter, r *http.Request) {
	var input struct{ Index int }
	if err := decodeJSON(w, r, &input, 1024); err != nil {
		writeError(w, 400, "invalid_request", err.Error())
		return
	}
	ctx := r.Context()
	user := ctx.Value(authContextKey{}).(authContext).Session.User.ID
	host, err := s.Store.GetProxyHost(ctx, user, r.PathValue("proxyHostID"), r.URL.Query().Get("workspaceId"))
	if s.writeProxyHostError(w, r, err) {
		return
	}
	if input.Index < 0 || input.Index >= len(host.Upstreams) {
		writeError(w, 400, "invalid_request", "Invalid upstream index.")
		return
	}
	u := host.Upstreams[input.Index]
	if _, err := u.Validate(); err != nil {
		writeError(w, 400, "invalid_request", err.Error())
		return
	}
	site := model.Site{Domains: []string{host.PrimaryDomain}, Upstreams: []model.Upstream{u}}
	if s.writeProxyHostError(w, r, s.Store.AuthorizeProbe(ctx, user, host.ApplicationID, site)) {
		return
	}
	if !reserveProbe(w, user) {
		return
	}
	defer releaseProbe(user)
	select {
	case probeSlots <- struct{}{}:
		defer func() { <-probeSlots }()
	default:
		writeError(w, 429, "busy", "Try again in a few seconds.")
		return
	}
	report := diagnosticReport{Headers: map[string]string{}, Redirects: []string{}, Chain: []CertificateInfo{}}
	report.DNS.A, report.DNS.AAAA = []string{}, []string{}
	name := host.PrimaryDomain + "."
	dnsCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	ips, err := net.DefaultResolver.LookupNetIP(dnsCtx, "ip", name)
	if err != nil {
		report.Notice = "DNS lookup failed. "
	}
	for _, ip := range ips {
		if ip.Is4() {
			report.DNS.A = append(report.DNS.A, ip.String())
		} else {
			report.DNS.AAAA = append(report.DNS.AAAA, ip.String())
		}
	}
	if canonical, err := net.DefaultResolver.LookupCNAME(dnsCtx, name); err == nil && !strings.EqualFold(canonical, name) {
		report.DNS.CNAME = strings.TrimSuffix(canonical, ".")
	}
	cancel()
	report.Check = inspectUpstream(ctx, host.PrimaryDomain, u.URL, &report)
	writeJSON(w, 200, report)
}

func (d *diagnosticReport) inspect(transport *http.Transport, resp *http.Response) {
	for _, key := range []string{"Content-Type", "Content-Length", "Cache-Control", "Server", "Date", "Strict-Transport-Security", "X-Frame-Options", "X-Content-Type-Options", "Referrer-Policy", "Allow"} {
		if value := resp.Header.Get(key); value != "" {
			d.Headers[key] = value
		}
	}
	if resp.TLS != nil {
		for _, cert := range resp.TLS.PeerCertificates {
			d.Chain = append(d.Chain, CertificateInfo{Exists: true, Issuer: cert.Issuer.CommonName, Domains: cert.DNSNames, NotBefore: cert.NotBefore, ExpiresAt: cert.NotAfter})
		}
	}
	for {
		resp.Body.Close()
		switch resp.StatusCode {
		case 301, 302, 303, 307, 308:
		default:
			return
		}
		req := resp.Request
		next, err := resp.Location()
		if err != nil || next.User != nil {
			d.Notice += "Invalid redirect."
			return
		}
		// Keep requests pinned to the authorized IP and port. Never forward cookies or query tokens.
		next.RawQuery, next.Fragment = "", ""
		d.Redirects = append(d.Redirects, next.String())
		if next.Scheme != req.URL.Scheme || next.Host != req.URL.Host {
			d.Notice += "Stopped at an external redirect."
			return
		}
		if len(d.Redirects) >= 5 {
			d.Notice += "Redirect limit reached."
			return
		}
		follow := req.Clone(req.Context())
		follow.URL = next
		resp, err = transport.RoundTrip(follow)
		if err != nil {
			d.Notice += "Redirect request failed."
			return
		}
	}
}
