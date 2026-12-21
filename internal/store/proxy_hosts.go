package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/afdaan/proxy-manager/internal/model"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type Application struct {
	CanPublish        bool   `json:"canPublish"`
	AllowSSL          bool   `json:"allowSSL"`
	CanManageMembers  bool   `json:"canManageMembers"`
	CanDelete         bool   `json:"canDelete"`
	ID                string `json:"id"`
	Name              string `json:"name"`
	Slug              string `json:"slug"`
	CanWrite          bool   `json:"canWrite"`
	CanManageSecurity bool   `json:"canManageSecurity"`
}

type ProxyHost struct {
	CreatedBy           string `json:"createdBy"`
	CreatedByID         string `json:"createdById"`
	LastModifiedBy      string `json:"lastModifiedBy"`
	GeoRestricted       bool   `json:"geoRestricted"`
	ID                  string `json:"id"`
	ApplicationID       string `json:"applicationId"`
	Application         string `json:"application"`
	Name                string `json:"name"`
	Enabled             bool   `json:"enabled"`
	PrimaryDomain       string `json:"primaryDomain"`
	UpstreamURL         string `json:"upstreamUrl"`
	UpstreamCount       int    `json:"upstreamCount"`
	LoadBalancing       string `json:"loadBalancing"`
	TLSStatus           string `json:"tlsStatus,omitempty"`
	TLSMode             string `json:"tlsMode"`
	WAFMode             string `json:"wafMode"`
	AccessRestricted    bool   `json:"accessRestricted"`
	RateLimitEnabled    bool   `json:"rateLimitEnabled"`
	CanWrite            bool   `json:"canWrite"`
	ConfigurationStatus string `json:"configurationStatus"`
	ConfigurationError  string `json:"configurationError,omitempty"`
	Version             int64  `json:"version"`
}

type CreateProxyHostParams struct {
	ApplicationID   string
	Name            string
	PrimaryDomain   string
	DomainAliases   []string
	Upstreams       []model.Upstream
	LoadBalancing   string
	RateLimit       model.RateLimitPolicy
	WAF             model.WAFPolicy
	Access          *model.AccessPolicy
	SecurityHeaders bool
	MaxBodySizeMB   int
	RequestID       string
	SourceIP        string
}

type CreateProxyHostResult struct {
	ProxyHost  ProxyHost
	Deployment Deployment
	Config     model.GatewayConfig
}

const visibleApplications = `
 WITH viewer AS (
    SELECT EXISTS (
       SELECT 1 FROM user_platform_roles p JOIN role_permissions rp ON rp.role_id = p.role_id
       WHERE p.user_id = $1 AND rp.permission_name = 'platform.admin'
    ) AS admin
 ), visible AS (
    SELECT a.id, a.name, a.slug, a.policy, viewer.admin,
           viewer.admin OR bool_or(rp.permission_name = 'proxy_hosts.write') AS can_write,
           viewer.admin OR bool_or(rp.permission_name = 'security.write') AS can_secure,
           viewer.admin OR bool_or(rp.permission_name = 'members.write') AS can_manage,
           viewer.admin OR bool_or(rp.permission_name = 'proxy_hosts.delete') AS can_delete
    FROM applications a CROSS JOIN viewer
    LEFT JOIN application_memberships m ON m.application_id = a.id AND m.user_id = $1
    LEFT JOIN role_permissions rp ON rp.role_id = m.role_id
    GROUP BY a.id, viewer.admin
    HAVING viewer.admin OR bool_or(rp.permission_name = 'application.view')
 )`

func (store *Store) ListApplications(ctx context.Context, userID string) ([]Application, error) {
	rows, err := store.Pool.Query(ctx, visibleApplications+`
 SELECT id, name, slug, can_write, can_secure, can_manage, can_delete, admin, policy FROM visible ORDER BY name`, userID)
	if err != nil {
		return nil, fmt.Errorf("list applications: %w", err)
	}
	defer rows.Close()

	applications := make([]Application, 0)
	for rows.Next() {
		var application Application
		var admin bool
		var policy *model.WorkspacePolicy
		if err := rows.Scan(&application.ID, &application.Name, &application.Slug, &application.CanWrite, &application.CanManageSecurity, &application.CanManageMembers, &application.CanDelete, &admin, &policy); err != nil {
			return nil, fmt.Errorf("scan application: %w", err)
		}
		application.CanPublish = application.CanWrite && admin
		application.AllowSSL = admin
		if policy != nil && policy.Unrestricted {
			application.CanPublish = application.CanWrite
			application.AllowSSL = application.CanManageSecurity
		} else if policy != nil {
			application.CanPublish = application.CanWrite && len(policy.AllowedNetworks) > 0 && len(policy.AllowedDomains) > 0 && len(policy.AllowedPorts) > 0
			application.AllowSSL = application.CanPublish && policy.AllowSSL
		}
		applications = append(applications, application)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate applications: %w", err)
	}
	return applications, nil
}

