package agent

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/afdaan/proxy-manager/internal/model"
	"github.com/afdaan/proxy-manager/internal/nginx"
)

type recordedCommand struct {
	name      string
	arguments []string
}

type recordingRunner struct {
	commands  []recordedCommand
	failTest  bool
	reloadErr error
	onRun     func(context.Context, []string) error
}

func (runner *recordingRunner) Run(ctx context.Context, name string, arguments ...string) error {
	runner.commands = append(runner.commands, recordedCommand{name: name, arguments: slices.Clone(arguments)})
	if runner.onRun != nil {
		return runner.onRun(ctx, arguments)
	}
	if runner.failTest && slices.Equal(arguments, []string{"-t"}) {
		return errors.New("invalid nginx config")
	}
	if runner.reloadErr != nil && slices.Equal(arguments, []string{"-s", "reload"}) {
		return runner.reloadErr
	}
	return nil
}

func TestApplyWritesBundleAtomicallyAndIsIdempotent(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	runner := &recordingRunner{}
	applier := newTestApplier(root, runner)
	first := testConfig(1, "2026-11-21_03-30-42Z--rev-1--first1")

	if err := applier.Apply(context.Background(), first); err != nil {
		t.Fatalf("apply first revision: %v", err)
	}
	activeTarget, err := os.Readlink(applier.ActiveConfigPath)
	if err != nil {
		t.Fatalf("read active config: %v", err)
	}
	if !strings.Contains(activeTarget, first.Revision) {
		t.Fatalf("unexpected active target %q", activeTarget)
	}
	for _, path := range []string{"nginx.conf", "manifest.json", "globals/00-runtime.conf"} {
		if _, err := os.Stat(filepath.Join(filepath.Dir(activeTarget), path)); err != nil {
			t.Errorf("revision missing %s: %v", path, err)
		}
	}
	hostFiles, err := filepath.Glob(filepath.Join(filepath.Dir(activeTarget), "hosts", "console.example.com--*.conf"))
	if err != nil || len(hostFiles) != 1 {
		t.Fatalf("expected one readable host file, got %v: %v", hostFiles, err)
	}
	if len(runner.commands) != 2 {
		t.Fatalf("expected test and reload commands, got %d", len(runner.commands))
	}

	if err := applier.Apply(context.Background(), first); err != nil {
		t.Fatalf("repeat same revision: %v", err)
	}
	if len(runner.commands) != 2 {
		t.Fatalf("idempotent apply ran commands again: %d", len(runner.commands))
	}

	conflict := testConfig(1, "2026-11-21_03-31-42Z--rev-1--other1")
	if err := applier.Apply(context.Background(), conflict); err == nil {
		t.Fatal("expected same generation with another revision to fail")
	}
}

func TestApplyReplacesEmptyBootstrapConfig(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	applier := newTestApplier(root, &recordingRunner{})
	if err := os.MkdirAll(filepath.Dir(applier.ActiveConfigPath), 0o755); err != nil {
		t.Fatalf("create active config directory: %v", err)
	}
	if err := os.WriteFile(applier.ActiveConfigPath, nil, 0o640); err != nil {
		t.Fatalf("create bootstrap config: %v", err)
	}

	config := testConfig(1, "2026-11-21_03-30-42Z--rev-1--first1")
	if err := applier.Apply(context.Background(), config); err != nil {
		t.Fatalf("apply first revision: %v", err)
	}
	activeTarget, err := os.Readlink(applier.ActiveConfigPath)
	if err != nil {
		t.Fatalf("read active config symlink: %v", err)
	}
	if !strings.Contains(activeTarget, config.Revision) {
		t.Fatalf("unexpected active target %q", activeTarget)
	}
}

