package httpapi

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/afdaan/proxy-manager/internal/model"
	"github.com/afdaan/proxy-manager/internal/store"
)

type createProxyHostRequest struct {
	ApplicationID   string                `json:"applicationId"`
	Name            string                `json:"name"`
	PrimaryDomain   string                `json:"primaryDomain"`
	DomainAliases   []string              `json:"domainAliases"`
	UpstreamURL     string                `json:"upstreamUrl"`
	Upstreams       []model.Upstream      `json:"upstreams"`
	LoadBalancing   string                `json:"loadBalancing"`
	RateLimit       model.RateLimitPolicy `json:"rateLimit"`
	Access          *model.AccessPolicy   `json:"access"`
	WAF             model.WAFPolicy       `json:"waf"`
	SecurityHeaders *bool                 `json:"securityHeaders"`
	MaxBodySizeMB   int                   `json:"maxBodySizeMb"`
}

type updateProxyHostRequest struct {
	Name            string                `json:"name"`
	Enabled         bool                  `json:"enabled"`
	PrimaryDomain   string                `json:"primaryDomain"`
	DomainAliases   []string              `json:"domainAliases"`
	Upstreams       []model.Upstream      `json:"upstreams"`
	LoadBalancing   string                `json:"loadBalancing"`
	RateLimit       model.RateLimitPolicy `json:"rateLimit"`
	Access          *model.AccessPolicy   `json:"access"`
	WAF             model.WAFPolicy       `json:"waf"`
	SecurityHeaders bool                  `json:"securityHeaders"`
	MaxBodySizeMB   int                   `json:"maxBodySizeMb"`
	Version         int64                 `json:"version"`
}

type deleteProxyHostRequest struct {
	Version int64 `json:"version"`
}

type issueCertificateRequest struct {
	Email        string `json:"email"`
	RedirectHTTP *bool  `json:"redirectHttp"`
	Version      int64  `json:"version"`
}

func (server Server) applications(response http.ResponseWriter, request *http.Request) {
	auth := request.Context().Value(authContextKey{}).(authContext)
	applications, err := server.Store.ListApplications(request.Context(), auth.Session.User.ID)
	if err != nil {
		server.internalError(response, request, err)
		return
	}
	writeJSON(response, http.StatusOK, map[string]any{"applications": applications})
}

func (server Server) proxyHosts(response http.ResponseWriter, request *http.Request) {
	auth := request.Context().Value(authContextKey{}).(authContext)
	hosts, err := server.Store.ListProxyHosts(request.Context(), auth.Session.User.ID, request.URL.Query().Get("workspaceId"))
	if server.writeProxyHostError(response, request, err) {
		return
	}
	removals, err := server.Store.PendingRemovals(request.Context(), auth.Session.User.ID, request.URL.Query().Get("workspaceId"))
	if server.writeProxyHostError(response, request, err) {
		return
	}
	writeJSON(response, http.StatusOK, map[string]any{"proxyHosts": hosts, "pendingRemovals": removals})
}

func (server Server) proxyHost(response http.ResponseWriter, request *http.Request) {
	auth := request.Context().Value(authContextKey{}).(authContext)
	host, err := server.Store.GetProxyHost(request.Context(), auth.Session.User.ID, strings.TrimSpace(request.PathValue("proxyHostID")), request.URL.Query().Get("workspaceId"))
	if server.writeProxyHostError(response, request, err) {
		return
	}
	payload := map[string]any{"proxyHost": host}
	if host.TLS.Mode == "automatic" && server.Reconciler != nil {
		statusCtx, cancel := context.WithTimeout(request.Context(), 3*time.Second)
		info, statusErr := server.Reconciler.CertificateStatus(statusCtx, host.PrimaryDomain)
		cancel()
		if statusErr == nil {
			payload["certificateInfo"] = info
		}
	}
	writeJSON(response, http.StatusOK, payload)
}