func (store *Store) ListProxyHosts(ctx context.Context, userID, workspaceID string) ([]ProxyHost, error) {
	if workspaceID != "" && !validWorkspaceID(workspaceID) {
		return nil, validationError(errors.New("invalid workspaceId"))
	}
	rows, err := store.Pool.Query(ctx, visibleApplications+`
		SELECT proxy_hosts.id,
		       proxy_hosts.application_id,
		       applications.name,
		       proxy_hosts.name,
		       proxy_hosts.enabled,
		       proxy_hosts.primary_domain,
		       COALESCE(upstreams.url, ''),
		       COALESCE(upstreams.upstream_count, 0),
		       proxy_hosts.load_balancing,
		       COALESCE(proxy_hosts.tls_policy->>'mode', 'off'),
		       COALESCE(proxy_hosts.tls_policy->>'status', ''),
		       COALESCE(proxy_hosts.waf_policy->>'mode', 'off'),
		       COALESCE((proxy_hosts.rate_limit_policy->>'enabled')::boolean, false),
		       COALESCE(jsonb_array_length(proxy_hosts.access_policy->'allowedCidrs'), 0) > 0
		       OR COALESCE(jsonb_array_length(proxy_hosts.access_policy->'deniedCidrs'), 0) > 0,
		       CASE
		           WHEN proxy_hosts.desired_generation = 0 THEN 'pending'
		           WHEN gateway_state.active_generation IS NOT NULL
		                AND proxy_hosts.desired_generation <= gateway_state.active_generation THEN 'active'
		           WHEN latest_deployment.status IN ('failed','rolled_back') THEN 'failed'
		           WHEN latest_deployment.status = 'queued' THEN 'pending'
		           WHEN latest_deployment.status = 'retrying' THEN 'retrying'
		           ELSE 'applying'
		       END,
		       CASE
		           WHEN applications.admin AND (proxy_hosts.desired_generation = 0
		                 OR gateway_state.active_generation IS NULL
		                 OR proxy_hosts.desired_generation > gateway_state.active_generation)
		                AND latest_deployment.status IN ('failed', 'retrying')
		               THEN COALESCE(latest_deployment.error_message, '')
		           ELSE ''
		       END,
		       applications.can_write AND (applications.can_secure OR (
		           COALESCE(proxy_hosts.tls_policy->>'mode', 'off') = 'off'
		           AND COALESCE(proxy_hosts.waf_policy->>'mode', 'off') = 'off'
		           AND COALESCE(proxy_hosts.geo_policy->>'mode', 'off') = 'off'
		           AND NOT COALESCE((proxy_hosts.rate_limit_policy->>'enabled')::boolean, false)
		           AND COALESCE(jsonb_array_length(proxy_hosts.access_policy->'allowedCidrs'), 0) = 0
		           AND COALESCE(jsonb_array_length(proxy_hosts.access_policy->'deniedCidrs'), 0) = 0
		       )),
		       proxy_hosts.version,
		       COALESCE(creator.display_name, ''),
		       COALESCE(creator.id::text, ''),
		       COALESCE(editor.display_name, ''),
               COALESCE(proxy_hosts.geo_policy->>'mode', 'off') <> 'off'
		FROM proxy_hosts
		JOIN visible applications ON applications.id = proxy_hosts.application_id
		CROSS JOIN gateway_state
		LEFT JOIN LATERAL (
		    SELECT deployment_runs.status, deployment_runs.error_message
		    FROM deployment_runs
		    JOIN config_revisions ON config_revisions.id = deployment_runs.config_revision_id
		    ORDER BY config_revisions.generation DESC
		    LIMIT 1
		) latest_deployment ON true
		LEFT JOIN LATERAL (
		    SELECT url, COUNT(*) OVER () AS upstream_count FROM upstreams
		    WHERE proxy_host_id = proxy_hosts.id
		    ORDER BY backup ASC, position, created_at, id
		    LIMIT 1
		) upstreams ON true
		LEFT JOIN LATERAL (
		    SELECT u.id, u.display_name
		    FROM audit_logs l JOIN users u ON u.id = l.actor_user_id
		    WHERE l.application_id = proxy_hosts.application_id AND l.resource_id = proxy_hosts.id::text
		      AND l.resource_type = 'proxy_host' AND l.action = 'proxy_host.create'
		    ORDER BY l.id LIMIT 1
		) creator ON true
		LEFT JOIN LATERAL (
		    SELECT u.display_name
		    FROM audit_logs l JOIN users u ON u.id = l.actor_user_id
		    WHERE l.application_id = proxy_hosts.application_id AND l.resource_id = proxy_hosts.id::text
		      AND l.resource_type = 'proxy_host' AND l.action IN ('proxy_host.create', 'proxy_host.update', 'certificate.request')
		    ORDER BY l.id DESC LIMIT 1
		) editor ON true
		WHERE ($2::text = '' OR proxy_hosts.application_id = NULLIF($2, '')::uuid)
		ORDER BY proxy_hosts.primary_domain`, userID, workspaceID)
	if err != nil {
		return nil, fmt.Errorf("list proxy hosts: %w", err)
	}
	defer rows.Close()

	hosts := make([]ProxyHost, 0)
	for rows.Next() {
		var host ProxyHost
		if err := rows.Scan(
			&host.ID,
			&host.ApplicationID,
			&host.Application,
			&host.Name,
			&host.Enabled,
			&host.PrimaryDomain,
			&host.UpstreamURL,
			&host.UpstreamCount,
			&host.LoadBalancing,
			&host.TLSMode, &host.TLSStatus,
			&host.WAFMode,
			&host.RateLimitEnabled,
			&host.AccessRestricted,
			&host.ConfigurationStatus,
			&host.ConfigurationError,
			&host.CanWrite,
			&host.Version,
			&host.CreatedBy, &host.CreatedByID, &host.LastModifiedBy, &host.GeoRestricted,
		); err != nil {
			return nil, fmt.Errorf("scan proxy host: %w", err)
		}
		hosts = append(hosts, host)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate proxy hosts: %w", err)
	}
	return hosts, nil
}