func TestFailedValidationRestoresPreviousRevision(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	runner := &recordingRunner{}
	applier := newTestApplier(root, runner)
	if err := applier.Apply(context.Background(), testConfig(1, "2026-11-21_03-30-42Z--rev-1--stable")); err != nil {
		t.Fatalf("apply stable revision: %v", err)
	}
	stableTarget, _ := os.Readlink(applier.ActiveConfigPath)

	runner.failTest = true
	if err := applier.Apply(context.Background(), testConfig(2, "2026-11-21_03-31-42Z--rev-2--broken")); err == nil {
		t.Fatal("expected validation failure")
	}
	activeTarget, _ := os.Readlink(applier.ActiveConfigPath)
	if activeTarget != stableTarget {
		t.Fatalf("expected %q after failed apply, got %q", stableTarget, activeTarget)
	}
	if _, err := os.Stat(filepath.Join(applier.StateDir, pendingRollbackFile)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected pending rollback marker to be cleared, got err=%v", err)
	}
}

func TestRecoverRestoresPreviousSymlinkAndClearsMarker(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	runner := &recordingRunner{}
	applier := newTestApplier(root, runner)
	first := testConfig(1, "2026-11-21_03-30-42Z--rev-1--stable")
	if err := applier.Apply(context.Background(), first); err != nil {
		t.Fatalf("apply stable revision: %v", err)
	}
	stableTarget, err := os.Readlink(applier.ActiveConfigPath)
	if err != nil {
		t.Fatalf("read stable symlink: %v", err)
	}
	runner.commands = nil

	// Simulate a crash after switching the symlink but before validation finished.
	if err := applier.writePendingRollback(stableTarget); err != nil {
		t.Fatalf("write pending rollback marker: %v", err)
	}
	crashedTarget := filepath.Join(applier.StateDir, "revisions", "2026-11-21_03-31-42Z--rev-2--crashed", "nginx.conf")
	if err := replaceSymlink(applier.ActiveConfigPath, crashedTarget); err != nil {
		t.Fatalf("simulate candidate symlink: %v", err)
	}

	if err := applier.Recover(context.Background()); err != nil {
		t.Fatalf("recover: %v", err)
	}
	activeTarget, err := os.Readlink(applier.ActiveConfigPath)
	if err != nil {
		t.Fatalf("read recovered symlink: %v", err)
	}
	if activeTarget != stableTarget {
		t.Fatalf("expected recovered target %q, got %q", stableTarget, activeTarget)
	}
	if len(runner.commands) != 2 ||
		!slices.Equal(runner.commands[0].arguments, []string{"-t"}) ||
		!slices.Equal(runner.commands[1].arguments, []string{"-s", "reload"}) {
		t.Fatalf("expected nginx -t and -s reload during recovery, got %+v", runner.commands)
	}
	if _, err := os.Stat(filepath.Join(applier.StateDir, pendingRollbackFile)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected pending rollback marker to be cleared, got err=%v", err)
	}
}

func TestRecoverRestoresEmptyConfigWhenFirstApplyInterrupted(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	runner := &recordingRunner{}
	applier := newTestApplier(root, runner)
	if err := os.MkdirAll(applier.StateDir, 0o750); err != nil {
		t.Fatalf("create state dir: %v", err)
	}
	if err := applier.writePendingRollback(""); err != nil {
		t.Fatalf("write pending rollback marker: %v", err)
	}
	crashedTarget := filepath.Join(applier.StateDir, "revisions", "2026-11-21_03-30-42Z--rev-1--crashed", "nginx.conf")
	if err := replaceSymlink(applier.ActiveConfigPath, crashedTarget); err != nil {
		t.Fatalf("simulate candidate symlink: %v", err)
	}

	if err := applier.Recover(context.Background()); err != nil {
		t.Fatalf("recover: %v", err)
	}
	info, err := os.Lstat(applier.ActiveConfigPath)
	if err != nil {
		t.Fatalf("stat recovered active config: %v", err)
	}
	if !info.Mode().IsRegular() {
		t.Fatalf("expected regular empty config file after recovery, got %v", info.Mode())
	}
	if len(runner.commands) != 2 ||
		!slices.Equal(runner.commands[0].arguments, []string{"-t"}) ||
		!slices.Equal(runner.commands[1].arguments, []string{"-s", "reload"}) {
		t.Fatalf("expected nginx -t and -s reload during recovery, got %+v", runner.commands)
	}
	if _, err := os.Stat(filepath.Join(applier.StateDir, pendingRollbackFile)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected pending rollback marker to be cleared, got err=%v", err)
	}
}

