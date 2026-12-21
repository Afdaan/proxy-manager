package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/afdaan/proxy-manager/internal/model"
	"github.com/jackc/pgx/v5"
)

type PrepareCertificateParams struct {
	ProxyHostID  string
	Email        string
	RedirectHTTP *bool
	Version      int64
	RequestID    string
	SourceIP     string
}

type CertificatePreparation struct {
	ProxyHostID string
	Domains     []string
	Email       string
	Version     int64
	Deployment  Deployment
	Config      model.GatewayConfig
}

func (store *Store) PrepareAutomaticCertificate(ctx context.Context, userID string, params PrepareCertificateParams) (CertificatePreparation, error) {
	if params.Version < 1 {
		return CertificatePreparation{}, validationError(errors.New("version must be at least 1"))
	}
	transaction, err := store.Pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return CertificatePreparation{}, fmt.Errorf("begin certificate preparation: %w", err)
	}
	defer transaction.Rollback(ctx) //nolint:errcheck
	if err := lockGatewayMutation(ctx, transaction); err != nil {
		return CertificatePreparation{}, err
	}
	detail, err := loadProxyHostDetail(ctx, transaction, params.ProxyHostID, true)
	if err != nil {
		return CertificatePreparation{}, err
	}
	allowed, err := hasApplicationPermission(ctx, transaction, userID, detail.ApplicationID, "security.write")
	if err != nil {
		return CertificatePreparation{}, err
	}
	if !allowed {
		return CertificatePreparation{}, ErrForbidden
	}
	if detail.Version != params.Version {
		return CertificatePreparation{}, ErrStaleVersion
	}
	if !detail.Enabled {
		return CertificatePreparation{}, validationError(errors.New("enable the proxy host before requesting a certificate"))
	}
	if detail.TLS.Mode == "custom" {
		return CertificatePreparation{}, validationError(errors.New("custom TLS certificate must be preserved"))
	}
	if err := store.checkWorkspaceSite(ctx, transaction, userID, detail.ApplicationID, detail.certificateSite()); err != nil {
		return CertificatePreparation{}, err
	}
	domains := append([]string{detail.PrimaryDomain}, detail.DomainAliases...)
	if len(domains) == 0 || len(domains) > 20 {
		return CertificatePreparation{}, validationError(errors.New("certificate request requires 1 to 20 domains"))
	}
	for _, domain := range domains {
		if _, err := model.NormalizeDomain(domain); err != nil {
			return CertificatePreparation{}, validationError(err)
		}
	}

	wasReady := detail.TLS.Mode == "automatic" && detail.TLS.Ready
	redirectHTTP := true
	if detail.TLS.Mode == "automatic" {
		redirectHTTP = detail.TLS.RedirectHTTP
	}
	if !wasReady && params.RedirectHTTP != nil {
		redirectHTTP = *params.RedirectHTTP
	}
	status := "pending"
	if wasReady {
		status = "active"
	}
	policy := model.TLSPolicy{
		Mode:         "automatic",
		Email:        strings.TrimSpace(params.Email),
		Ready:        wasReady,
		Status:       status,
		RedirectHTTP: redirectHTTP,
	}
	if err := policy.Validate(); err != nil {
		return CertificatePreparation{}, validationError(err)
	}
	encodedPolicy, _ := json.Marshal(policy)
	command, err := transaction.Exec(ctx, `
		UPDATE proxy_hosts
		SET tls_policy = $2,
		    version = version + 1,
		    updated_at = now()
		WHERE id = $1 AND version = $3`, params.ProxyHostID, encodedPolicy, params.Version)
	if err != nil {
		return CertificatePreparation{}, fmt.Errorf("prepare automatic certificate: %w", err)
	}
	if command.RowsAffected() == 0 {
		return CertificatePreparation{}, ErrStaleVersion
	}
	if _, err := transaction.Exec(ctx, `
		INSERT INTO audit_logs (
		    actor_user_id, application_id, action, resource_type, resource_id, request_id, source_ip, details
		) VALUES ($1, $2, 'certificate.request', 'proxy_host', $3, $4, NULLIF($5, '')::inet, $6)`,
		userID,
		detail.ApplicationID,
		params.ProxyHostID,
		params.RequestID,
		params.SourceIP,
		map[string]any{"domains": append([]string{detail.PrimaryDomain}, detail.DomainAliases...), "email": policy.Email},
	); err != nil {
		return CertificatePreparation{}, fmt.Errorf("write certificate request audit log: %w", err)
	}
	deployment, config, err := createDeploymentRecord(ctx, transaction, userID, CreateDeploymentParams{
		workspaceID: detail.ApplicationID, hostID: params.ProxyHostID, domain: detail.PrimaryDomain, trigger: "certificate.request",
		RequestID: params.RequestID,
		SourceIP:  params.SourceIP,
	})
	if err != nil {
		return CertificatePreparation{}, err
	}
	if _, err := transaction.Exec(ctx, `
		UPDATE proxy_hosts SET desired_generation = $2 WHERE id = $1`, params.ProxyHostID, deployment.Generation); err != nil {
		return CertificatePreparation{}, fmt.Errorf("record certificate challenge generation: %w", err)
	}
	if err := transaction.Commit(ctx); err != nil {
		return CertificatePreparation{}, fmt.Errorf("commit certificate preparation: %w", err)
	}
	return CertificatePreparation{
		ProxyHostID: params.ProxyHostID,
		Domains:     domains,
		Email:       policy.Email,
		Version:     params.Version + 1,
		Deployment:  deployment,
		Config:      config,
	}, nil
}