func (store *Store) CreateProxyHost(ctx context.Context, userID string, params CreateProxyHostParams) (CreateProxyHostResult, error) {
	params.ApplicationID = strings.TrimSpace(params.ApplicationID)
	if params.ApplicationID == "" {
		return CreateProxyHostResult{}, validationError(errors.New("applicationId is required"))
	}
	params.Name = strings.TrimSpace(params.Name)
	if params.Name == "" {
		if primaryDomain, err := model.NormalizeDomain(params.PrimaryDomain); err == nil {
			params.Name = primaryDomain
		}
	}
	if len(params.Upstreams) == 0 {
		return CreateProxyHostResult{}, validationError(errors.New("at least one upstream is required"))
	}
	site := model.Site{
		ID:              "proxy-host",
		Name:            params.Name,
		Enabled:         true,
		Domains:         append([]string{params.PrimaryDomain}, params.DomainAliases...),
		Upstreams:       params.Upstreams,
		LoadBalancing:   params.LoadBalancing,
		RateLimit:       params.RateLimit,
		WAF:             params.WAF,
		SecurityHeaders: params.SecurityHeaders,
		MaxBodySizeMB:   params.MaxBodySizeMB,
	}
	if params.Access != nil {
		site.Access = *params.Access
	}
	if err := site.Validate(); err != nil {
		return CreateProxyHostResult{}, validationError(err)
	}
	domain := site.Domains[0]
	hostID, err := randomUUID()
	if err != nil {
		return CreateProxyHostResult{}, err
	}

	transaction, err := store.Pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return CreateProxyHostResult{}, fmt.Errorf("begin proxy host create: %w", err)
	}
	defer transaction.Rollback(ctx) //nolint:errcheck

	if err := lockGatewayMutation(ctx, transaction); err != nil {
		return CreateProxyHostResult{}, err
	}
	allowed, err := hasApplicationPermission(ctx, transaction, userID, params.ApplicationID, "proxy_hosts.write")
	if err != nil {
		return CreateProxyHostResult{}, err
	}
	if !allowed {
		return CreateProxyHostResult{}, ErrForbidden
	}

	if params.Access != nil || site.RateLimit.Enabled || site.WAF.Mode != "off" || !site.SecurityHeaders {
		if err := requireSecurityWrite(ctx, transaction, userID, params.ApplicationID); err != nil {
			return CreateProxyHostResult{}, err
		}
	}

	if err := store.checkWorkspaceSite(ctx, transaction, userID, params.ApplicationID, site); err != nil {
		return CreateProxyHostResult{}, err
	}
	tlsPolicy, _ := json.Marshal(model.TLSPolicy{Mode: "off", RedirectHTTP: true})
	rateLimitPolicy, _ := json.Marshal(site.RateLimit)
	wafPolicy, _ := json.Marshal(site.WAF)
	geoPolicy, _ := json.Marshal(model.GeoPolicy{Mode: "off"})
	accessPolicy, _ := json.Marshal(site.Access)

	_, err = transaction.Exec(ctx, `
		INSERT INTO proxy_hosts (
		    id, application_id, name, enabled, primary_domain,
		    tls_policy, rate_limit_policy, waf_policy, geo_policy, access_policy,
		    load_balancing, security_headers, max_body_size_mb
		) VALUES ($1, $2, $3, true, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
		hostID,
		params.ApplicationID,
		params.Name,
		domain,
		tlsPolicy,
		rateLimitPolicy,
		wafPolicy,
		geoPolicy,
		accessPolicy,
		site.LoadBalancing,
		site.SecurityHeaders,
		site.MaxBodySizeMB,
	)
	if err != nil {
		var databaseError *pgconn.PgError
		if errors.As(err, &databaseError) && databaseError.Code == "23505" {
			return CreateProxyHostResult{}, ErrConflict
		}
		return CreateProxyHostResult{}, fmt.Errorf("insert proxy host: %w", err)
	}
	for _, hostDomain := range site.Domains {
		if _, err := transaction.Exec(ctx, `
			INSERT INTO proxy_host_domains (proxy_host_id, domain) VALUES ($1, $2)`, hostID, hostDomain); err != nil {
			var databaseError *pgconn.PgError
			if errors.As(err, &databaseError) && databaseError.Code == "23505" {
				return CreateProxyHostResult{}, ErrConflict
			}
			return CreateProxyHostResult{}, fmt.Errorf("insert proxy host domain: %w", err)
		}
	}
	for index, upstream := range site.Upstreams {
		upstreamID, err := randomUUID()
		if err != nil {
			return CreateProxyHostResult{}, err
		}
		if _, err := transaction.Exec(ctx, `
			INSERT INTO upstreams (id, proxy_host_id, url, weight, max_fails, fail_after_seconds, backup, position)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, upstreamID, hostID, upstream.URL, upstream.Weight, upstream.MaxFails, upstream.FailAfter, upstream.Backup, index); err != nil {
			return CreateProxyHostResult{}, fmt.Errorf("insert upstream: %w", err)
		}
	}
	if _, err := transaction.Exec(ctx, `
		INSERT INTO audit_logs (
		    actor_user_id, application_id, action, resource_type, resource_id, request_id, source_ip, details
		) VALUES ($1, $2, 'proxy_host.create', 'proxy_host', $3, $4, NULLIF($5, '')::inet, $6)`,
		userID,
		params.ApplicationID,
		hostID,
		params.RequestID,
		params.SourceIP,
		map[string]any{"domain": domain, "upstreams": len(site.Upstreams)},
	); err != nil {
		return CreateProxyHostResult{}, fmt.Errorf("write proxy host audit log: %w", err)
	}

	deployment, config, err := createDeploymentRecord(ctx, transaction, userID, CreateDeploymentParams{
		workspaceID: params.ApplicationID, hostID: hostID, domain: domain, trigger: "proxy_host.create",
		RequestID: params.RequestID,
		SourceIP:  params.SourceIP,
	})
	if err != nil {
		return CreateProxyHostResult{}, err
	}
	if _, err := transaction.Exec(ctx, `
		UPDATE proxy_hosts SET desired_generation = $2 WHERE id = $1`,
		hostID, deployment.Generation,
	); err != nil {
		return CreateProxyHostResult{}, fmt.Errorf("record proxy host generation: %w", err)
	}

	var applicationName string
	if err := transaction.QueryRow(ctx, "SELECT name FROM applications WHERE id = $1", params.ApplicationID).Scan(&applicationName); err != nil {
		return CreateProxyHostResult{}, fmt.Errorf("read created proxy host application: %w", err)
	}
	if err := transaction.Commit(ctx); err != nil {
		return CreateProxyHostResult{}, fmt.Errorf("commit proxy host create: %w", err)
	}

	return CreateProxyHostResult{
		ProxyHost: ProxyHost{
			ID:                  hostID,
			ApplicationID:       params.ApplicationID,
			Application:         applicationName,
			Name:                params.Name,
			Enabled:             true,
			PrimaryDomain:       domain,
			UpstreamURL:         site.Upstreams[0].URL,
			UpstreamCount:       len(site.Upstreams),
			LoadBalancing:       site.LoadBalancing,
			TLSMode:             "off",
			WAFMode:             site.WAF.Mode,
			RateLimitEnabled:    site.RateLimit.Enabled,
			CanWrite:            true,
			ConfigurationStatus: "applying",
			Version:             1,
		},
		Deployment: deployment,
		Config:     config,
	}, nil
}

