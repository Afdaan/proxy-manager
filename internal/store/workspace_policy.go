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

type ProtectedNetworks struct {
	Networks []string `json:"networks"`
	Version  int64    `json:"version"`
}

func (n ProtectedNetworks) prefixes() ([]netip.Prefix, error) {
	if len(n.Networks) > 128 {
		return nil, validationError(errors.New("at most 128 protected IPs or CIDRs"))
	}
	prefixes := make([]netip.Prefix, 0, len(n.Networks))
	for _, raw := range n.Networks {
		prefix, err := model.ParseWorkspaceNetwork(raw)
		if err != nil {
			return nil, validationError(fmt.Errorf("%s: %w", raw, err))
		}
		prefixes = append(prefixes, prefix)
	}
	return prefixes, nil
}

func loadProtectedNetworks(ctx context.Context, tx pgx.Tx) (ProtectedNetworks, error) {
	var n ProtectedNetworks
	err := tx.QueryRow(ctx, "SELECT protected_networks, networks_version FROM gateway_state WHERE singleton").Scan(&n.Networks, &n.Version)
	return n, err
}

func policyAccess(ctx context.Context, tx pgx.Tx, actor string, save bool) error {
	if save {
		// Serialize with both in-flight agent activation and host writes.
		if err := lockAccessManagement(ctx, tx); err != nil {
			return err
		}
		if err := lockGatewayMutation(ctx, tx); err != nil {
			return err
		}
	}
	admin, err := isPlatformAdministrator(ctx, tx, actor)
	if err != nil {
		return err
	}
	if !admin {
		return ErrForbidden
	}
	return nil
}

func (s *Store) GatewayNetworks(ctx context.Context, change WorkspaceChange, input *ProtectedNetworks) (ProtectedNetworks, error) {
	var result ProtectedNetworks
	err := pgx.BeginFunc(ctx, s.Pool, func(tx pgx.Tx) error {
		if err := policyAccess(ctx, tx, change.ActorID, input != nil); err != nil {
			return err
		}
		current, err := loadProtectedNetworks(ctx, tx)
		if err != nil {
			return err
		}
		result = current
		if input == nil {
			return nil
		}
		if input.Version != current.Version {
			return ErrStaleVersion
		}
		if input.Networks == nil {
			return validationError(errors.New("networks list required"))
		}
		prefixes, err := input.prefixes()
		if err != nil {
			return err
		}
		conflicts, err := policyConflicts(ctx, tx, "", nil, prefixes)
		if err != nil {
			return err
		}
		if len(conflicts) > 0 {
			return fmt.Errorf("%w: %s", ErrConflict, strings.Join(conflicts, "; "))
		}
		result = *input
		err = tx.QueryRow(ctx, "UPDATE gateway_state SET protected_networks=$1, networks_version=networks_version+1 WHERE singleton RETURNING networks_version", input.Networks).Scan(&result.Version)
		if err != nil {
			return err
		}
		return insertAuditLog(ctx, tx, change.ActorID, "gateway.protected_networks", "gateway", "global", change.RequestID, change.SourceIP, map[string]any{"previous": current.Networks, "networks": input.Networks})
	})
	return result, err
}

type WorkspacePolicyResult struct {
	HostnameBackends  []string               `json:"hostnameBackends"`
	Policy            *model.WorkspacePolicy `json:"policy"`
	Version           int64                  `json:"version"`
	ProtectedNetworks []netip.Prefix         `json:"protectedNetworks"`
	Conflicts         []string               `json:"conflicts"`
}

