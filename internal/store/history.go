package store

import (
	"context"
	"time"

	"github.com/afdaan/proxy-manager/internal/model"
	"github.com/jackc/pgx/v5"
)

type HostRevision struct {
	Generation int64      `json:"generation"`
	CreatedAt  time.Time  `json:"createdAt"`
	Site       model.Site `json:"site"`
}

// Only successful snapshots of this host. Ignore redeployments caused by other hosts.
func (s *Store) HostHistory(ctx context.Context, user, id, workspace string, generation int64) ([]HostRevision, error) {
	if !validWorkspaceID(id) || generation < 0 {
		return nil, ErrNotFound
	}
	host, err := s.GetProxyHost(ctx, user, id, workspace)
	if err != nil {
		return nil, err
	}
	rows, err := s.Pool.Query(ctx, `
 WITH snapshots AS (
   SELECT r.generation,r.created_at, item - 'tls' - 'geo' - 'metadata' AS site
   FROM config_revisions r JOIN deployment_runs d ON d.config_revision_id=r.id
   CROSS JOIN LATERAL jsonb_array_elements(NULLIF(r.desired_state->'sites','null'::jsonb)) item
   WHERE d.status='succeeded' AND item->>'id'=$1 AND ($2::bigint=0 OR r.generation=$2)
 ), changes AS (
   SELECT *,lag(site) OVER (ORDER BY generation) AS previous FROM snapshots
 )
 SELECT generation,created_at,site FROM changes WHERE site IS DISTINCT FROM previous
 ORDER BY generation DESC LIMIT 30`, host.ID, generation)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[HostRevision])
}

func (s *Store) RollbackHost(ctx context.Context, user string, generation int64, p UpdateProxyHostParams) (CreateProxyHostResult, error) {
	if generation <= 0 {
		return CreateProxyHostResult{}, ErrNotFound
	}
	history, err := s.HostHistory(ctx, user, p.ID, "", generation)
	if err != nil {
		return CreateProxyHostResult{}, err
	}
	if len(history) != 1 || len(history[0].Site.Domains) == 0 {
		return CreateProxyHostResult{}, ErrNotFound
	}
	site := history[0].Site
	p.Name, p.PrimaryDomain, p.DomainAliases = site.Name, site.Domains[0], site.Domains[1:]
	p.Upstreams, p.LoadBalancing = site.Upstreams, site.LoadBalancing
	p.SecurityHeaders, p.MaxBodySizeMB = site.SecurityHeaders, site.MaxBodySizeMB
	p.WAF, p.RateLimit = site.WAF, site.RateLimit
	p.restoreGeneration = generation
	p.Access = &site.Access
	return s.UpdateProxyHost(ctx, user, p)
}
