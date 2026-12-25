import { useMutation, useQuery } from '@tanstack/react-query'
import { Activity, History, RotateCcw } from 'lucide-react'
import { useState } from 'react'

import {
  APIError,
  checkProxyHostHealth,
  getProxyHostHistory,
  type ProxyHostDetail,
  type ProxyHostHistoryEntry,
  type UpstreamHealthCheck,
} from '../api/client'
import { Alert } from '../components/ui/alert'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '../components/ui/alert-dialog'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Spinner } from '../components/ui/spinner'
import { diffProxyHostSnapshot } from '../lib/proxy-host-history'
import { useWorkspace } from '../lib/workspace'

export function HealthCheckResult({ check, showUrl = false }: { check: UpstreamHealthCheck; showUrl?: boolean }) {
  const tone = check.status === 'online' ? 'success' : check.status === 'degraded' ? 'warning' : 'danger'
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background/50 px-3 py-2 text-xs">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Badge className="capitalize" tone={tone}>{check.status}</Badge>
        {showUrl && <span className="truncate font-mono text-foreground">{check.url}</span>}
        <span className="font-mono text-muted tabular-nums">{check.latencyMs} ms</span>
        {typeof check.httpStatus === 'number' && check.httpStatus > 0 && (
          <span className="font-mono text-muted tabular-nums">HTTP {check.httpStatus}</span>
        )}
        {check.message && <span className="text-muted wrap-anywhere">{check.message}</span>}
      </div>
      {check.checkedAt && (
        <span className="font-mono text-[11px] text-muted tabular-nums">
          {formatShortTime(check.checkedAt)}
        </span>
      )}
    </div>
  )
}