func (s *Store) WorkspacePolicy(ctx context.Context, change WorkspaceChange, policy *model.WorkspacePolicy, version int64, save bool) (WorkspacePolicyResult, error) {
	result := WorkspacePolicyResult{HostnameBackends: []string{}, Conflicts: []string{}}
	if !validWorkspaceID(change.ID) {
		return result, ErrNotFound
	}
	err := pgx.BeginFunc(ctx, s.Pool, func(tx pgx.Tx) error {
		if err := policyAccess(ctx, tx, change.ActorID, save); err != nil {
			return err
		}
		n, err := loadProtectedNetworks(ctx, tx)
		if err != nil {
			return err
		}
		result.ProtectedNetworks, err = n.prefixes()
		if err != nil {
			return err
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
		result.Conflicts, err = policyConflicts(ctx, tx, change.ID, policy, result.ProtectedNetworks)
		if err != nil {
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

func policyConflicts(ctx context.Context, tx pgx.Tx, workspaceID string, policy *model.WorkspacePolicy, protected []netip.Prefix) ([]string, error) {
	var id any
	if workspaceID != "" {
		id = workspaceID
	}
	conflicts := []string{}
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
			WHERE $1::uuid IS NULL OR site->>'id' IN (
			    SELECT id::text FROM proxy_hosts WHERE application_id = $1
			    UNION ALL
			    SELECT resource_id FROM audit_logs WHERE application_id = $1 AND action = 'proxy_host.delete'
			)
			ORDER BY site->'domains'->>0`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	seen := map[string]bool{}
	for rows.Next() {
		var site model.Site
		if err := rows.Scan(&site); err != nil {
			return nil, err
		}
		if err := checkPolicy(policy, site, protected); err != nil {
			conflict := strings.Join(site.Domains, ", ") + ": " + strings.TrimPrefix(err.Error(), ErrValidation.Error()+": ")
			if !seen[conflict] {
				conflicts = append(conflicts, conflict)
				seen[conflict] = true
			}
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return conflicts, nil
}

func checkPolicy(policy *model.WorkspacePolicy, site model.Site, protected []netip.Prefix) error {
	if policy != nil {
		if err := policy.Check(site, protected); err != nil {
			return validationError(err)
		}
		return nil
	}
	// Legacy hostnames are not resolved here. Only literal addresses can be compared safely.
	for _, backend := range site.Upstreams {
		u, err := url.Parse(backend.URL)
		if err != nil {
			return validationError(err)
		}
		ip, err := netip.ParseAddr(u.Hostname())
		if err != nil {
			continue
		}
		for _, prefix := range protected {
			if prefix.Contains(ip.Unmap()) {
				return validationError(errors.New("backend IP is protected"))
			}
		}
	}
	return nil
}

func (s *Store) checkWorkspaceSite(ctx context.Context, tx pgx.Tx, userID, id string, site model.Site) error {
	var policy *model.WorkspacePolicy
	if err := tx.QueryRow(ctx, "SELECT policy FROM applications WHERE id=$1", id).Scan(&policy); err != nil {
		return err
	}
	if policy == nil {
		admin, err := isPlatformAdministrator(ctx, tx, userID)
		if err != nil {
			return err
		}
		if !admin {
			return validationError(errors.New("an administrator must configure workspace restrictions before publishing"))
		}
	}
	n, err := loadProtectedNetworks(ctx, tx)
	if err != nil {
		return err
	}
	prefixes, err := n.prefixes()
	if err != nil {
		return err
	}
	return checkPolicy(policy, site, prefixes)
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
	n, err := loadProtectedNetworks(ctx, tx)
	if err != nil {
		return err
	}
	prefixes, err := n.prefixes()
	if err != nil {
		return err
	}
	for _, site := range sites {
		policy, exists := policies[site.ID]
		if !exists {
			return validationError(errors.New("proxy host no longer enabled"))
		}
		if err := checkPolicy(policy, site, prefixes); err != nil {
			return fmt.Errorf("%s: %w", site.Name, err)
		}
	}
	return nil
}

// AuthorizeProbe applies publishing restrictions even for unsaved targets.
// Require literal IPs for legacy admin workspaces too, before any network I/O.
func (s *Store) AuthorizeProbe(ctx context.Context, user, id string, site model.Site) error {
	if !validWorkspaceID(id) {
		return ErrNotFound
	}
	tx, err := s.Pool.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	allowed, err := hasApplicationPermission(ctx, tx, user, id, "proxy_hosts.write")
	if err != nil {
		return err
	}
	if !allowed {
		return ErrForbidden
	}
	if err := (model.WorkspacePolicy{Unrestricted: true}).Check(site, nil); err != nil {
		return validationError(err)
	}
	return s.checkWorkspaceSite(ctx, tx, user, id, site)
}
