package store

import (
	"context"
	"time"

	"github.com/afdaan/proxy-manager/internal/model"
)

type MonitorTarget struct {
	ID, Domain string
	Version    int64
	Automatic  bool
	URLs       []string
}

func (s *Store) MonitorTargets(ctx context.Context) ([]MonitorTarget, error) {
	rows, err := s.Pool.Query(ctx, `
 SELECT h.id,h.primary_domain,h.version,COALESCE(h.tls_policy->>'mode'='automatic',false),
 h.enabled AND h.desired_generation>0 AND h.desired_generation<=g.active_generation,
 a.policy,g.protected_networks,ARRAY(SELECT url FROM upstreams WHERE proxy_host_id=h.id)
 FROM proxy_hosts h JOIN applications a ON a.id=h.application_id CROSS JOIN gateway_state g
 ORDER BY random()`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var targets []MonitorTarget
	for rows.Next() {
		var t MonitorTarget
		var active *bool
		var policy *model.WorkspacePolicy
		var networks ProtectedNetworks
		if err := rows.Scan(&t.ID, &t.Domain, &t.Version, &t.Automatic, &active, &policy, &networks.Networks, &t.URLs); err != nil {
			return nil, err
		}
		prefixes, err := networks.prefixes()
		if err != nil {
			return nil, err
		}
		if policy == nil {
			policy = &model.WorkspacePolicy{Unrestricted: true}
		}
		site := model.Site{Domains: []string{t.Domain}}
		for _, raw := range t.URLs {
			u := model.Upstream{URL: raw}
			if _, err := u.Validate(); err != nil {
				site.Upstreams = nil
				break
			}
			site.Upstreams = append(site.Upstreams, u)
		}
		if active == nil || !*active || len(t.URLs) > 16 || policy.Check(site, prefixes) != nil {
			t.URLs = nil
		}
		if len(t.URLs) > 0 || t.Automatic {
			targets = append(targets, t)
		}
	}
	return targets, rows.Err()
}

func (s *Store) RecordHealth(ctx context.Context, t MonitorTarget, online int, latency int64) error {
	_, err := s.Pool.Exec(ctx, `
 WITH sample AS (
 SELECT CASE WHEN $3::int>0 THEN 0 ELSE LEAST(3,1+COALESCE((
 SELECT failures FROM health_samples WHERE host_id=$1 AND version=$2
 AND checked_at>now()-interval '90 seconds' ORDER BY checked_at DESC LIMIT 1),0)) END AS failures
 )
 INSERT INTO health_samples(host_id,version,latency_ms,failures,status)
 SELECT h.id,h.version,$4,failures,CASE WHEN failures=3 THEN 'offline'
 WHEN $3=$5::int THEN 'online' ELSE 'degraded' END
 FROM proxy_hosts h CROSS JOIN sample WHERE h.id=$1 AND h.version=$2 AND h.enabled`,
		t.ID, t.Version, online, latency, len(t.URLs))
	return err
}

type HealthEvent struct {
	Status string    `json:"status"`
	At     time.Time `json:"at"`
}
type Health struct {
	Status    string        `json:"status"`
	CheckedAt *time.Time    `json:"checkedAt,omitempty"`
	Latency   *int          `json:"latencyMs,omitempty"`
	Day       *float64      `json:"uptime24h,omitempty"`
	Week      *float64      `json:"uptime7d,omitempty"`
	Events    []HealthEvent `json:"events,omitempty"`
}
type OperationHost struct {
	ProxyHost
	Health Health `json:"health"`
}

func (s *Store) Operations(ctx context.Context, user, workspace string) ([]OperationHost, error) {
	hosts, err := s.ListProxyHosts(ctx, user, workspace)
	if err != nil {
		return nil, err
	}
	items := make([]OperationHost, len(hosts))
	ids := make([]string, len(hosts))
	byID := make(map[string]*Health, len(hosts))
	for i, h := range hosts {
		items[i].ProxyHost = h
		ids[i] = h.ID
		items[i].Health.Status = "unknown"
		if !h.Enabled {
			items[i].Health.Status = "disabled"
		}
		byID[h.ID] = &items[i].Health
	}
	if len(ids) == 0 {
		return items, nil
	}
	rows, err := s.Pool.Query(ctx, `
 WITH samples AS (
 SELECT s.*,lag(status) OVER (PARTITION BY host_id ORDER BY checked_at) AS previous
 FROM health_samples s WHERE host_id=ANY($1::uuid[]) AND checked_at>now()-interval '7 days'
 ), totals(host_id,latest,day,week,events) AS (
 SELECT host_id,MAX(checked_at) AS latest,
 100*avg((failures=0)::int) FILTER(WHERE checked_at>now()-interval '24 hours'),
 100*avg((failures=0)::int),
 (array_agg(jsonb_build_object('status',status,'at',checked_at) ORDER BY checked_at DESC)
 FILTER(WHERE status<>previous))[1:20] AS events
 FROM samples GROUP BY host_id
 )
 SELECT t.host_id,s.status,s.checked_at,s.latency_ms,t.day,t.week,to_jsonb(t.events),
 s.version=h.version AND s.checked_at>now()-interval '150 seconds'
 FROM totals t JOIN health_samples s ON s.host_id=t.host_id AND s.checked_at=t.latest
 JOIN proxy_hosts h ON h.id=t.host_id`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, status string
		var fresh bool
		var h Health
		if err := rows.Scan(&id, &status, &h.CheckedAt, &h.Latency, &h.Day, &h.Week, &h.Events, &fresh); err != nil {
			return nil, err
		}
		h.Status = byID[id].Status
		if fresh && h.Status != "disabled" {
			h.Status = status
		} else {
			h.Latency = nil
		}
		*byID[id] = h
	}
	return items, rows.Err()
}