export function HostHealthPanel({ id, canWrite }: { id: string; canWrite: boolean }) {
  const healthMutation = useMutation({
    mutationFn: () => checkProxyHostHealth(id),
  })

  if (!canWrite) return null

  return (
    <Card className="space-y-3 rounded-none border-x-0 border-b-0 p-5 shadow-none">
      <div className="flex flex-wrap items-center gap-3">
        <div className="mr-auto">
          <h3 className="flex items-center gap-2 text-sm font-bold">
            <Activity className="size-4 text-muted" /> Upstream health
          </h3>
          <p className="mt-0.5 text-xs text-muted">Run an on-demand reachability check against saved backends.</p>
        </div>
        <Button disabled={healthMutation.isPending} onClick={() => healthMutation.mutate()} size="sm">
          {healthMutation.isPending && <Spinner aria-hidden="true" />}
          {healthMutation.isPending ? 'Checking…' : healthMutation.data ? 'Check again' : 'Check health'}
        </Button>
      </div>
      {healthMutation.error && (
        <Alert variant="destructive">
          {healthMutation.error instanceof APIError ? healthMutation.error.message : 'Health check failed.'}
        </Alert>
      )}
      {healthMutation.data && (
        healthMutation.data.checks.length > 0 ? (
          <div className="space-y-2">
            {healthMutation.data.checks.map((check) => (
              <HealthCheckResult check={check} key={check.url} showUrl />
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted">No upstream checks returned.</p>
        )
      )}
    </Card>
  )
}

export function HostHistoryPanel({
  host,
  canWrite,
  rollingBack,
  rollbackError,
  onRollback,
  onResetRollbackError,
}: {
  host: ProxyHostDetail
  canWrite: boolean
  rollingBack: boolean
  rollbackError: Error | null
  onRollback: (generation: number) => void
  onResetRollbackError: () => void
}) {
  const { workspaceId, scopeKey } = useWorkspace()
  const [confirmEntry, setConfirmEntry] = useState<ProxyHostHistoryEntry | null>(null)
  const historyQuery = useQuery({
    queryKey: ['proxy-host-history', host.id, scopeKey],
    queryFn: () => getProxyHostHistory(host.id, workspaceId),
    enabled: false,
    retry: false,
    gcTime: 0,
  })

  const entries = historyQuery.data?.history ?? []
  const confirmDiffs = confirmEntry ? diffProxyHostSnapshot(host, confirmEntry.site) : []

  return (
    <Card className="space-y-3 rounded-none border-x-0 border-b-0 p-5 shadow-none">
      <div className="flex flex-wrap items-center gap-3">
        <div className="mr-auto">
          <h3 className="flex items-center gap-2 text-sm font-bold">
            <History className="size-4 text-muted" /> Configuration history
          </h3>
          <p className="mt-0.5 text-xs text-muted">
            Successful enabled snapshots, newest first. Rollback preserves enabled state, TLS, and GeoIP.
          </p>
        </div>
        <Button disabled={historyQuery.isFetching} onClick={() => void historyQuery.refetch()} size="sm">
          {historyQuery.isFetching && <Spinner aria-hidden="true" />}
          {historyQuery.isFetching ? 'Loading…' : historyQuery.data ? 'Refresh' : 'Load history'}
        </Button>
      </div>

      {historyQuery.isError && (
        <Alert variant="destructive">
          {historyQuery.error instanceof APIError ? historyQuery.error.message : 'Unable to load configuration history.'}
        </Alert>
      )}

      {historyQuery.data && (
        entries.length === 0 ? (
          <p className="text-xs text-muted">No previous enabled snapshots recorded for this host.</p>
        ) : (
          <div className="space-y-2.5">
            {entries.map((entry) => {
              const diffs = diffProxyHostSnapshot(host, entry.site)
              return (
                <div className="rounded-lg border bg-background/40 p-3.5 text-xs" key={entry.generation}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold tabular-nums">Generation #{entry.generation}</span>
                      <span className="text-muted tabular-nums">{formatDateTime(entry.createdAt)}</span>
                      {diffs.length === 0 && <Badge>Current</Badge>}
                    </div>
                    {canWrite && diffs.length > 0 && (
                      <Button
                        disabled={rollingBack}
                        onClick={() => { onResetRollbackError(); setConfirmEntry(entry) }}
                        size="sm"
                      >
                        <RotateCcw className="size-3.5" /> Rollback
                      </Button>
                    )}
                  </div>
                  {diffs.length === 0 ? (
                    <p className="mt-2 text-muted">Matches current configuration.</p>
                  ) : (
                    <dl className="mt-2.5 space-y-1.5 border-t pt-2.5">
                      {diffs.map((diff) => (
                        <div className="grid gap-1 sm:grid-cols-[7.5rem_minmax(0,1fr)]" key={diff.field}>
                          <dt className="font-medium text-muted">{diff.field}</dt>
                          <dd className="min-w-0 font-mono text-[11px] wrap-anywhere">
                            <span className="text-muted line-through">{diff.current}</span>
                            <span className="mx-1.5 text-muted">-&gt;</span>
                            <span className="text-foreground">{diff.snapshot}</span>
                          </dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </div>
              )
            })}
          </div>
        )
      )}

      {confirmEntry && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open && !rollingBack) {
              onResetRollbackError()
              setConfirmEntry(null)
            }
          }}
        >
          <AlertDialogContent>
            <AlertDialogTitle className="text-lg font-semibold tracking-tight">
              Rollback to generation #{confirmEntry.generation}?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-sm leading-6 text-muted wrap-anywhere">
              This restores {confirmDiffs.length} {confirmDiffs.length === 1 ? 'setting' : 'settings'} for{' '}
              <strong className="text-foreground">{host.primaryDomain}</strong> from {formatDateTime(confirmEntry.createdAt)}.
              Current enabled state, TLS certificate settings, and GeoIP policy are preserved.
            </AlertDialogDescription>
            {rollbackError && (
              <Alert variant="destructive">
                {rollbackError instanceof APIError ? rollbackError.message : 'Rollback failed. Refresh the host before retrying.'}
              </Alert>
            )}
            <div className="mt-1 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <AlertDialogCancel asChild>
                <Button disabled={rollingBack}>Cancel</Button>
              </AlertDialogCancel>
              <Button
                disabled={rollingBack}
                onClick={() => onRollback(confirmEntry.generation)}
                variant="primary"
              >
                {rollingBack ? <Spinner aria-hidden="true" /> : <RotateCcw className="size-4" />}
                {rollingBack ? 'Rolling back…' : 'Confirm rollback'}
              </Button>
            </div>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </Card>
  )
}

function formatShortTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' }).format(date)
}

function formatDateTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}
