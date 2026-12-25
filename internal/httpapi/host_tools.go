package httpapi

import (
	"context"
	"crypto/tls"
	"errors"
	"net/http"
	"sync"
	"syscall"
	"time"

	"github.com/afdaan/proxy-manager/internal/model"
	"github.com/afdaan/proxy-manager/internal/store"
)

func (s Server) hostHistory(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(authContextKey{}).(authContext).Session.User.ID
	history, err := s.Store.HostHistory(r.Context(), user, r.PathValue("proxyHostID"), r.URL.Query().Get("workspaceId"), 0)
	if !s.writeProxyHostError(w, r, err) {
		writeJSON(w, 200, map[string]any{"history": history})
	}
}

func (s Server) rollbackHost(w http.ResponseWriter, r *http.Request) {
	var in struct{ Generation, Version int64 }
	if err := decodeJSON(w, r, &in, 1024); err != nil || in.Generation < 1 || in.Version < 1 {
		writeError(w, 400, "invalid_request", "positive generation and version required")
		return
	}
	user := r.Context().Value(authContextKey{}).(authContext).Session.User.ID
	result, err := s.Store.RollbackHost(r.Context(), user, in.Generation, store.UpdateProxyHostParams{
		ID: r.PathValue("proxyHostID"), Version: in.Version, RequestID: requestIDFromContext(r.Context()), SourceIP: clientIP(r)})
	if !s.writeProxyHostError(w, r, err) {
		s.writeReconciledProxyHost(w, r, result, 200)
	}
}

type upstreamCheck struct {
	URL        string    `json:"url"`
	Status     string    `json:"status"`
	Latency    int64     `json:"latencyMs"`
	HTTPStatus int       `json:"httpStatus,omitempty"`
	Message    string    `json:"message,omitempty"`
	CheckedAt  time.Time `json:"checkedAt"`
}

var probeUsers sync.Map
var probeSlots = make(chan struct{}, 8)

func (s Server) checkUpstreams(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user := ctx.Value(authContextKey{}).(authContext).Session.User.ID
	var in struct{ ApplicationID, PrimaryDomain, URL string }
	if err := decodeJSON(w, r, &in, 4096); err != nil {
		writeError(w, 400, "invalid_request", err.Error())
		return
	}
	targets := []model.Upstream{{URL: in.URL}}
	if id := r.PathValue("proxyHostID"); id != "" {
		host, err := s.Store.GetProxyHost(ctx, user, id, r.URL.Query().Get("workspaceId"))
		if s.writeProxyHostError(w, r, err) {
			return
		}
		in.ApplicationID, in.PrimaryDomain, targets = host.ApplicationID, host.PrimaryDomain, host.Upstreams
	}
	domain, err := model.NormalizeDomain(in.PrimaryDomain)
	if err != nil || len(targets) == 0 || len(targets) > 16 {
		writeError(w, 400, "invalid_request", "A valid domain and 1 to 16 upstreams are required.")
		return
	}
	for i := range targets {
		if _, err := targets[i].Validate(); err != nil {
			writeError(w, 400, "invalid_request", err.Error())
			return
		}
	}
	site := model.Site{Domains: []string{domain}, Upstreams: targets}
	if s.writeProxyHostError(w, r, s.Store.AuthorizeProbe(ctx, user, in.ApplicationID, site)) {
		return
	}
	if !reserveProbe(w, user) {
		return
	}
	defer releaseProbe(user)
	ctx, cancel := context.WithTimeout(ctx, 7*time.Second)
	defer cancel()
	checks := make([]upstreamCheck, len(targets))
	var wg sync.WaitGroup
	for i, target := range targets {
		wg.Go(func() {
			select {
			case probeSlots <- struct{}{}:
				defer func() { <-probeSlots }()
				checks[i] = probe(ctx, domain, target.URL)
			case <-ctx.Done():
				checks[i] = upstreamCheck{URL: target.URL, Status: "degraded", Message: "Check queue timed out.", CheckedAt: time.Now().UTC()}
			}
		})
	}
	wg.Wait()
	writeJSON(w, 200, map[string]any{"checks": checks})
}

func reserveProbe(w http.ResponseWriter, user string) bool {
	if _, busy := probeUsers.LoadOrStore(user, true); busy {
		writeError(w, 429, "busy", "Wait before checking again.")
		return false
	}
	return true
}
func releaseProbe(user string) { time.AfterFunc(2*time.Second, func() { probeUsers.Delete(user) }) }

func probe(ctx context.Context, domain, target string) upstreamCheck {
	return inspectUpstream(ctx, domain, target, nil)
}

func inspectUpstream(ctx context.Context, domain, target string, details *diagnosticReport) upstreamCheck {
	start := time.Now()
	result := upstreamCheck{URL: target, Status: "offline", CheckedAt: start.UTC()}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, target, nil)
	if err != nil {
		result.Message = "Invalid target."
		return result
	}
	req.Host = domain
	// Direct round trip: no environment proxy, credentials, or redirect following.
	transport := http.Transport{DisableKeepAlives: true, MaxResponseHeaderBytes: 32768}
	resp, err := transport.RoundTrip(req)
	result.Latency = time.Since(start).Milliseconds()
	if err != nil {
		var header tls.RecordHeaderError
		var verification *tls.CertificateVerificationError
		switch {
		case errors.Is(err, context.DeadlineExceeded):
			result.Message = "Connection timed out."
		case errors.Is(err, syscall.ECONNREFUSED):
			result.Message = "Connection refused. Check the port."
		case errors.As(err, &header) && string(header.RecordHeader[:]) == "HTTP/":
			result.Message = "Expected HTTPS but received HTTP. Check the upstream scheme."
		case errors.As(err, &verification):
			result.Message = "Upstream TLS certificate verification failed."
		default:
			result.Message = "Could not complete the upstream request."
		}
		return result
	}
	if details != nil {
		details.inspect(&transport, resp)
	} else {
		resp.Body.Close()
	}
	result.HTTPStatus = resp.StatusCode
	result.Status = "online"
	if resp.StatusCode >= 500 {
		result.Status = "degraded"
		result.Message = http.StatusText(resp.StatusCode)
	}
	return result
}