func (server Server) createProxyHost(response http.ResponseWriter, request *http.Request) {
	auth := request.Context().Value(authContextKey{}).(authContext)
	var input createProxyHostRequest
	if err := decodeJSON(response, request, &input, 32<<10); err != nil {
		writeError(response, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	upstreams := input.Upstreams
	if len(upstreams) == 0 && strings.TrimSpace(input.UpstreamURL) != "" {
		upstreams = []model.Upstream{{URL: input.UpstreamURL}}
	}
	securityHeaders := true
	if input.SecurityHeaders != nil {
		securityHeaders = *input.SecurityHeaders
	}
	result, err := server.Store.CreateProxyHost(request.Context(), auth.Session.User.ID, store.CreateProxyHostParams{
		ApplicationID:   strings.TrimSpace(input.ApplicationID),
		Name:            input.Name,
		PrimaryDomain:   input.PrimaryDomain,
		DomainAliases:   input.DomainAliases,
		Upstreams:       upstreams,
		LoadBalancing:   input.LoadBalancing,
		RateLimit:       input.RateLimit,
		WAF:             input.WAF,
		Access:          input.Access,
		SecurityHeaders: securityHeaders,
		MaxBodySizeMB:   input.MaxBodySizeMB,
		RequestID:       requestIDFromContext(request.Context()),
		SourceIP:        clientIP(request),
	})
	if server.writeProxyHostError(response, request, err) {
		return
	}
	server.writeReconciledProxyHost(response, request, result, http.StatusCreated)
}

func (server Server) updateProxyHost(response http.ResponseWriter, request *http.Request) {
	auth := request.Context().Value(authContextKey{}).(authContext)
	var input updateProxyHostRequest
	if err := decodeJSON(response, request, &input, 32<<10); err != nil {
		writeError(response, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	result, err := server.Store.UpdateProxyHost(request.Context(), auth.Session.User.ID, store.UpdateProxyHostParams{
		ID:              strings.TrimSpace(request.PathValue("proxyHostID")),
		Name:            input.Name,
		Enabled:         input.Enabled,
		PrimaryDomain:   input.PrimaryDomain,
		DomainAliases:   input.DomainAliases,
		Upstreams:       input.Upstreams,
		LoadBalancing:   input.LoadBalancing,
		RateLimit:       input.RateLimit,
		WAF:             input.WAF,
		Access:          input.Access,
		SecurityHeaders: input.SecurityHeaders,
		MaxBodySizeMB:   input.MaxBodySizeMB,
		Version:         input.Version,
		RequestID:       requestIDFromContext(request.Context()),
		SourceIP:        clientIP(request),
	})
	if server.writeProxyHostError(response, request, err) {
		return
	}
	server.writeReconciledProxyHost(response, request, result, http.StatusOK)
}

func (server Server) deleteProxyHost(response http.ResponseWriter, request *http.Request) {
	auth := request.Context().Value(authContextKey{}).(authContext)
	var input deleteProxyHostRequest
	if err := decodeJSON(response, request, &input, 4<<10); err != nil {
		writeError(response, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	result, err := server.Store.DeleteProxyHost(request.Context(), auth.Session.User.ID, store.DeleteProxyHostParams{
		ID:        strings.TrimSpace(request.PathValue("proxyHostID")),
		Version:   input.Version,
		RequestID: requestIDFromContext(request.Context()),
		SourceIP:  clientIP(request),
	})
	if server.writeProxyHostError(response, request, err) {
		return
	}

	operationCtx, cancel := context.WithTimeout(context.WithoutCancel(request.Context()), 90*time.Second)
	defer cancel()
	deployment, reconcileErr := server.Reconciler.Reconcile(operationCtx, result.Deployment.ID)
	if reconcileErr != nil {
		slog.Error("reconcile deleted proxy host",
			"request_id", requestIDFromContext(request.Context()),
			"proxy_host_id", request.PathValue("proxyHostID"),
			"deployment_id", result.Deployment.ID,
			"error", reconcileErr,
		)
		server.Reconciler.Wake()
		writeJSON(response, http.StatusAccepted, map[string]any{"deployment": result.Deployment})
		return
	}
	if !auth.Session.User.PlatformAdmin {
		deployment.ErrorMessage = ""
	}
	status := http.StatusOK
	if deployment.Status != "succeeded" {
		status = http.StatusAccepted
	}
	writeJSON(response, status, map[string]any{"deployment": deployment})
}

func (server Server) issueAutomaticCertificate(response http.ResponseWriter, request *http.Request) {
	auth := request.Context().Value(authContextKey{}).(authContext)
	var input issueCertificateRequest
	if err := decodeJSON(response, request, &input, 8<<10); err != nil {
		writeError(response, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	hostID := strings.TrimSpace(request.PathValue("proxyHostID"))
	prep, err := server.Store.PrepareAutomaticCertificate(request.Context(), auth.Session.User.ID, store.PrepareCertificateParams{
		ProxyHostID:  hostID,
		Email:        input.Email,
		RedirectHTTP: input.RedirectHTTP,
		Version:      input.Version,
		RequestID:    requestIDFromContext(request.Context()),
		SourceIP:     clientIP(request),
	})
	if server.writeProxyHostError(response, request, err) {
		return
	}

	operationCtx, cancel := context.WithTimeout(context.WithoutCancel(request.Context()), 3*time.Minute)
	defer cancel()
	deployment, reconcileErr := server.Reconciler.Reconcile(operationCtx, prep.Deployment.ID)
	var failureCode, safeMessage string
	status := http.StatusUnprocessableEntity
	if reconcileErr != nil || deployment.Status != "succeeded" {
		server.Reconciler.Wake()
		status = http.StatusBadGateway
		failureCode = "challenge_not_ready"
		safeMessage = "Gateway could not prepare the ACME challenge route. Retry after deployment succeeds."
	} else if err := server.Reconciler.IssueCertificate(operationCtx, prep.Domains, prep.Email); err != nil {
		failureCode = "certificate_failed"
		safeMessage = safeCertificateError(err)
	}
	if failureCode != "" {
		slog.Error("automatic certificate request failed", "request_id", requestIDFromContext(request.Context()),
			"proxy_host_id", hostID, "code", failureCode, "message", safeMessage)
		failureCtx, stop := context.WithTimeout(context.WithoutCancel(request.Context()), 5*time.Second)
		defer stop()
		if recordErr := server.Store.FailAutomaticCertificate(
			failureCtx,
			auth.Session.User.ID,
			hostID,
			prep.Version,
			safeMessage,
			requestIDFromContext(request.Context()),
			clientIP(request),
		); recordErr != nil {
			slog.Error("record certificate failure", "proxy_host_id", hostID, "error", recordErr)
		}
		writeError(response, status, failureCode, safeMessage)
		return
	}

	activated, err := server.Store.ActivateAutomaticCertificate(
		operationCtx,
		auth.Session.User.ID,
		hostID,
		prep.Version,
		input.RedirectHTTP,
		requestIDFromContext(request.Context()),
		clientIP(request),
	)
	if server.writeProxyHostError(response, request, err) {
		return
	}
	server.writeReconciledProxyHost(response, request, activated, http.StatusOK)
}

func (server Server) writeReconciledProxyHost(response http.ResponseWriter, request *http.Request, result store.CreateProxyHostResult, successStatus int) {

	operationCtx, cancel := context.WithTimeout(context.WithoutCancel(request.Context()), 90*time.Second)
	defer cancel()
	deployment, reconcileErr := server.Reconciler.Reconcile(operationCtx, result.Deployment.ID)
	if reconcileErr != nil {
		slog.Error("reconcile saved proxy host",
			"request_id", requestIDFromContext(request.Context()),
			"proxy_host_id", result.ProxyHost.ID,
			"deployment_id", result.Deployment.ID,
			"error", reconcileErr,
		)
		server.Reconciler.Wake()
		writeJSON(response, http.StatusAccepted, map[string]any{
			"proxyHost":  result.ProxyHost,
			"deployment": result.Deployment,
		})
		return
	}

	if !request.Context().Value(authContextKey{}).(authContext).Session.User.PlatformAdmin {
		deployment.ErrorMessage = ""
	}
	result.Deployment = deployment
	switch deployment.Status {
	case "succeeded":
		result.ProxyHost.ConfigurationStatus = "active"
	case "failed":
		result.ProxyHost.ConfigurationStatus = "failed"
		result.ProxyHost.ConfigurationError = deployment.ErrorMessage
	case "retrying":
		result.ProxyHost.ConfigurationStatus = "retrying"
		result.ProxyHost.ConfigurationError = deployment.ErrorMessage
	default:
		result.ProxyHost.ConfigurationStatus = "applying"
	}
	status := successStatus
	if deployment.Status != "succeeded" {
		status = http.StatusAccepted
	}
	writeJSON(response, status, map[string]any{
		"proxyHost":  result.ProxyHost,
		"deployment": deployment,
	})
}

func (server Server) writeProxyHostError(response http.ResponseWriter, request *http.Request, err error) bool {
	if err == nil {
		return false
	}
	switch {
	case errors.Is(err, store.ErrForbidden):
		writeError(response, http.StatusForbidden, "permission_denied", "insufficient permission for this proxy host operation")
	case errors.Is(err, store.ErrNotFound):
		writeError(response, http.StatusNotFound, "proxy_host_not_found", "proxy host not found")
	case errors.Is(err, store.ErrStaleVersion):
		writeError(response, http.StatusConflict, "stale_version", "proxy host changed; reload before saving")
	case errors.Is(err, store.ErrConflict):
		writeError(response, http.StatusConflict, "domain_conflict", "domain is already assigned")
	case errors.Is(err, store.ErrValidation):
		message := strings.TrimPrefix(err.Error(), store.ErrValidation.Error()+": ")
		writeError(response, http.StatusBadRequest, "invalid_proxy_host", message)
	default:
		server.internalError(response, request, err)
	}
	return true
}

func safeCertificateError(err error) string {
	message := strings.ToLower(err.Error())
	switch {
	case strings.Contains(message, "rate limit") || strings.Contains(message, "too many"):
		return "Let's Encrypt rate limit reached; try again later."
	case strings.Contains(message, "unauthorized") || strings.Contains(message, "challenge") || strings.Contains(message, "dns"):
		return "ACME domain verification failed; check DNS records and port 80 access."
	case strings.Contains(message, "agent unavailable") || strings.Contains(message, "agent token"):
		return "Gateway agent is unavailable."
	case strings.Contains(message, "deadline exceeded") || strings.Contains(message, "timed out"):
		return "Certificate issuance timed out; check gateway logs before retrying."
	case strings.Contains(message, "verify issued certificate"):
		return "Certificate files were missing or invalid after issuance."
	default:
		return "Certificate issuance failed; check gateway agent logs for details."
	}
}

func (server Server) proxyRequests(w http.ResponseWriter, r *http.Request) {
	auth := r.Context().Value(authContextKey{}).(authContext)
	if !auth.Session.User.PlatformAdmin {
		writeError(w, http.StatusForbidden, "permission_denied", "platform administrator permission required")
		return
	}
	host, err := server.Store.GetProxyHost(r.Context(), auth.Session.User.ID, r.PathValue("proxyHostID"), r.URL.Query().Get("workspaceId"))
	if server.writeProxyHostError(w, r, err) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://agent/v1/requests/"+url.PathEscape(host.PrimaryDomain), nil)
	if err != nil {
		server.internalError(w, r, err)
		return
	}
	req.Header.Set("Authorization", "Bearer "+server.Reconciler.AgentToken)
	res, err := server.Reconciler.client.Do(req)
	if err != nil {
		writeError(w, http.StatusBadGateway, "agent_unavailable", "gateway unavailable")
		return
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		writeError(w, http.StatusBadGateway, "logs_unavailable", "request log unavailable")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	_, _ = io.Copy(w, io.LimitReader(res.Body, 256<<10))
}