func (store *Store) FailAutomaticCertificate(ctx context.Context, userID, proxyHostID string, expectedVersion int64, cause, requestID, sourceIP string) error {
	transaction, err := store.Pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return fmt.Errorf("begin certificate failure: %w", err)
	}
	defer transaction.Rollback(ctx) //nolint:errcheck
	detail, err := loadProxyHostDetail(ctx, transaction, proxyHostID, true)
	if err != nil {
		return err
	}
	if detail.Version != expectedVersion {
		return ErrStaleVersion
	}
	if detail.TLS.Mode != "automatic" {
		return validationError(errors.New("proxy host is not configured for automatic TLS"))
	}
	// Preserve Ready when a renewal/re-issue fails so active HTTPS stays up.
	detail.TLS.Status = "failed"
	detail.TLS.Error = boundedError(cause)
	encodedPolicy, _ := json.Marshal(detail.TLS)
	if _, err := transaction.Exec(ctx, `
		UPDATE proxy_hosts
		SET tls_policy = $2, version = version + 1, updated_at = now()
		WHERE id = $1 AND version = $3`, proxyHostID, encodedPolicy, expectedVersion); err != nil {
		return fmt.Errorf("record certificate failure: %w", err)
	}
	if _, err := transaction.Exec(ctx, `
		INSERT INTO audit_logs (
		    actor_user_id, application_id, action, resource_type, resource_id, request_id, source_ip, details
		) VALUES ($1, $2, 'certificate.failed', 'proxy_host', $3, $4, NULLIF($5, '')::inet, $6)`,
		userID, detail.ApplicationID, proxyHostID, requestID, sourceIP, map[string]any{"error": detail.TLS.Error}); err != nil {
		return fmt.Errorf("write certificate failure audit log: %w", err)
	}
	if err := transaction.Commit(ctx); err != nil {
		return fmt.Errorf("commit certificate failure: %w", err)
	}
	return nil
}

func (detail ProxyHostDetail) certificateSite() model.Site {
	return model.Site{Domains: append([]string{detail.PrimaryDomain}, detail.DomainAliases...), Upstreams: detail.Upstreams, TLS: model.TLSPolicy{Mode: "automatic"}}
}

