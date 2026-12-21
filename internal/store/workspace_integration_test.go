package store

import (
	"errors"
	"os"
	"strings"
	"testing"

	database "github.com/afdaan/proxy-manager/db"
	"github.com/afdaan/proxy-manager/internal/model"
	"github.com/jackc/pgx/v5/pgxpool"
)

// PM_TEST_DATABASE_URL must allow creation of a temporary schema.
func TestWorkspaceIsolation(t *testing.T) {
	dsn := os.Getenv("PM_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set PM_TEST_DATABASE_URL to run PostgreSQL integration checks")
	}
	ctx := t.Context()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	cfg, err := pgxpool.ParseConfig(dsn)
	check(err)
	id, err := randomUUID()
	check(err)
	schema := "pm_test_" + strings.ReplaceAll(id, "-", "")
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	check(err)
	defer pool.Close()
	_, err = pool.Exec(ctx, "CREATE SCHEMA "+schema)
	check(err)
	defer func() { _, err := pool.Exec(ctx, "DROP SCHEMA "+schema+" CASCADE"); check(err) }()
	check(database.Migrate(ctx, pool))
	s := Store{Pool: pool}
	const admin = "00000000-0000-4000-8000-000000000011"
	const owner = "00000000-0000-4000-8000-000000000012"
	const member = "00000000-0000-4000-8000-000000000013"
	for v, name := range map[string]string{admin: "Admin", owner: "Owner", member: "Member"} {
		_, err = pool.Exec(ctx, "INSERT INTO users(id,email,display_name,password_hash) VALUES($1,$2,$3,'unused')", v, v+"@example.org", name)
		check(err)
	}
	_, err = pool.Exec(ctx, "INSERT INTO user_platform_roles VALUES($1,$2)", admin, platformAdminRoleID)
	check(err)
	change := WorkspaceChange{ActorID: admin, RequestID: "test"}
	a, err := s.SaveWorkspace(ctx, change, "School", "school", owner+"@example.org", false)
	check(err)
	b, err := s.SaveWorkspace(ctx, change, "Private", "private", admin+"@example.org", true)
	check(err)
	change.ID = a
	change.ActorID = owner
	members, err := s.WorkspaceMembers(ctx, owner, a)
	check(err)
	if len(members.Members) != 1 {
		t.Fatal("expected owner")
	}
	if err = s.SetWorkspaceMember(ctx, change, owner+"@example.org", "", members.Members[0].Version); !errors.Is(err, ErrLastOwner) {
		t.Fatalf("last owner: %v", err)
	}
	_, err = s.UpdateManagedUser(ctx, admin, UpdateManagedUserParams{
		ID: owner, Email: owner + "@example.org", DisplayName: "Teacher", Enabled: false,
		Version: members.Members[0].Version, Memberships: []MembershipInput{{ApplicationID: a, RoleID: applicationOwnerRoleID}},
	})
	if !errors.Is(err, ErrLastOwner) {
		t.Fatalf("disable last owner: %v", err)
	}
	const operator = "00000000-0000-4000-8000-000000000103"
	email := member + "@example.org"
	check(s.SetWorkspaceMember(ctx, change, email, operator, 0))
	if err = s.SetWorkspaceMember(ctx, change, email, operator, 0); !errors.Is(err, ErrStaleVersion) {
		t.Fatalf("stale membership: %v", err)
	}
	if _, err = s.WorkspaceMembers(ctx, owner, b); !errors.Is(err, ErrForbidden) {
		t.Fatalf("cross-workspace membership: %v", err)
	}
	apps, err := s.ListApplications(ctx, member)
	check(err)
	if len(apps) != 1 || !apps[0].CanWrite || apps[0].CanDelete || apps[0].CanManageMembers || apps[0].CanManageSecurity {
		t.Fatalf("operator: %+v", apps)
	}
	params := CreateProxyHostParams{ApplicationID: a, PrimaryDomain: "test.example.org", SecurityHeaders: true, Upstreams: []model.Upstream{{URL: "http://192.168.1.5:8000", Weight: 1}}}
	if _, err = s.CreateProxyHost(ctx, member, params); !errors.Is(err, ErrValidation) {
		t.Fatalf("workspace without policy: %v", err)
	}
	policy := model.WorkspacePolicy{
		AllowedNetworks: []string{"192.168.1.0/24"},
		AllowedPorts:    []string{"8000-8080"},
		AllowedDomains:  []string{"*.example.org"},
	}
	if _, err = s.WorkspacePolicy(ctx, change, &policy, 1, true); !errors.Is(err, ErrForbidden) {
		t.Fatalf("owner changing restrictions: %v", err)
	}
	school := WorkspaceChange{ID: a, ActorID: admin, RequestID: "test"}
	for _, id := range []string{a, b} {
		target := WorkspaceChange{ID: id, ActorID: admin, RequestID: "test"}
		initial, err := s.WorkspacePolicy(ctx, target, nil, 0, false)
		check(err)
		if initial.Policy.Unrestricted != (id == b) {
			t.Fatal("wrong initial mode")
		}
		_, err = s.WorkspacePolicy(ctx, target, &policy, initial.Version, true)
		check(err)
		if _, err = s.WorkspacePolicy(ctx, target, &policy, initial.Version, true); !errors.Is(err, ErrStaleVersion) {
			t.Fatalf("stale policy: %v", err)
		}
	}
	networks, err := s.GatewayNetworks(ctx, school, nil)
	check(err)
	if len(networks.Networks) != 0 {
		t.Fatal("protected IPs should start empty")
	}
	apps, err = s.ListApplications(ctx, member)
	check(err)
	if !apps[0].CanPublish {
		t.Fatal("empty optional list blocked publication")
	}
	networks.Networks = []string{"192.168.1.1/24"}
	if _, err = s.GatewayNetworks(ctx, school, &networks); !errors.Is(err, ErrValidation) {
		t.Fatalf("invalid prefix: %v", err)
	}
	networks.Networks = []string{"192.168.1.1"}
	if _, err = s.GatewayNetworks(ctx, change, &networks); !errors.Is(err, ErrForbidden) {
		t.Fatalf("nonadmin: %v", err)
	}
	saved, err := s.GatewayNetworks(ctx, school, &networks)
	check(err)
	if _, err = s.GatewayNetworks(ctx, school, &networks); !errors.Is(err, ErrStaleVersion) {
		t.Fatalf("stale networks: %v", err)
	}
	denied := params
	denied.DomainAliases = []string{"notexample.org"}
	if _, err = s.CreateProxyHost(ctx, member, denied); !errors.Is(err, ErrValidation) {
		t.Fatalf("denied alias: %v", err)
	}
	denied.DomainAliases = nil
	denied.Upstreams = append(params.Upstreams, model.Upstream{URL: "http://192.168.1.1:8000", Backup: true})
	if _, err = s.CreateProxyHost(ctx, member, denied); !errors.Is(err, ErrValidation) {
		t.Fatalf("protected backup: %v", err)
	}
	saved.Networks = []string{}
	saved, err = s.GatewayNetworks(ctx, school, &saved)
	check(err)
	result, err := s.CreateProxyHost(ctx, member, params)
	check(err)
	h := result.ProxyHost
	cert := PrepareCertificateParams{ProxyHostID: h.ID, Version: h.Version, Email: "operator@example.org", RequestID: "test"}
	if _, err = s.PrepareAutomaticCertificate(ctx, owner, cert); !errors.Is(err, ErrValidation) {
		t.Fatalf("disabled SSL: %v", err)
	}
	current, err := s.WorkspacePolicy(ctx, school, nil, 0, false)
	check(err)
	strict := policy
	strict.AllowedPorts = []string{"8080"}
	preview, err := s.WorkspacePolicy(ctx, school, &strict, current.Version, false)
	check(err)
	if len(preview.Conflicts) != 1 {
		t.Fatalf("expected one affected host: %+v", preview)
	}
	if _, err = s.WorkspacePolicy(ctx, school, &strict, current.Version, true); !errors.Is(err, ErrConflict) {
		t.Fatalf("unsafe policy change: %v", err)
	}
	if _, err = s.UpdateProxyHost(ctx, member, UpdateProxyHostParams{
		ID: h.ID, Version: h.Version, Enabled: true, PrimaryDomain: h.PrimaryDomain, SecurityHeaders: true,
		Upstreams: []model.Upstream{{URL: "http://192.168.1.5:22"}},
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("disallowed edit: %v", err)
	}
	params.ApplicationID = b
	if _, err = s.CreateProxyHost(ctx, admin, params); !errors.Is(err, ErrConflict) {
		t.Fatalf("domain collision: %v", err)
	}
	params.PrimaryDomain = "other.example.org"
	if _, err = s.CreateProxyHost(ctx, member, params); !errors.Is(err, ErrForbidden) {
		t.Fatalf("cross-workspace create: %v", err)
	}
	other, err := s.CreateProxyHost(ctx, admin, params)
	check(err)
	if _, err = s.GetProxyHost(ctx, member, other.ProxyHost.ID, b); !errors.Is(err, ErrForbidden) {
		t.Fatalf("cross-workspace detail: %v", err)
	}
	hosts, err := s.ListProxyHosts(ctx, member, "")
	check(err)
	if len(hosts) != 1 || !hosts[0].CanWrite {
		t.Fatalf("operator hosts: %+v", hosts)
	}
	if hosts[0].CreatedBy != "Member" || hosts[0].CreatedByID != member || hosts[0].LastModifiedBy != "Member" {
		t.Fatalf("host authors: %+v", hosts[0])
	}
	hidden, err := s.ListProxyHosts(ctx, member, b)
	check(err)
	overview, err := s.Overview(ctx, member, b)
	check(err)
	if len(hidden) != 0 || overview.ProxyHosts != 0 {
		t.Fatal("filter bypassed membership")
	}
	if _, err = s.ListProxyHosts(ctx, admin, "invalid"); !errors.Is(err, ErrValidation) {
		t.Fatalf("invalid filter: %v", err)
	}
	all, err := s.ListProxyHosts(ctx, admin, "")
	check(err)
	if len(all) != 2 {
		t.Fatalf("admin hosts: %+v", all)
	}
	if _, err = s.DeleteProxyHost(ctx, member, DeleteProxyHostParams{ID: h.ID, Version: h.Version}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("operator delete: %v", err)
	}
	if _, err = s.ListDeployments(ctx, member, 10); !errors.Is(err, ErrForbidden) {
		t.Fatalf("global history: %v", err)
	}
	if _, _, err = s.CreateDeployment(ctx, member, CreateDeploymentParams{}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("global retry: %v", err)
	}
	params.ApplicationID = a
	params.PrimaryDomain = "protected.example.org"
	params.Access = &model.AccessPolicy{AllowedCIDRs: []string{"192.168.1.0/24"}}
	if _, err = s.CreateProxyHost(ctx, member, params); !errors.Is(err, ErrForbidden) {
		t.Fatalf("operator security: %v", err)
	}
	protected, err := s.CreateProxyHost(ctx, owner, params)
	check(err)
	if _, err = s.UpdateProxyHost(ctx, member, UpdateProxyHostParams{ID: protected.ProxyHost.ID, Version: protected.ProxyHost.Version, SecurityHeaders: true}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("protected edit: %v", err)
	}
	const viewer = "00000000-0000-4000-8000-000000000104"
	adminChange := WorkspaceChange{ID: b, ActorID: admin, RequestID: "test"}
	check(s.SetWorkspaceMember(ctx, adminChange, email, viewer, 0))
	if _, err = s.GetProxyHost(ctx, member, h.ID, b); !errors.Is(err, ErrNotFound) {
		t.Fatalf("mismatched detail workspace: %v", err)
	}
	_, err = s.GetProxyHost(ctx, member, other.ProxyHost.ID, b)
	check(err)
	overview, err = s.Overview(ctx, member, a)
	check(err)
	if overview.ProxyHosts != 2 {
		t.Fatalf("scoped overview: %+v", overview)
	}
	edited, err := s.UpdateProxyHost(ctx, owner, UpdateProxyHostParams{
		ID: h.ID, Version: h.Version, PrimaryDomain: h.PrimaryDomain, Enabled: true,
		Name: "Edited by owner", SecurityHeaders: true, Upstreams: params.Upstreams,
	})
	check(err)
	cert.Version = edited.ProxyHost.Version
	_, err = pool.Exec(ctx, `
    INSERT INTO audit_logs(actor_user_id, application_id, action, resource_type, resource_id, request_id)
    VALUES ($1,$2,'certificate.activate','proxy_host',$3,'test'),
           ($1,$4,'proxy_host.update','proxy_host',$3,'test')`, admin, a, h.ID, b)
	check(err)
	scoped, err := s.ListProxyHosts(ctx, member, a)
	check(err)
	if len(scoped) != 2 {
		t.Fatalf("wrong scoped hosts: %+v", scoped)
	}
	for _, entry := range scoped {
		if entry.ApplicationID != a || (entry.ID == h.ID && (entry.CreatedByID != member || entry.CreatedBy != "Member" || entry.LastModifiedBy != "Owner")) {
			t.Fatalf("scoped authors: %+v", entry)
		}
	}
	mixed, err := s.ListProxyHosts(ctx, member, "")
	check(err)
	if len(mixed) != 3 {
		t.Fatalf("wrong host count: %d", len(mixed))
	}
	for _, entry := range mixed {
		if entry.CanWrite != (entry.ID == h.ID) {
			t.Fatalf("wrong workspace permission: %+v", entry)
		}
	}
	check(s.SetWorkspaceMember(ctx, adminChange, email, "", 3))
	check(s.SetWorkspaceMember(ctx, change, email, viewer, 4))
	hosts, err = s.ListProxyHosts(ctx, member, "")
	check(err)
	if len(hosts) != 2 || hosts[0].CanWrite || hosts[1].CanWrite {
		t.Fatalf("viewer hosts: %+v", hosts)
	}
	params.Access = nil
	if _, err = s.CreateProxyHost(ctx, member, params); !errors.Is(err, ErrForbidden) {
		t.Fatalf("viewer create: %v", err)
	}
	check(s.SetWorkspaceMember(ctx, change, email, "", 5))
	if _, err = s.GetProxyHost(ctx, member, h.ID, ""); !errors.Is(err, ErrForbidden) {
		t.Fatalf("revoked membership: %v", err)
	}

	// A pending disable does not remove the running generation.
	_, err = pool.Exec(ctx, "UPDATE gateway_state SET active_generation=$1", other.Deployment.Generation)
	check(err)
	update := UpdateProxyHostParams{ID: other.ProxyHost.ID, Version: other.ProxyHost.Version, PrimaryDomain: other.ProxyHost.PrimaryDomain, SecurityHeaders: true, Upstreams: params.Upstreams}
	disabled, err := s.UpdateProxyHost(ctx, admin, update)
	check(err)
	if _, err = s.WorkspacePolicy(ctx, adminChange, &strict, 2, true); !errors.Is(err, ErrConflict) {
		t.Fatalf("live host missed: %v", err)
	}
	_, err = pool.Exec(ctx, "UPDATE gateway_state SET active_generation=$1", disabled.Deployment.Generation)
	check(err)
	_, err = s.WorkspacePolicy(ctx, adminChange, &strict, 2, true)
	check(err)
	update.Enabled = true
	update.Version = disabled.ProxyHost.Version
	if _, err = s.UpdateProxyHost(ctx, admin, update); !errors.Is(err, ErrValidation) {
		t.Fatalf("forbidden re-enable: %v", err)
	}
	var count int
	check(pool.QueryRow(ctx, "SELECT count(*) FROM audit_logs WHERE action='workspace.policy'").Scan(&count))
	if count != 3 {
		t.Fatalf("policy audit count %d", count)
	}
	policy.AllowSSL = true
	_, err = s.WorkspacePolicy(ctx, school, &policy, current.Version, true)
	check(err)
	prep, err := s.PrepareAutomaticCertificate(ctx, owner, cert)
	check(err)
	// A management address added after queueing must still block activation.
	saved.Networks = []string{"192.168.1.0/24"}
	if _, err = s.GatewayNetworks(ctx, school, &saved); !errors.Is(err, ErrConflict) || !strings.Contains(err.Error(), h.PrimaryDomain) {
		t.Fatalf("global conflict: %v", err)
	}
	// Simulate an out-of-band change to exercise the final activation guard.
	_, err = pool.Exec(ctx, "UPDATE gateway_state SET protected_networks=ARRAY['192.168.1.5/32']")
	check(err)
	if _, err = s.ActivateAutomaticCertificate(ctx, owner, h.ID, prep.Version, nil, "test", ""); !errors.Is(err, ErrValidation) {
		t.Fatalf("protected certificate activation: %v", err)
	}
	prepared, err := s.PrepareDeployment(ctx, prep.Deployment.ID)
	check(err)
	if prepared.Process || prepared.Deployment.Status != "failed" {
		t.Fatalf("queued deployment bypassed protected address: %s", prepared.Deployment.Status)
	}

	saved.Networks = []string{}
	_, err = s.GatewayNetworks(ctx, school, &saved)
	check(err)
	// Switching modes preserves saved allowlists. Only a platform admin can change mode.
	state, err := s.WorkspacePolicy(ctx, school, nil, 0, false)
	check(err)
	open := *state.Policy
	open.Unrestricted = true
	if _, err = s.WorkspacePolicy(ctx, change, &open, state.Version, true); !errors.Is(err, ErrForbidden) {
		t.Fatalf("owner changed mode: %v", err)
	}
	state, err = s.WorkspacePolicy(ctx, school, &open, state.Version, true)
	check(err)
	apps, err = s.ListApplications(ctx, owner)
	check(err)
	if len(apps) != 1 || !apps[0].CanPublish || !apps[0].AllowSSL {
		t.Fatalf("unrestricted permissions: %+v", apps)
	}
	params.PrimaryDomain = "another.example.net"
	params.Upstreams = []model.Upstream{{URL: "http://10.10.10.10:9130"}}
	_, err = s.CreateProxyHost(ctx, owner, params)
	check(err)
	state, err = s.WorkspacePolicy(ctx, school, nil, 0, false)
	check(err)
	if !state.Policy.Unrestricted || len(state.Policy.AllowedNetworks) != 1 {
		t.Fatal("stored rules lost")
	}
	state.Policy.Unrestricted = false
	if _, err = s.WorkspacePolicy(ctx, school, state.Policy, state.Version, true); !errors.Is(err, ErrConflict) {
		t.Fatalf("unsafe restriction: %v", err)
	}

	// Simulate a workspace predating the policy migration.
	_, err = pool.Exec(ctx, "UPDATE applications SET policy=NULL WHERE id=$1", a)
	check(err)
	params.PrimaryDomain = "legacy.example.org"
	params.Upstreams = []model.Upstream{{URL: "http://legacy.internal:8000"}}
	if _, err = s.CreateProxyHost(ctx, owner, params); !errors.Is(err, ErrValidation) {
		t.Fatalf("legacy member: %v", err)
	}
	legacy, err := s.CreateProxyHost(ctx, admin, params)
	check(err)
	inventory, err := s.WorkspacePolicy(ctx, school, nil, 0, false)
	check(err)
	if inventory.Policy != nil || len(inventory.HostnameBackends) != 1 {
		t.Fatalf("legacy inventory: %+v", inventory)
	}
	prepared, err = s.PrepareDeployment(ctx, legacy.Deployment.ID)
	check(err)
	if !prepared.Process {
		t.Fatal("legacy deployment blocked")
	}
}