func TestRecoverAllowsStoppedNginxDuringBoot(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	runner := &recordingRunner{
		reloadErr: errors.New(`exit status 1: nginx: [error] open() "/run/nginx.pid" failed (2: No such file or directory)`),
	}
	applier := newTestApplier(root, runner)
	if err := os.MkdirAll(applier.StateDir, 0o750); err != nil {
		t.Fatalf("create state dir: %v", err)
	}
	if err := applier.writePendingRollback(""); err != nil {
		t.Fatalf("write pending rollback marker: %v", err)
	}
	if err := replaceSymlink(applier.ActiveConfigPath, filepath.Join(applier.StateDir, "revisions", "rev-1", "nginx.conf")); err != nil {
		t.Fatalf("simulate candidate symlink: %v", err)
	}

	if err := applier.Recover(context.Background()); err != nil {
		t.Fatalf("expected recovery to succeed when nginx is not running yet, got: %v", err)
	}
	if _, err := os.Stat(filepath.Join(applier.StateDir, pendingRollbackFile)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected pending rollback marker to be cleared, got err=%v", err)
	}
}

func TestRecoverKeepsMarkerWhenReloadFails(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	runner := &recordingRunner{reloadErr: errors.New("exit status 1: signal process failed")}
	applier := newTestApplier(root, runner)
	if err := os.MkdirAll(applier.StateDir, 0o750); err != nil {
		t.Fatalf("create state dir: %v", err)
	}
	if err := applier.writePendingRollback(""); err != nil {
		t.Fatalf("write pending rollback marker: %v", err)
	}
	if err := replaceSymlink(applier.ActiveConfigPath, filepath.Join(applier.StateDir, "revisions", "rev-1", "nginx.conf")); err != nil {
		t.Fatalf("simulate candidate symlink: %v", err)
	}

	if err := applier.Recover(context.Background()); err == nil {
		t.Fatal("expected recovery to fail when reload fails for a running nginx")
	}
	if _, err := os.Stat(filepath.Join(applier.StateDir, pendingRollbackFile)); err != nil {
		t.Fatalf("expected pending rollback marker to remain on reload failure, got err=%v", err)
	}
}

func TestRecoverKeepsMarkerOnGenericMissingFileError(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	runner := &recordingRunner{
		reloadErr: errors.New(`exit status 1: nginx: [emerg] open() "/etc/nginx/missing.conf" failed (2: No such file or directory)`),
	}
	applier := newTestApplier(root, runner)
	if err := os.MkdirAll(applier.StateDir, 0o750); err != nil {
		t.Fatalf("create state dir: %v", err)
	}
	if err := applier.writePendingRollback(""); err != nil {
		t.Fatalf("write pending rollback marker: %v", err)
	}
	if err := replaceSymlink(applier.ActiveConfigPath, filepath.Join(applier.StateDir, "revisions", "rev-1", "nginx.conf")); err != nil {
		t.Fatalf("simulate candidate symlink: %v", err)
	}

	if err := applier.Recover(context.Background()); err == nil {
		t.Fatal("expected recovery to fail on generic missing file error")
	}
	if _, err := os.Stat(filepath.Join(applier.StateDir, pendingRollbackFile)); err != nil {
		t.Fatalf("expected pending rollback marker to remain on ambiguous error, got err=%v", err)
	}
}

