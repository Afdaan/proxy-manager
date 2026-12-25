package httpapi

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"

	database "github.com/afdaan/proxy-manager/db"
	"github.com/afdaan/proxy-manager/internal/model"
	"github.com/afdaan/proxy-manager/internal/store"
	"github.com/jackc/pgx/v5/pgxpool"
)

type reconcileAgent struct {
	offline bool
	active  model.GatewayConfig
	applies int
}

func (a *reconcileAgent) RoundTrip(req *http.Request) (*http.Response, error) {
	defer req.Body.Close()
	if a.offline {
		return nil, errors.New("agent offline")
	}
	res := &http.Response{StatusCode: http.StatusOK, Body: http.NoBody}
	if req.URL.Path == "/v1/certificates/status" {
		res.Body = io.NopCloser(strings.NewReader(`{"exists":true,"issuer":"Test CA"}`))
		return res, nil
	}
	if req.URL.Path == "/v1/certificates/issue" {
		res.StatusCode = http.StatusUnprocessableEntity
		res.Body = io.NopCloser(strings.NewReader(`{"error":"ACME challenge failed"}`))
		return res, nil
	}
	var cfg model.GatewayConfig
	if err := json.NewDecoder(req.Body).Decode(&cfg); err != nil {
		return nil, err
	}
	switch req.URL.Path {
	case "/v1/deployments/validate":
		for _, site := range cfg.Sites {
			if site.Domains[0] == "reject.example.org" {
				res.StatusCode = http.StatusUnprocessableEntity
			}
		}
	case "/v1/deployments/apply":
		a.active = cfg
		a.applies++
	default:
		return nil, fmt.Errorf("unexpected agent path %s", req.URL.Path)
	}
	return res, nil
}