func validationError(err error) error {
	return fmt.Errorf("%w: %w", ErrValidation, err)
}

func requireSecurityWrite(ctx context.Context, tx pgx.Tx, userID, applicationID string) error {
	allowed, err := hasApplicationPermission(ctx, tx, userID, applicationID, "security.write")
	if err != nil {
		return err
	}
	if !allowed {
		return ErrForbidden
	}
	return nil
}

func hasApplicationPermission(ctx context.Context, transaction pgx.Tx, userID, applicationID, permission string) (bool, error) {
	var allowed bool
	err := transaction.QueryRow(ctx, `
		SELECT EXISTS (
		    SELECT 1
		    FROM user_platform_roles
		    JOIN role_permissions ON role_permissions.role_id = user_platform_roles.role_id
		    WHERE user_platform_roles.user_id = $1
		      AND role_permissions.permission_name = 'platform.admin'
		) OR EXISTS (
		    SELECT 1
		    FROM application_memberships
		    JOIN role_permissions ON role_permissions.role_id = application_memberships.role_id
		    WHERE application_memberships.user_id = $1
		      AND application_memberships.application_id = $2
		      AND role_permissions.permission_name = $3
		)`, userID, applicationID, permission).Scan(&allowed)
	if err != nil {
		return false, fmt.Errorf("check application permission: %w", err)
	}
	return allowed, nil
}