func TestCompensatingReloadUsesUncancelledContext(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	runner := &recordingRunner{}
	applier := newTestApplier(root, runner)
	if err := applier.Apply(context.Background(), testConfig(1, "2026-11-21_03-30-42Z--rev-1--stable")); err != nil {
		t.Fatalf("apply stable revision: %v", err)
	}

	requestCtx, cancel := context.WithCancel(context.Background())
	reloadCalls := 0
	runner.onRun = func(ctx context.Context, arguments []string) error {
		if !slices.Equal(arguments, []string{"-s", "reload"}) {
			return nil
		}
		reloadCalls++
		if reloadCalls == 1 {
			cancel()
			return ctx.Err()
		}
		if err := ctx.Err(); err != nil {
			return fmt.Errorf("compensating reload received cancelled context: %w", err)
		}
		return nil
	}

	if err := applier.Apply(requestCtx, testConfig(2, "2026-11-21_03-31-42Z--rev-2--cancelled")); err == nil {
		t.Fatal("expected cancelled reload to return error")
	}
	if reloadCalls != 2 {
		t.Fatalf("expected compensating reload to run, got %d reload calls", reloadCalls)
	}
	if _, err := os.Stat(filepath.Join(applier.StateDir, pendingRollbackFile)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected pending rollback marker to be cleared after compensating reload, got err=%v", err)
	}
}

func TestApplyKeepsMarkerWithoutRestoreClaimWhenBothReloadsFail(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	runner := &recordingRunner{}
	applier := newTestApplier(root, runner)
	if err := applier.Apply(context.Background(), testConfig(1, "2026-11-21_03-30-42Z--rev-1--stable")); err != nil {
		t.Fatalf("apply stable revision: %v", err)
	}
	runner.reloadErr = errors.New("exit status 1: signal process failed")

	err := applier.Apply(context.Background(), testConfig(2, "2026-11-21_03-31-42Z--rev-2--failed"))
	if err == nil || !strings.Contains(err.Error(), "recovery pending") || strings.Contains(strings.ToLower(err.Error()), "restored") {
		t.Fatalf("expected recovery pending error without restore claim, got %v", err)
	}
	if _, statErr := os.Stat(filepath.Join(applier.StateDir, pendingRollbackFile)); statErr != nil {
		t.Fatalf("expected pending rollback marker to remain, got err=%v", statErr)
	}
}

func TestApplyAndRollbackRejectUnresolvedPendingRollback(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	runner := &recordingRunner{}
	applier := newTestApplier(root, runner)
	first := testConfig(1, "2026-11-21_03-30-42Z--rev-1--first1")
	second := testConfig(2, "2026-11-21_03-31-42Z--rev-2--second")
	if err := applier.Apply(context.Background(), first); err != nil {
		t.Fatalf("apply first revision: %v", err)
	}
	if err := applier.Apply(context.Background(), second); err != nil {
		t.Fatalf("apply second revision: %v", err)
	}
	if _, err := os.Stat(filepath.Join(applier.StateDir, "previous")); err != nil {
		t.Fatalf("expected valid rollback target to exist: %v", err)
	}
	if err := applier.writePendingRollback(""); err != nil {
		t.Fatalf("write pending rollback marker: %v", err)
	}
	runner.commands = nil

	// Re-applying the exact same generation must NOT take the equality shortcut.
	if err := applier.Apply(context.Background(), second); err == nil || !strings.Contains(err.Error(), "pending rollback") {
		t.Fatalf("expected Apply pending rollback error, got %v", err)
	}
	if err := applier.Rollback(context.Background()); err == nil || !strings.Contains(err.Error(), "pending rollback") {
		t.Fatalf("expected Rollback pending rollback error, got %v", err)
	}
	if len(runner.commands) != 0 {
		t.Fatalf("expected no nginx commands while recovery is unresolved, got %+v", runner.commands)
	}
}

