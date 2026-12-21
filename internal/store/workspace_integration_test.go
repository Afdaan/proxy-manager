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
	for _, v := range []string{admin, owner, member} {
		_, err = pool.Exec(ctx, "INSERT INTO users(id,email,display_name,password_hash) VALUES($1,$2,'Test','unused')", v, v+"@example.org")
		check(err)
	}
	_, err = pool.Exec(ctx, "INSERT INTO user_platform_roles VALUES($1,$2)", admin, platformAdminRoleID)
	check(err)
	change := WorkspaceChange{ActorID: admin, RequestID: "test"}
	a, err := s.SaveWorkspace(ctx, change, "School", "school", owner+"@example.org")
	check(err)
	b, err := s.SaveWorkspace(ctx, change, "Private", "private", admin+"@example.org")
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
	result, err := s.CreateProxyHost(ctx, member, params)
	check(err)
	h := result.ProxyHost
	params.ApplicationID = b
	params.PrimaryDomain = "other.example.org"
	if _, err = s.CreateProxyHost(ctx, member, params); !errors.Is(err, ErrForbidden) {
		t.Fatalf("cross-workspace create: %v", err)
	}
	other, err := s.CreateProxyHost(ctx, admin, params)
	check(err)
	if _, err = s.GetProxyHost(ctx, member, other.ProxyHost.ID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("cross-workspace detail: %v", err)
	}
	hosts, err := s.ListProxyHosts(ctx, member)
	check(err)
	if len(hosts) != 1 || !hosts[0].CanWrite {
		t.Fatalf("operator hosts: %+v", hosts)
	}
	all, err := s.ListProxyHosts(ctx, admin)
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
	mixed, err := s.ListProxyHosts(ctx, member)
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
	hosts, err = s.ListProxyHosts(ctx, member)
	check(err)
	if len(hosts) != 2 || hosts[0].CanWrite || hosts[1].CanWrite {
		t.Fatalf("viewer hosts: %+v", hosts)
	}
	params.Access = nil
	if _, err = s.CreateProxyHost(ctx, member, params); !errors.Is(err, ErrForbidden) {
		t.Fatalf("viewer create: %v", err)
	}
	check(s.SetWorkspaceMember(ctx, change, email, "", 5))
	if _, err = s.GetProxyHost(ctx, member, h.ID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("revoked membership: %v", err)
	}
}