type Overview struct {
	ProxyHosts   int `json:"proxyHosts"`
	Certificates int `json:"certificates"`
	BlockedToday int `json:"blockedToday"`
}

func (store *Store) Overview(ctx context.Context, userID, workspaceID string) (Overview, error) {
	if workspaceID != "" && !validWorkspaceID(workspaceID) {
		return Overview{}, validationError(errors.New("invalid workspaceId"))
	}
	var overview Overview
	err := store.Pool.QueryRow(ctx, visibleApplications+`
		SELECT COUNT(*),
		       COUNT(*) FILTER (WHERE COALESCE(proxy_hosts.tls_policy->>'mode', 'off') <> 'off')
		FROM proxy_hosts
		JOIN visible ON visible.id = proxy_hosts.application_id
		WHERE ($2::text = '' OR proxy_hosts.application_id = NULLIF($2, '')::uuid)`, userID, workspaceID).Scan(&overview.ProxyHosts, &overview.Certificates)
	if err != nil {
		return Overview{}, fmt.Errorf("read overview: %w", err)
	}
	return overview, nil
}

// PendingRemovals compares the last confirmed gateway snapshot with the
// desired hosts. Deleted rows retain ownership in the transactional audit log.
func (s *Store) PendingRemovals(ctx context.Context, userID, workspaceID string) ([]string, error) {
	if workspaceID != "" && !validWorkspaceID(workspaceID) {
		return nil, validationError(errors.New("invalid workspaceId"))
	}
	rows, err := s.Pool.Query(ctx, visibleApplications+`
		SELECT DISTINCT site->'domains'->>0 AS domain
		FROM gateway_state g
		JOIN config_revisions r ON r.generation = g.active_generation
		CROSS JOIN LATERAL jsonb_array_elements(NULLIF(r.desired_state->'sites', 'null'::jsonb)) site
		JOIN audit_logs l ON l.resource_id = site->>'id'
		  AND l.resource_type = 'proxy_host' AND l.action = 'proxy_host.delete'
		JOIN visible v ON v.id = l.application_id
		WHERE ($2::text = '' OR v.id = NULLIF($2, '')::uuid)
		ORDER BY domain`, userID, workspaceID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}