func TestRollbackSwapsCurrentAndPrevious(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	runner := &recordingRunner{}
	applier := newTestApplier(root, runner)
	first := testConfig(1, "2026-11-21_03-30-42Z--rev-1--first1")
	second := testConfig(2, "2026-11-21_03-31-42Z--rev-2--second")
	if err := applier.Apply(context.Background(), first); err != nil {
		t.Fatalf("apply first revision: %v", err)
	}
	if err := applier.Apply(context.Background(), second); err != nil {
		t.Fatalf("apply second revision: %v", err)
	}
	if err := applier.Rollback(context.Background()); err != nil {
		t.Fatalf("rollback: %v", err)
	}
	activeTarget, _ := os.Readlink(applier.ActiveConfigPath)
	if !strings.Contains(activeTarget, first.Revision) {
		t.Fatalf("rollback selected unexpected target %q", activeTarget)
	}
	previousBytes, err := os.ReadFile(filepath.Join(applier.StateDir, "previous"))
	if err != nil {
		t.Fatalf("read previous pointer: %v", err)
	}
	if !strings.Contains(string(previousBytes), second.Revision) {
		t.Fatalf("expected previous pointer to reference %q, got %q", second.Revision, string(previousBytes))
	}
	if _, err := os.Stat(filepath.Join(applier.StateDir, pendingRollbackFile)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected pending rollback marker to be cleared, got err=%v", err)
	}
}

func TestRollbackCompensatesOnCancelledReloadAndPreservesPrevious(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	runner := &recordingRunner{}
	applier := newTestApplier(root, runner)
	first := testConfig(1, "2026-11-21_03-30-42Z--rev-1--first1")
	second := testConfig(2, "2026-11-21_03-31-42Z--rev-2--second")
	if err := applier.Apply(context.Background(), first); err != nil {
		t.Fatalf("apply first revision: %v", err)
	}
	if err := applier.Apply(context.Background(), second); err != nil {
		t.Fatalf("apply second revision: %v", err)
	}
	secondTarget, err := os.Readlink(applier.ActiveConfigPath)
	if err != nil {
		t.Fatalf("read second target: %v", err)
	}
	previousBefore, err := os.ReadFile(filepath.Join(applier.StateDir, "previous"))
	if err != nil {
		t.Fatalf("read previous pointer: %v", err)
	}

	requestCtx, cancel := context.WithCancel(context.Background())
	reloadCalls := 0
	runner.onRun = func(ctx context.Context, arguments []string) error {
		if !slices.Equal(arguments, []string{"-s", "reload"}) {
			return nil
		}
		reloadCalls++
		if reloadCalls == 1 {
			cancel()
			return ctx.Err()
		}
		if err := ctx.Err(); err != nil {
			return fmt.Errorf("compensating reload received cancelled context: %w", err)
		}
		return nil
	}

	if err := applier.Rollback(requestCtx); err == nil || !strings.Contains(err.Error(), "rollback reload failed") {
		t.Fatalf("expected rollback reload failure, got %v", err)
	}
	if reloadCalls != 2 {
		t.Fatalf("expected compensating reload, got %d reload calls", reloadCalls)
	}
	activeTarget, _ := os.Readlink(applier.ActiveConfigPath)
	if activeTarget != secondTarget {
		t.Fatalf("expected active target restored to %q, got %q", secondTarget, activeTarget)
	}
	previousAfter, _ := os.ReadFile(filepath.Join(applier.StateDir, "previous"))
	if string(previousAfter) != string(previousBefore) {
		t.Fatalf("expected previous pointer unchanged (%q), got %q", string(previousBefore), string(previousAfter))
	}
	if _, err := os.Stat(filepath.Join(applier.StateDir, pendingRollbackFile)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected pending rollback marker cleared after compensation, got err=%v", err)
	}
}

