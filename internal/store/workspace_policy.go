package store

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"strings"

	"github.com/afdaan/proxy-manager/internal/model"
	"github.com/jackc/pgx/v5"
)

// SetProtectedNetworks is called once, before serving requests.
func (s *Store) SetProtectedNetworks(raw string) error {
	var networks []netip.Prefix
	if strings.TrimSpace(raw) != "" {
		for _, item := range strings.Split(raw, ",") {
			prefix, err := model.ParseWorkspaceNetwork(strings.TrimSpace(item))
			if err != nil {
				return fmt.Errorf("protected address %q: %w", item, err)
			}
			networks = append(networks, prefix)
		}
	}
	s.protectedNetworks = networks
	return nil
}

type WorkspacePolicyResult struct {
	HostnameBackends  []string               `json:"hostnameBackends"`
	Policy            *model.WorkspacePolicy `json:"policy"`
	Version           int64                  `json:"version"`
	ProtectedNetworks []netip.Prefix         `json:"protectedNetworks"`
	Conflicts         []string               `json:"conflicts"`
}

func (s *Store) WorkspacePolicy(ctx context.Context, change WorkspaceChange, policy *model.WorkspacePolicy, version int64, save bool) (WorkspacePolicyResult, error) {
	result := WorkspacePolicyResult{HostnameBackends: []string{}, ProtectedNetworks: append([]netip.Prefix{}, s.protectedNetworks...), Conflicts: []string{}}
	if !validWorkspaceID(change.ID) {
		return result, ErrNotFound
	}
	err := pgx.BeginFunc(ctx, s.Pool, func(tx pgx.Tx) error {
		if save {
			// Serialize with both in-flight agent activation and host writes.
			if err := lockAccessManagement(ctx, tx); err != nil {
				return err
			}
			if err := lockGatewayMutation(ctx, tx); err != nil {
				return err
			}
		}
		admin, err := isPlatformAdministrator(ctx, tx, change.ActorID)
		if err != nil {
			return err
		}
		if !admin {
			return ErrForbidden
		}
		err = tx.QueryRow(ctx, "SELECT policy, version FROM applications WHERE id=$1", change.ID).Scan(&result.Policy, &result.Version)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if policy == nil {
			if save {
				return validationError(errors.New("policy required"))
			}
			rows, err := tx.Query(ctx, `SELECT DISTINCT h.primary_domain,u.url FROM proxy_hosts h JOIN upstreams u ON h.id=u.proxy_host_id WHERE h.application_id=$1 ORDER BY h.primary_domain,u.url`, change.ID)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var domain, raw string
				if err := rows.Scan(&domain, &raw); err != nil {
					return err
				}
				u, err := url.Parse(raw)
				if err != nil {
					return err
				}
				if _, err := netip.ParseAddr(u.Hostname()); err != nil {
					result.HostnameBackends = append(result.HostnameBackends, domain+": "+raw)
				}
			}
			return rows.Err()
		}
		if version != result.Version {
			return ErrStaleVersion
		}
		if err := policy.Validate(); err != nil {
			return validationError(err)
		}
		previous := result.Policy
		result.Policy = policy
		// Every host mutation records a full snapshot. Include the previous live
		// generation even when a delete or disable is still waiting to apply.
		rows, err := tx.Query(ctx, `
			WITH snapshots AS (
			    SELECT desired_state FROM config_revisions
			    WHERE generation = (SELECT max(generation) FROM config_revisions)
			       OR generation = (SELECT active_generation FROM gateway_state)
			       OR id IN (SELECT config_revision_id FROM deployment_runs WHERE status = 'applying')
			)
			SELECT site FROM snapshots,
			       jsonb_array_elements(NULLIF(desired_state->'sites','null'::jsonb)) site
			WHERE site->>'id' IN (
			    SELECT id::text FROM proxy_hosts WHERE application_id = $1
			    UNION ALL
			    SELECT resource_id FROM audit_logs WHERE application_id = $1 AND action = 'proxy_host.delete'
			)
			ORDER BY site->'domains'->>0`, change.ID)
		if err != nil {
			return err
		}
		defer rows.Close()
		seen := map[string]bool{}
		for rows.Next() {
			var site model.Site
			if err := rows.Scan(&site); err != nil {
				return err
			}
			if err := s.checkPolicy(policy, site); err != nil {
				conflict := strings.Join(site.Domains, ", ") + ": " + strings.TrimPrefix(err.Error(), ErrValidation.Error()+": ")
				if !seen[conflict] {
					result.Conflicts = append(result.Conflicts, conflict)
					seen[conflict] = true
				}
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if !save {
			return nil
		}
		if len(result.Conflicts) > 0 {
			return ErrConflict
		}
		err = tx.QueryRow(ctx, "UPDATE applications SET policy=$2,version=version+1,updated_at=now() WHERE id=$1 RETURNING version", change.ID, policy).Scan(&result.Version)
		if err != nil {
			return err
		}
		return insertAuditLog(ctx, tx, change.ActorID, "workspace.policy", "application", change.ID, change.RequestID, change.SourceIP, map[string]any{"previous": previous, "policy": policy})
	})
	return result, err
}

func (s *Store) checkPolicy(policy *model.WorkspacePolicy, site model.Site) error {
	if len(s.protectedNetworks) == 0 {
		return validationError(errors.New("protected networks must be configured before publishing"))
	}
	if err := policy.Check(site, s.protectedNetworks); err != nil {
		return validationError(err)
	}
	return nil
}

func (s *Store) checkWorkspaceSite(ctx context.Context, tx pgx.Tx, userID, id string, site model.Site) error {
	var policy *model.WorkspacePolicy
	if err := tx.QueryRow(ctx, "SELECT policy FROM applications WHERE id=$1", id).Scan(&policy); err != nil {
		return err
	}
	if policy != nil {
		return s.checkPolicy(policy, site)
	}
	admin, err := isPlatformAdministrator(ctx, tx, userID)
	if err != nil {
		return err
	}
	if !admin {
		return validationError(errors.New("an administrator must configure workspace restrictions before publishing"))
	}
	return nil
}

func (s *Store) checkDeploymentPolicies(ctx context.Context, tx pgx.Tx, sites []model.Site) error {
	rows, err := tx.Query(ctx, "SELECT h.id,a.policy FROM proxy_hosts h JOIN applications a ON a.id=h.application_id WHERE h.enabled")
	if err != nil {
		return err
	}
	defer rows.Close()
	policies := make(map[string]*model.WorkspacePolicy)
	for rows.Next() {
		var id string
		var policy *model.WorkspacePolicy
		if err := rows.Scan(&id, &policy); err != nil {
			return err
		}
		policies[id] = policy
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, site := range sites {
		policy, exists := policies[site.ID]
		if !exists {
			return validationError(errors.New("proxy host no longer enabled"))
		}
		if policy != nil {
			if err := s.checkPolicy(policy, site); err != nil {
				return fmt.Errorf("%s: %w", site.Name, err)
			}
		}
	}
	return nil
}