func (store *Store) ActivateAutomaticCertificate(ctx context.Context, userID, proxyHostID string, expectedVersion int64, redirectHTTP *bool, requestID, sourceIP string) (CreateProxyHostResult, error) {
	transaction, err := store.Pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return CreateProxyHostResult{}, fmt.Errorf("begin certificate activation: %w", err)
	}
	defer transaction.Rollback(ctx) //nolint:errcheck
	if err := lockGatewayMutation(ctx, transaction); err != nil {
		return CreateProxyHostResult{}, err
	}
	detail, err := loadProxyHostDetail(ctx, transaction, proxyHostID, true)
	if err != nil {
		return CreateProxyHostResult{}, err
	}
	if detail.Version != expectedVersion {
		return CreateProxyHostResult{}, ErrStaleVersion
	}
	if err := requireSecurityWrite(ctx, transaction, userID, detail.ApplicationID); err != nil {
		return CreateProxyHostResult{}, err
	}
	if err := store.checkWorkspaceSite(ctx, transaction, userID, detail.ApplicationID, detail.certificateSite()); err != nil {
		return CreateProxyHostResult{}, err
	}
	if detail.TLS.Mode != "automatic" {
		return CreateProxyHostResult{}, errors.New("proxy host is not configured for automatic TLS")
	}
	if redirectHTTP != nil {
		detail.TLS.RedirectHTTP = *redirectHTTP
	}
	detail.TLS.Ready = true
	detail.TLS.Status = "active"
	detail.TLS.Error = ""
	encodedPolicy, _ := json.Marshal(detail.TLS)
	if _, err := transaction.Exec(ctx, `
		UPDATE proxy_hosts
		SET tls_policy = $2, version = version + 1, updated_at = now()
		WHERE id = $1 AND version = $3`, proxyHostID, encodedPolicy, expectedVersion); err != nil {
		return CreateProxyHostResult{}, fmt.Errorf("activate automatic certificate: %w", err)
	}
	if _, err := transaction.Exec(ctx, `
		INSERT INTO audit_logs (
		    actor_user_id, application_id, action, resource_type, resource_id, request_id, source_ip, details
		) VALUES ($1, $2, 'certificate.activate', 'proxy_host', $3, $4, NULLIF($5, '')::inet, $6)`,
		userID, detail.ApplicationID, proxyHostID, requestID, sourceIP, map[string]any{"domains": append([]string{detail.PrimaryDomain}, detail.DomainAliases...)}); err != nil {
		return CreateProxyHostResult{}, fmt.Errorf("write certificate activation audit log: %w", err)
	}
	deployment, config, err := createDeploymentRecord(ctx, transaction, userID, CreateDeploymentParams{
		workspaceID: detail.ApplicationID, hostID: proxyHostID, domain: detail.PrimaryDomain, trigger: "certificate.activate",
		RequestID: requestID,
		SourceIP:  sourceIP,
	})
	if err != nil {
		return CreateProxyHostResult{}, err
	}
	if _, err := transaction.Exec(ctx, `
		UPDATE proxy_hosts SET desired_generation = $2 WHERE id = $1`, proxyHostID, deployment.Generation); err != nil {
		return CreateProxyHostResult{}, fmt.Errorf("record certificate activation generation: %w", err)
	}
	if err := transaction.Commit(ctx); err != nil {
		return CreateProxyHostResult{}, fmt.Errorf("commit certificate activation: %w", err)
	}
	return CreateProxyHostResult{
		ProxyHost: ProxyHost{
			ID:                  detail.ID,
			ApplicationID:       detail.ApplicationID,
			Application:         detail.Application,
			Name:                detail.Name,
			Enabled:             detail.Enabled,
			PrimaryDomain:       detail.PrimaryDomain,
			UpstreamURL:         firstUpstreamURL(detail.Upstreams),
			UpstreamCount:       len(detail.Upstreams),
			LoadBalancing:       detail.LoadBalancing,
			TLSMode:             "automatic",
			WAFMode:             detail.WAF.Mode,
			RateLimitEnabled:    detail.RateLimit.Enabled,
			CanWrite:            true,
			ConfigurationStatus: "applying",
			Version:             expectedVersion + 1,
		},
		Deployment: deployment,
		Config:     config,
	}, nil
}