func TestRollbackKeepsMarkerWhenCompensatingReloadFails(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	runner := &recordingRunner{}
	applier := newTestApplier(root, runner)
	first := testConfig(1, "2026-11-21_03-30-42Z--rev-1--first1")
	second := testConfig(2, "2026-11-21_03-31-42Z--rev-2--second")
	if err := applier.Apply(context.Background(), first); err != nil {
		t.Fatalf("apply first revision: %v", err)
	}
	if err := applier.Apply(context.Background(), second); err != nil {
		t.Fatalf("apply second revision: %v", err)
	}
	secondTarget, _ := os.Readlink(applier.ActiveConfigPath)
	previousBefore, _ := os.ReadFile(filepath.Join(applier.StateDir, "previous"))

	runner.reloadErr = errors.New("exit status 1: signal process failed")
	if err := applier.Rollback(context.Background()); err == nil || !strings.Contains(err.Error(), "recovery pending") {
		t.Fatalf("expected recovery pending error, got %v", err)
	}
	activeTarget, _ := os.Readlink(applier.ActiveConfigPath)
	if activeTarget != secondTarget {
		t.Fatalf("expected active target restored to %q, got %q", secondTarget, activeTarget)
	}
	previousAfter, _ := os.ReadFile(filepath.Join(applier.StateDir, "previous"))
	if string(previousAfter) != string(previousBefore) {
		t.Fatalf("expected previous pointer unchanged (%q), got %q", string(previousBefore), string(previousAfter))
	}
	if _, err := os.Stat(filepath.Join(applier.StateDir, pendingRollbackFile)); err != nil {
		t.Fatalf("expected pending rollback marker to remain, got err=%v", err)
	}
	if err := applier.Rollback(context.Background()); err == nil || !strings.Contains(err.Error(), "pending rollback") {
		t.Fatalf("expected subsequent rollback blocked by pending marker, got %v", err)
	}
}

func TestRetentionKeepsTenLatestPlusPrevious(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	applier := newTestApplier(root, &recordingRunner{})
	for generation := uint64(1); generation <= 12; generation++ {
		revision := fmt.Sprintf("2026-11-21_03-%02d-42Z--rev-%d--abcdef", generation, generation)
		if err := applier.Apply(context.Background(), testConfig(generation, revision)); err != nil {
			t.Fatalf("apply generation %d: %v", generation, err)
		}
	}
	entries, err := os.ReadDir(filepath.Join(applier.StateDir, "revisions"))
	if err != nil {
		t.Fatalf("read revisions: %v", err)
	}
	if len(entries) != revisionRetention {
		t.Fatalf("expected %d retained revisions, got %d", revisionRetention, len(entries))
	}
}

func TestRejectsUnsafeBundlePath(t *testing.T) {
	t.Parallel()

	err := writeRevisionBundle(filepath.Join(t.TempDir(), "revision"), testConfig(1, "safe"), nginx.Bundle{Files: []nginx.File{
		{Path: "nginx.conf"},
		{Path: "manifest.json", Contents: []byte(`{"generation":1,"revision":"safe"}`)},
		{Path: "../escape.conf"},
	}})
	if err == nil {
		t.Fatal("expected unsafe bundle path to fail")
	}
}

func TestFailedFirstValidationKeepsEmptyConfig(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	runner := &recordingRunner{failTest: true}
	applier := newTestApplier(root, runner)
	if err := os.MkdirAll(filepath.Dir(applier.ActiveConfigPath), 0o755); err != nil {
		t.Fatalf("create active config directory: %v", err)
	}
	if err := os.WriteFile(applier.ActiveConfigPath, []byte("# Bootstrap\n"), 0o640); err != nil {
		t.Fatalf("create bootstrap config: %v", err)
	}

	config := testConfig(1, "2026-11-21_03-30-42Z--rev-1--failed")
	if err := applier.Apply(context.Background(), config); err == nil {
		t.Fatal("expected validation failure")
	}

	info, err := os.Stat(applier.ActiveConfigPath)
	if err != nil {
		t.Fatalf("active config was removed after failed validation: %v", err)
	}
	if !info.Mode().IsRegular() {
		t.Fatalf("expected regular file, got %v", info.Mode())
	}
}

func newTestApplier(root string, runner CommandRunner) *Applier {
	return &Applier{
		Renderer:         nginx.Renderer{},
		Runner:           runner,
		StateDir:         filepath.Join(root, "state"),
		ActiveConfigPath: filepath.Join(root, "nginx", "active.conf"),
		NginxBinary:      "/usr/sbin/nginx",
	}
}

func testConfig(generation uint64, revision string) model.GatewayConfig {
	return model.GatewayConfig{
		Generation: generation,
		Revision:   revision,
		Sites: []model.Site{{
			ID:        "console",
			Name:      "Console",
			Enabled:   true,
			Domains:   []string{"console.example.com"},
			Upstreams: []model.Upstream{{URL: "http://10.0.0.10:8080"}},
		}},
	}
}