func TestWorkspaceReconciliation(t *testing.T) {
	dsn := os.Getenv("PM_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set PM_TEST_DATABASE_URL for PostgreSQL integration checks")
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
	schema := "pm_reconcile_" + strings.ToLower(rand.Text())
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	check(err)
	defer pool.Close()
	exec := func(sql string, args ...any) {
		t.Helper()
		_, err := pool.Exec(ctx, sql, args...)
		check(err)
	}
	exec("CREATE SCHEMA " + schema)
	defer exec("DROP SCHEMA " + schema + " CASCADE")
	check(database.Migrate(ctx, pool))
	const admin = "00000000-0000-4000-8000-000000000011"
	const a = "00000000-0000-4000-8000-000000000021"
	const b = "00000000-0000-4000-8000-000000000022"
	exec("INSERT INTO users(id,email,display_name,password_hash) VALUES($1,'admin@example.org','Admin','unused')", admin)
	exec("INSERT INTO user_platform_roles VALUES($1,'00000000-0000-4000-8000-000000000001')", admin)
	exec("INSERT INTO applications(id,name,slug,created_by,policy) VALUES($1,'A','a',$3,NULL),($2,'B','b',$3,NULL)", a, b, admin)
	const member = "00000000-0000-4000-8000-000000000012"
	exec("INSERT INTO users(id,email,display_name,password_hash) VALUES($1,'member@example.org','Member','unused')", member)
	exec("INSERT INTO application_memberships(application_id,user_id,role_id) VALUES($1,$2,'00000000-0000-4000-8000-000000000104')", a, member)
	s := &store.Store{Pool: pool}
	agent := &reconcileAgent{}
	r := NewReconciler(s, "", "token")
	r.client.Transport, r.certClient.Transport = agent, agent
	reconcile := func(d store.Deployment, status string) {
		t.Helper()
		result, err := r.Reconcile(ctx, d.ID)
		check(err)
		if result.Status != status {
			t.Fatalf("want %s, got %+v", status, result)
		}
	}
	assertActive := func(generation uint64, applies int, domains ...string) {
		t.Helper()
		var active uint64
		check(pool.QueryRow(ctx, "SELECT active_generation FROM gateway_state").Scan(&active))
		if active != generation || agent.active.Generation != generation || agent.applies != applies || len(agent.active.Sites) != len(domains) {
			t.Fatalf("gateway state %d, agent applied %d times: %+v", active, agent.applies, agent.active)
		}
		seen := map[string]bool{}
		for _, site := range agent.active.Sites {
			seen[site.Domains[0]] = true
		}
		for _, domain := range domains {
			if !seen[domain] {
				t.Fatalf("missing %s in %v", domain, seen)
			}
		}
	}
	upstream := []model.Upstream{{URL: "http://192.168.1.5:8000", Weight: 1}}
	create := func(workspace, domain string) (store.CreateProxyHostResult, error) {
		return s.CreateProxyHost(ctx, admin, store.CreateProxyHostParams{
			ApplicationID: workspace, PrimaryDomain: domain, Upstreams: append([]model.Upstream(nil), upstream...), SecurityHeaders: true,
		})
	}
	var first, second store.CreateProxyHostResult
	var errA, errB error
	var wg sync.WaitGroup
	wg.Go(func() { first, errA = create(a, "a.example.org") })
	wg.Go(func() { second, errB = create(b, "b.example.org") })
	wg.Wait()
	check(errA)
	check(errB)
	if _, err := create(b, "a.example.org"); !errors.Is(err, store.ErrConflict) {
		t.Fatalf("domain collision: %v", err)
	}
	old, latest := first.Deployment, second.Deployment
	if latest.Generation < old.Generation {
		old, latest = latest, old
	}
	reconcile(old, "superseded")
	agent.offline = true
	reconcile(latest, "retrying")
	agent.offline = false
	next, err := s.NextDeploymentID(ctx)
	check(err)
	if next != "" || agent.applies != 0 {
		t.Fatal("retry ran before the backoff expired")
	}
	exec("UPDATE deployment_runs SET next_attempt_at=now() WHERE id=$1", latest.ID)
	r.processPending(ctx)
	assertActive(latest.Generation, 1, "a.example.org", "b.example.org")

	// Exercise certificate failure recording through the real handler.
	auth := authContext{Session: store.Session{User: store.User{ID: admin}}}
	body := fmt.Sprintf(`{"email":"admin@example.org","version":%d}`, second.ProxyHost.Version)
	req := httptest.NewRequestWithContext(context.WithValue(ctx, authContextKey{}, auth), http.MethodPost, "/", strings.NewReader(body))
	req.SetPathValue("proxyHostID", second.ProxyHost.ID)
	rec := httptest.NewRecorder()
	Server{Store: s, Reconciler: r}.issueAutomaticCertificate(rec, req)
	detail, err := s.GetProxyHost(ctx, admin, second.ProxyHost.ID, b)
	check(err)
	if rec.Code != http.StatusUnprocessableEntity || detail.TLS.Ready || detail.TLS.Status != "failed" {
		t.Fatalf("SSL failure: %s %+v", rec.Body, detail.TLS)
	}

	extra, err := create(b, "delete.example.org")
	check(err)
	reconcile(extra.Deployment, "succeeded")
	edit := store.UpdateProxyHostParams{ID: first.ProxyHost.ID, Version: first.ProxyHost.Version, Enabled: true, SecurityHeaders: true, PrimaryDomain: "reject.example.org", Upstreams: upstream}
	// Two editors submit the same version. Only the winning write may enqueue.
	var edits [2]store.CreateProxyHostResult
	var editErrors [2]error
	for i := range edits {
		wg.Go(func() {
			input := edit
			input.Upstreams = append([]model.Upstream(nil), upstream...)
			edits[i], editErrors[i] = s.UpdateProxyHost(ctx, admin, input)
		})
	}
	wg.Wait()
	winner := 0
	if editErrors[0] != nil {
		winner = 1
	}
	check(editErrors[winner])
	if !errors.Is(editErrors[1-winner], store.ErrStaleVersion) {
		t.Fatalf("concurrent edits: %v", editErrors)
	}
	rejected := edits[winner]
	reconcile(rejected.Deployment, "failed")
	assertActive(extra.Deployment.Generation, 3, "a.example.org", "b.example.org", "delete.example.org")
	deleted, err := s.DeleteProxyHost(ctx, admin, store.DeleteProxyHostParams{ID: extra.ProxyHost.ID, Version: extra.ProxyHost.Version})
	check(err)
	reconcile(deleted.Deployment, "failed")
	assertActive(extra.Deployment.Generation, 3, "a.example.org", "b.example.org", "delete.example.org")

	history, err := s.ListDeployments(ctx, admin, 20)
	check(err)
	if len(history) < 2 || history[0].Domain != "delete.example.org" || history[0].Workspace != "B" || history[0].Trigger != "proxy_host.delete" || history[0].Actor != "Admin" || history[0].ActiveGeneration != extra.Deployment.Generation || history[1].Workspace != "A" {
		t.Fatalf("unexpected trigger history: %+v", history)
	}
	hosts, err := s.ListProxyHosts(ctx, member, a)
	check(err)
	if len(hosts) != 1 || hosts[0].ConfigurationStatus != "failed" || hosts[0].ConfigurationError != "" {
		t.Fatalf("unsafe failure status: %+v", hosts)
	}
	checkRemovals := func(user, workspace string, want int) {
		t.Helper()
		domains, err := s.PendingRemovals(ctx, user, workspace)
		check(err)
		if len(domains) != want || want == 1 && domains[0] != "delete.example.org" {
			t.Fatalf("pending removals: %v", domains)
		}
	}
	checkRemovals(member, "", 0)
	checkRemovals(admin, a, 0)
	checkRemovals(admin, b, 1)
	checkRemovals(admin, "", 1)
	edit.Version, edit.PrimaryDomain = rejected.ProxyHost.Version, "fixed.example.org"
	fixed, err := s.UpdateProxyHost(ctx, admin, edit)
	check(err)
	reconcile(fixed.Deployment, "succeeded")
	assertActive(fixed.Deployment.Generation, 4, "fixed.example.org", "b.example.org")

	checkRemovals(admin, "", 0)
	hosts, err = s.ListProxyHosts(ctx, member, a)
	check(err)
	if len(hosts) != 1 || hosts[0].ConfigurationStatus != "active" {
		t.Fatalf("recovery status: %+v", hosts)
	}
	// An interrupted worker must not replay stale configuration.
	exec("UPDATE deployment_runs SET status='applying' WHERE id=$1", old.ID)
	reconcile(old, "superseded")
	assertActive(fixed.Deployment.Generation, 4, "fixed.example.org", "b.example.org")
	retry, _, err := s.CreateDeployment(ctx, admin, store.CreateDeploymentParams{RequestID: "retry"})
	check(err)
	reconcile(retry, "succeeded")
	assertActive(retry.Generation, 5, "fixed.example.org", "b.example.org")

	revisions, err := s.HostHistory(ctx, member, first.ProxyHost.ID, a, 0)
	check(err)
	if len(revisions) != 2 || revisions[0].Site.Domains[0] != "fixed.example.org" || revisions[1].Site.Domains[0] != "a.example.org" {
		t.Fatalf("unexpected revisions: %+v", revisions)
	}
	if _, err := s.HostHistory(ctx, member, second.ProxyHost.ID, "", 0); !errors.Is(err, store.ErrForbidden) {
		t.Fatalf("revisions leaked: %v", err)
	}
	site := revisions[0].Site
	check(s.AuthorizeProbe(ctx, admin, a, site))
	if err := s.AuthorizeProbe(ctx, member, b, site); !errors.Is(err, store.ErrForbidden) {
		t.Fatalf("probe leaked: %v", err)
	}
	site.Upstreams[0].URL = "http://169.254.169.254"
	if err := s.AuthorizeProbe(ctx, admin, a, site); !errors.Is(err, store.ErrValidation) {
		t.Fatalf("metadata probe: %v", err)
	}
	restore := store.UpdateProxyHostParams{ID: first.ProxyHost.ID, Version: fixed.ProxyHost.Version}
	restored, err := s.RollbackHost(ctx, admin, revisions[1].Generation, restore)
	check(err)
	reconcile(restored.Deployment, "succeeded")
	assertActive(restored.Deployment.Generation, 6, "a.example.org", "b.example.org")
	if _, err := s.RollbackHost(ctx, admin, revisions[1].Generation, restore); !errors.Is(err, store.ErrStaleVersion) {
		t.Fatalf("stale rollback: %v", err)
	}

	targets, err := s.MonitorTargets(ctx)
	check(err)
	var target store.MonitorTarget
	for _, candidate := range targets {
		if candidate.ID == first.ProxyHost.ID {
			target = candidate
		}
	}
	if len(target.URLs) != 1 {
		t.Fatalf("monitor targets: %+v", targets)
	}
	for i, want := range []string{"online", "degraded", "degraded", "offline", "online"} {
		n := 0
		if want == "online" {
			n = 1
		}
		check(s.RecordHealth(ctx, target, n, 12))
		ops, err := s.Operations(ctx, member, "")
		check(err)
		if len(ops) != 1 || ops[0].ID != target.ID || ops[0].Health.Status != want {
			t.Fatalf("round %d: %+v", i, ops)
		}
		h := ops[0].Health
		if i == 4 && (len(h.Events) != 3 || *h.Day != 40 || *h.Week != 40) {
			t.Fatalf("unexpected history: %+v", h)
		}
	}
	exec("UPDATE health_samples SET checked_at=checked_at-interval '3 minutes'")
	ops, err := s.Operations(ctx, member, a)
	check(err)
	if ops[0].Health.Status != "unknown" {
		t.Fatalf("stale health: %+v", ops)
	}

	// No network traffic. Protected targets still get local certificate metadata.
	exec("UPDATE gateway_state SET protected_networks=ARRAY['192.168.1.5/32']")
	targets, err = s.MonitorTargets(ctx)
	check(err)
	if len(targets) != 1 || !targets[0].Automatic || len(targets[0].URLs) != 0 {
		t.Fatalf("unexpected protected targets: %+v", targets)
	}
	check(r.monitorRound(ctx))
	req = httptest.NewRequestWithContext(context.WithValue(ctx, authContextKey{}, auth), http.MethodGet, "/api/v1/operations?workspaceId="+b, nil)
	rec = httptest.NewRecorder()
	Server{Store: s, Reconciler: r}.operations(rec, req)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "Test CA") || strings.Contains(rec.Body.String(), "a.example.org") {
		t.Fatalf("certificate overview: %s", rec.Body)
	}
}
