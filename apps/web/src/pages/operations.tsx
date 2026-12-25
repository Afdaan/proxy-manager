import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { Activity, RefreshCw, Search, ShieldCheck, Stethoscope, X } from 'lucide-react'
import { useMemo, useState } from 'react'

import {
  APIError,
  checkProxyHostHealth,
  getOperations,
  getProxyHost,
  requestAutomaticCertificate,
  runProxyHostDiagnostics,
  type Application,
  type OperationsHost,
  type ProxyHostDiagnosticsResult,
  type UpstreamHealthCheck,
} from '../api/client'
import { Alert } from '../components/ui/alert'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Empty } from '../components/ui/empty'
import { Input } from '../components/ui/input'
import { Label } from '../components/ui/label'
import { Select, SelectItem } from '../components/ui/select'
import { Skeleton } from '../components/ui/skeleton'
import { Spinner } from '../components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs'
import { classifyHostSSL, formatUptimePercent, type SSLFilterState } from '../lib/operations'
import { useWorkspace } from '../lib/workspace'
import { HealthCheckResult } from './proxy-host-panels'

export type OperationsTab = 'health' | 'ssl' | 'diagnostics'

export function OperationsPage() {
  const { workspaceId, scopeKey, applications, user } = useWorkspace()
  const search = useSearch({ from: '/operations' })
  const navigate = useNavigate({ from: '/operations' })
  const tab: OperationsTab = search.tab ?? 'health'
  const selectedHostId = search.host ?? ''

  const operationsQuery = useQuery({
    queryKey: ['operations', scopeKey],
    queryFn: () => getOperations(workspaceId),
    refetchInterval: 60_000,
  })

  const hosts = operationsQuery.data?.hosts ?? []

  function setParams(next: { tab?: OperationsTab; host?: string }) {
    void navigate({
      search: (prev) => ({
        tab: next.tab ?? prev.tab,
        host: next.host === '' ? undefined : (next.host ?? prev.host),
      }),
      replace: true,
    })
  }

  return (
    <Tabs
      className="page-enter"
      onValueChange={(value) => setParams({ tab: value as OperationsTab })}
      value={tab}
    >
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-2xl font-semibold tracking-[-0.03em] sm:text-3xl">Operations</h2>
          <p className="mt-1 text-xs text-muted">Refreshes every 60s on this page.</p>
        </div>
        <TabsList>
          <TabsTrigger value="health">Health Monitor</TabsTrigger>
          <TabsTrigger value="ssl">SSL Certificates</TabsTrigger>
          <TabsTrigger value="diagnostics">Diagnostics</TabsTrigger>
        </TabsList>
      </header>

      {operationsQuery.isError && (
        <Alert className="flex flex-wrap items-center justify-between gap-3" variant="destructive">
          <span>Unable to load operations data.</span>
          <Button onClick={() => void operationsQuery.refetch()} size="sm">
            <RefreshCw className="size-3.5" /> Retry
          </Button>
        </Alert>
      )}

      {operationsQuery.isPending ? (
        <div className="space-y-4" role="status" aria-label="Loading operations">
          <span className="sr-only">Loading operations…</span>
          <Skeleton className="h-20 rounded-xl" />
          <Skeleton className="h-72 rounded-xl" />
        </div>
      ) : (
        <>
          <TabsContent value="health">
            <HealthMonitorTab
              hosts={hosts}
              key={scopeKey}
              onClearHost={() => setParams({ host: '' })}
              onOpenDiagnostics={(id) => setParams({ tab: 'diagnostics', host: id })}
              selectedHostId={selectedHostId}
              showWorkspace={!workspaceId}
            />
          </TabsContent>
          <TabsContent value="ssl">
            <SSLCertificatesTab
              accountEmail={user.email}
              applications={applications}
              checkedAt={operationsQuery.dataUpdatedAt}
              hosts={hosts}
              key={scopeKey}
              onClearHost={() => setParams({ host: '' })}
              selectedHostId={selectedHostId}
              workspaceId={workspaceId}
            />
          </TabsContent>
          <TabsContent value="diagnostics">
            <DiagnosticsTab
              hosts={hosts}
              key={scopeKey}
              onSelectHost={(id) => setParams({ tab: 'diagnostics', host: id })}
              selectedHostId={selectedHostId}
              workspaceId={workspaceId}
            />
          </TabsContent>
        </>
      )}
    </Tabs>
  )
}

function HealthMonitorTab({
  hosts,
  selectedHostId,
  showWorkspace,
  onClearHost,
  onOpenDiagnostics,
}: {
  hosts: OperationsHost[]
  selectedHostId: string
  showWorkspace: boolean
  onClearHost: () => void
  onOpenDiagnostics: (hostId: string) => void
}) {
  const [statusFilter, setStatusFilter] = useState<'all' | OperationsHost['health']['status']>('all')
  const [query, setQuery] = useState('')
  const [manualResult, setManualResult] = useState<{
    domain: string
    checks?: UpstreamHealthCheck[]
    error?: string
  } | null>(null)
  const [checkingId, setCheckingId] = useState('')

  const manualCheck = useMutation({
    mutationFn: ({ id }: { id: string; domain: string }) => checkProxyHostHealth(id),
    onMutate: ({ id }) => setCheckingId(id),
    onSuccess: (data, { domain }) => setManualResult({ domain, checks: data.checks }),
    onError: (error, { domain }) => setManualResult({
      domain,
      error: error instanceof APIError ? error.message : 'Manual health check failed.',
    }),
    onSettled: () => setCheckingId(''),
  })

  const counts = useMemo(() => {
    const summary = { online: 0, degraded: 0, offline: 0, other: 0 }
    for (const host of hosts) {
      if (host.health.status === 'online') summary.online += 1
      else if (host.health.status === 'degraded') summary.degraded += 1
      else if (host.health.status === 'offline') summary.offline += 1
      else summary.other += 1
    }
    return summary
  }, [hosts])

  const selectedHost = selectedHostId ? hosts.find((h) => h.id === selectedHostId) : undefined

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return hosts.filter((host) => {
      if (selectedHost && host.id !== selectedHost.id) return false
      if (statusFilter !== 'all' && host.health.status !== statusFilter) return false
      if (!needle) return true
      return [host.primaryDomain, host.upstreamUrl, host.application].some((v) => v.toLowerCase().includes(needle))
    })
  }, [hosts, selectedHost, statusFilter, query])

  const events = useMemo(() => {
    const list: Array<{ hostId: string; domain: string; status: string; at: string; ts: number }> = []
    for (const host of filtered) {
      for (const ev of host.health.events ?? []) {
        list.push({
          hostId: host.id,
          domain: host.primaryDomain,
          status: ev.status,
          at: ev.at,
          ts: Date.parse(ev.at) || 0,
        })
      }
    }
    return list.sort((a, b) => b.ts - a.ts).slice(0, 20)
  }, [filtered])

  return (
    <div className="space-y-5">
      <Card className="grid divide-y sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
        <StatCell label="Online" value={counts.online} />
        <StatCell className="sm:border-l lg:border-l-0" label="Degraded" value={counts.degraded} />
        <StatCell className="sm:border-t lg:border-t-0" label="Offline" value={counts.offline} />
        <StatCell className="sm:border-t sm:border-l lg:border-t-0 lg:border-l-0" label="Unknown / Disabled" value={counts.other} />
      </Card>

      {manualResult && (
        <Card className="space-y-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">Manual check: {manualResult.domain}</h3>
              <p className="text-xs text-muted">On-demand result (separate from sampled uptime).</p>
            </div>
            <Button aria-label="Dismiss manual check" onClick={() => setManualResult(null)} size="icon" variant="ghost">
              <X className="size-4" />
            </Button>
          </div>
          {manualResult.error ? (
            <Alert variant="destructive">{manualResult.error}</Alert>
          ) : manualResult.checks?.length ? (
            <div className="space-y-2">
              {manualResult.checks.map((check) => (
                <HealthCheckResult check={check} key={check.url} showUrl />
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted">No upstream checks returned.</p>
          )}
        </Card>
      )}

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b px-5 py-3">
          <div className="flex min-w-44 flex-1 items-center gap-2 rounded-md px-1 focus-within:ring-2 focus-within:ring-accent/30">
            <Search className="size-4 shrink-0 text-muted" />
            <Input
              aria-label="Search hosts"
              className="h-8 flex-1 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search domain or backend…"
              value={query}
            />
            {query && (
              <Button aria-label="Clear search" className="size-6 px-0" onClick={() => setQuery('')} variant="ghost">
                <X className="size-4" />
              </Button>
            )}
          </div>
          {selectedHost && (
            <Badge className="gap-1.5">
              Host: {selectedHost.primaryDomain}
              <Button aria-label="Show all hosts" className="size-4 px-0" onClick={onClearHost} variant="ghost">
                <X className="size-3" />
              </Button>
            </Badge>
          )}
          <Select
            className="w-40"
            label="Filter by health status"
            onValueChange={(value) => setStatusFilter(value as typeof statusFilter)}
            value={statusFilter}
          >
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="online">Online</SelectItem>
            <SelectItem value="degraded">Degraded</SelectItem>
            <SelectItem value="offline">Offline</SelectItem>
            <SelectItem value="unknown">Unknown</SelectItem>
            <SelectItem value="disabled">Disabled</SelectItem>
          </Select>
        </div>

        <p className="border-b bg-background/40 px-5 py-2 text-xs text-muted">
          Sampled uptime (0-100%). Hosts are marked offline after 3 consecutive failed rounds.
        </p>

        {filtered.length === 0 ? (
          <Empty className="min-h-48 text-sm text-muted">
            <p>No hosts match the current health filter.</p>
            {(statusFilter !== 'all' || query || selectedHost) && (
              <Button onClick={() => { setStatusFilter('all'); setQuery(''); onClearHost() }} size="sm">
                Reset filters
              </Button>
            )}
          </Empty>
        ) : (
          <Table aria-label="Host health monitor">
            <TableHeader className="bg-background/50">
              <TableRow>
                <TableHead className="pl-5">Host</TableHead>
                <TableHead className="w-28">Status</TableHead>
                <TableHead className="w-24">Latency</TableHead>
                <TableHead className="w-32">Uptime (24h / 7d)</TableHead>
                <TableHead className="hidden w-36 md:table-cell">Checked</TableHead>
                <TableHead className="w-44 pr-5 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((host) => {
                const isChecking = manualCheck.isPending && checkingId === host.id
                return (
                  <TableRow key={host.id}>
                    <TableCell className="pl-5">
                      <p className="font-semibold">{host.primaryDomain}</p>
                      <p className="mt-0.5 font-mono text-xs text-muted">
                        {host.upstreamUrl}{showWorkspace ? ` (${host.application})` : ''}
                      </p>
                    </TableCell>
                    <TableCell>
                      <HealthStatusBadge status={host.health.status} />
                    </TableCell>
                    <TableCell className="font-mono text-xs tabular-nums">
                      {typeof host.health.latencyMs === 'number' ? `${host.health.latencyMs} ms` : '-'}
                    </TableCell>
                    <TableCell className="font-mono text-xs tabular-nums">
                      {formatUptimePercent(host.health.uptime24h)} / {formatUptimePercent(host.health.uptime7d)}
                    </TableCell>
                    <TableCell className="hidden font-mono text-xs text-muted tabular-nums md:table-cell">
                      {host.health.checkedAt ? formatDateTime(host.health.checkedAt) : '-'}
                    </TableCell>
                    <TableCell className="pr-5 text-right">
                      <div className="flex justify-end gap-1.5">
                        {host.canWrite && (
                          <Button
                            disabled={manualCheck.isPending}
                            onClick={() => manualCheck.mutate({ id: host.id, domain: host.primaryDomain })}
                            size="sm"
                          >
                            {isChecking ? <Spinner aria-hidden="true" /> : <Activity className="size-3.5" />}
                            Check
                          </Button>
                        )}
                        <Button onClick={() => onOpenDiagnostics(host.id)} size="sm" variant="ghost">
                          <Stethoscope className="size-3.5" /> Diagnose
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
      </Card>

      <Card className="overflow-hidden">
        <div className="border-b px-5 py-4">
          <h3 className="text-sm font-semibold">Downtime and recovery events</h3>
          <p className="mt-0.5 text-xs text-muted">Recent status transitions across monitored hosts.</p>
        </div>
        {events.length === 0 ? (
          <Empty className="min-h-32 text-xs text-muted">No downtime or recovery events recorded.</Empty>
        ) : (
          <Table aria-label="Downtime and recovery events">
            <TableHeader className="bg-background/50">
              <TableRow>
                <TableHead className="pl-5">Host</TableHead>
                <TableHead className="w-32">State</TableHead>
                <TableHead className="pr-5 text-right">Time</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.map((ev, index) => (
                <TableRow key={`${ev.hostId}-${ev.at}-${index}`}>
                  <TableCell className="pl-5 font-medium">{ev.domain}</TableCell>
                  <TableCell><HealthStatusBadge status={ev.status} /></TableCell>
                  <TableCell className="pr-5 text-right font-mono text-xs text-muted tabular-nums">
                    {formatDateTime(ev.at)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </div>
  )
}

function SSLCertificatesTab({
  accountEmail,
  applications,
  checkedAt,
  hosts,
  selectedHostId,
  workspaceId,
  onClearHost,
}: {
  accountEmail: string
  applications: Application[]
  checkedAt: number
  hosts: OperationsHost[]
  selectedHostId: string
  workspaceId: string
  onClearHost: () => void
}) {
  const queryClient = useQueryClient()
  const [filter, setFilter] = useState<SSLFilterState>('all')
  const [query, setQuery] = useState('')
  const [renewingId, setRenewingId] = useState('')
  const [notice, setNotice] = useState<{ tone: 'success' | 'destructive'; text: string } | null>(null)
  const [fallbackNow] = useState(() => Date.now())
  const nowMs = checkedAt || fallbackNow

  const renewMutation = useMutation({
    mutationFn: async (host: OperationsHost) => {
      const detail = await getProxyHost(host.id, workspaceId)
      const email = detail.tls.email?.trim() || accountEmail
      if (!email) {
        throw new Error('No certificate contact email configured for this host.')
      }
      return requestAutomaticCertificate(detail.id, email, detail.version, detail.tls.redirectHttp)
    },
    onMutate: (host) => {
      setRenewingId(host.id)
      setNotice(null)
    },
    onSuccess: async (result) => {
      setNotice({
        tone: 'success',
        text: `Certificate check completed for ${result.proxyHost.primaryDomain}.`,
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['operations'] }),
        queryClient.invalidateQueries({ queryKey: ['proxy-hosts'] }),
      ])
    },
    onError: (error, host) => {
      setNotice({
        tone: 'destructive',
        text: error instanceof APIError ? error.message : `Could not renew certificate for ${host.primaryDomain}.`,
      })
    },
    onSettled: () => setRenewingId(''),
  })

  const selectedHost = selectedHostId ? hosts.find((h) => h.id === selectedHostId) : undefined

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return hosts
      .map((host) => ({ host, ssl: classifyHostSSL(host, nowMs) }))
      .filter(({ host, ssl }) => {
        if (selectedHost && host.id !== selectedHost.id) return false
        if (filter !== 'all' && ssl.bucket !== filter) return false
        if (!needle) return true
        return [
          host.primaryDomain,
          host.certificateInfo?.issuer ?? '',
          ...(host.certificateInfo?.domains ?? []),
        ].some((v) => v.toLowerCase().includes(needle))
      })
  }, [hosts, nowMs, selectedHost, filter, query])

  return (
    <div className="space-y-4">
      {notice && (
        <Alert className="flex items-center justify-between gap-3" role="status" variant={notice.tone}>
          <span>{notice.text}</span>
          <Button aria-label="Dismiss" onClick={() => setNotice(null)} size="icon" variant="ghost">
            <X className="size-4" />
          </Button>
        </Alert>
      )}

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b px-5 py-3">
          <div className="flex min-w-44 flex-1 items-center gap-2 rounded-md px-1 focus-within:ring-2 focus-within:ring-accent/30">
            <Search className="size-4 shrink-0 text-muted" />
            <Input
              aria-label="Search certificates"
              className="h-8 flex-1 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search domain or issuer…"
              value={query}
            />
            {query && (
              <Button aria-label="Clear search" className="size-6 px-0" onClick={() => setQuery('')} variant="ghost">
                <X className="size-4" />
              </Button>
            )}
          </div>
          {selectedHost && (
            <Badge className="gap-1.5">
              Host: {selectedHost.primaryDomain}
              <Button aria-label="Show all hosts" className="size-4 px-0" onClick={onClearHost} variant="ghost">
                <X className="size-3" />
              </Button>
            </Badge>
          )}
          <Select
            className="w-48"
            label="Filter certificates"
            onValueChange={(value) => setFilter(value as SSLFilterState)}
            value={filter}
          >
            <SelectItem value="all">All certificates</SelectItem>
            <SelectItem value="expiring">Expiring soon (&lt;=30d)</SelectItem>
            <SelectItem value="valid">Valid</SelectItem>
            <SelectItem value="expired">Expired</SelectItem>
            <SelectItem value="inactive">Off / Failed / Missing</SelectItem>
          </Select>
        </div>

        <p className="border-b bg-background/40 px-5 py-2 text-xs text-muted">
          Certbot retains valid certificates until renewal is due.
        </p>

        {rows.length === 0 ? (
          <Empty className="min-h-48 text-sm text-muted">
            <p>No certificates match the current filter.</p>
            {(filter !== 'all' || query || selectedHost) && (
              <Button onClick={() => { setFilter('all'); setQuery(''); onClearHost() }} size="sm">
                Reset filters
              </Button>
            )}
          </Empty>
        ) : (
          <Table aria-label="SSL certificates">
            <TableHeader className="bg-background/50">
              <TableRow>
                <TableHead className="pl-5">Domain &amp; coverage</TableHead>
                <TableHead className="w-28">Status</TableHead>
                <TableHead className="w-44">Expiry</TableHead>
                <TableHead className="hidden w-40 lg:table-cell">Issuer</TableHead>
                <TableHead className="w-28">Renewal</TableHead>
                <TableHead className="w-36 pr-5 text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(({ host, ssl }) => {
                const app = applications.find((item) => item.id === host.applicationId)
                const canRenew = Boolean(
                  host.enabled && host.tlsMode !== 'custom' && app?.canManageSecurity && app?.allowSSL,
                )
                const isRenewing = renewMutation.isPending && renewingId === host.id
                const covered = host.certificateInfo?.domains ?? []
                return (
                  <TableRow key={host.id}>
                    <TableCell className="pl-5">
                      <p className="font-semibold">{host.primaryDomain}</p>
                      {covered.length > 0 && (
                        <p className="mt-0.5 font-mono text-[11px] text-muted wrap-anywhere">
                          {covered.join(', ')}
                        </p>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge tone={ssl.tone}>{ssl.label}</Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs tabular-nums">{ssl.expiryText}</TableCell>
                    <TableCell className="hidden text-xs text-muted lg:table-cell">
                      {host.certificateInfo?.issuer || '-'}
                    </TableCell>
                    <TableCell className="text-xs text-muted">{ssl.renewalLabel}</TableCell>
                    <TableCell className="pr-5 text-right">
                      {canRenew ? (
                        <Button
                          disabled={renewMutation.isPending}
                          onClick={() => renewMutation.mutate(host)}
                          size="sm"
                        >
                          {isRenewing ? <Spinner aria-hidden="true" /> : <ShieldCheck className="size-3.5" />}
                          {isRenewing ? 'Renewing…' : 'Renew if due'}
                        </Button>
                      ) : (
                        <span className="text-xs text-muted">-</span>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
      </Card>
    </div>
  )
}

function DiagnosticsTab({
  hosts,
  selectedHostId,
  workspaceId,
  onSelectHost,
}: {
  hosts: OperationsHost[]
  selectedHostId: string
  workspaceId: string
  onSelectHost: (hostId: string) => void
}) {
  const effectiveHostId = hosts.some((h) => h.id === selectedHostId) ? selectedHostId : hosts[0]?.id ?? ''
  const selectedHost = hosts.find((h) => h.id === effectiveHostId)
  const [upstreamIndex, setUpstreamIndex] = useState(0)
  const [result, setResult] = useState<{ hostId: string; index: number; data: ProxyHostDiagnosticsResult } | null>(null)

  const detailQuery = useQuery({
    queryKey: ['proxy-host', effectiveHostId, workspaceId],
    queryFn: () => getProxyHost(effectiveHostId, workspaceId),
    enabled: Boolean(effectiveHostId),
    gcTime: 0,
  })

  const upstreams = detailQuery.data?.upstreams ?? []
  const upstreamCount = Math.max(upstreams.length, selectedHost?.upstreamCount ?? 1)
  const safeIndex = upstreamIndex < upstreamCount ? upstreamIndex : 0

  const diagMutation = useMutation({
    mutationFn: ({ id, index }: { id: string; index: number }) => runProxyHostDiagnostics(id, index),
    onSuccess: (data, variables) => setResult({ hostId: variables.id, index: variables.index, data }),
  })

  if (hosts.length === 0) {
    return (
      <Card>
        <Empty className="min-h-48 text-sm text-muted">
          No saved proxy hosts available to diagnose.
        </Empty>
      </Card>
    )
  }

  const activeResult = result && result.hostId === effectiveHostId ? result.data : undefined

  return (
    <div className="space-y-5">
      <Card className="p-5">
        <div className="flex flex-wrap items-end gap-3">
          <Label className="grid min-w-52 flex-1 gap-1.5 text-xs font-semibold sm:max-w-sm">
            Saved proxy host
            <Select
              label="Select saved host"
              onValueChange={(value) => {
                setUpstreamIndex(0)
                diagMutation.reset()
                onSelectHost(value)
              }}
              value={effectiveHostId}
            >
              {hosts.map((host) => (
                <SelectItem key={host.id} value={host.id}>{host.primaryDomain}</SelectItem>
              ))}
            </Select>
          </Label>

          <Label className="grid min-w-52 flex-1 gap-1.5 text-xs font-semibold sm:max-w-sm">
            Upstream
            <Select
              disabled={!effectiveHostId || detailQuery.isPending}
              label="Select upstream"
              onValueChange={(value) => setUpstreamIndex(Number(value))}
              value={String(safeIndex)}
            >
              {Array.from({ length: upstreamCount }, (_, idx) => (
                <SelectItem key={idx} value={String(idx)}>
                  {upstreams[idx]?.url ? `#${idx + 1} ${upstreams[idx].url}` : `Upstream #${idx + 1}`}
                </SelectItem>
              ))}
            </Select>
          </Label>

          <Button
            disabled={!selectedHost?.canWrite || diagMutation.isPending}
            onClick={() => {
              diagMutation.reset()
              diagMutation.mutate({ id: effectiveHostId, index: safeIndex })
            }}
            variant="primary"
          >
            {diagMutation.isPending ? <Spinner aria-hidden="true" /> : <Stethoscope className="size-4" />}
            {diagMutation.isPending ? 'Running…' : 'Run diagnostics'}
          </Button>
        </div>

        {selectedHost && !selectedHost.canWrite && (
          <p className="mt-3 text-xs text-muted">Write permission is required to run host diagnostics.</p>
        )}

        {diagMutation.error && (
          <Alert className="mt-4" variant="destructive">
            {diagMutation.error instanceof APIError ? diagMutation.error.message : 'Diagnostics failed.'}
          </Alert>
        )}
      </Card>

      {activeResult && (
        <div className="space-y-4">
          {activeResult.notice && <Alert variant="warning">{activeResult.notice}</Alert>}

          <Card className="space-y-3 p-5">
            <h3 className="text-sm font-semibold">Upstream check</h3>
            <HealthCheckResult check={activeResult.check} showUrl />
          </Card>

          <Card className="p-5">
            <h3 className="text-sm font-semibold">DNS (primary domain host)</h3>
            <p className="mt-0.5 font-mono text-xs text-muted">{selectedHost?.primaryDomain}</p>
            <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-3">
              <div className="rounded-lg border bg-background/40 p-3">
                <dt className="font-medium text-muted">A records</dt>
                <dd className="mt-1 font-mono wrap-anywhere">
                  {activeResult.dns.a?.length ? activeResult.dns.a.join(', ') : '-'}
                </dd>
              </div>
              <div className="rounded-lg border bg-background/40 p-3">
                <dt className="font-medium text-muted">AAAA records</dt>
                <dd className="mt-1 font-mono wrap-anywhere">
                  {activeResult.dns.aaaa?.length ? activeResult.dns.aaaa.join(', ') : '-'}
                </dd>
              </div>
              <div className="rounded-lg border bg-background/40 p-3">
                <dt className="font-medium text-muted">CNAME</dt>
                <dd className="mt-1 font-mono wrap-anywhere">{activeResult.dns.cname || '-'}</dd>
              </div>
            </dl>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="overflow-hidden">
              <div className="border-b px-5 py-3.5">
                <h3 className="text-sm font-semibold">Redirects &amp; HTTP headers</h3>
                <p className="mt-0.5 text-xs text-muted">Observed from the selected upstream.</p>
              </div>
              <div className="space-y-4 p-5 text-xs">
                <div>
                  <p className="font-medium text-muted">Redirects</p>
                  {activeResult.redirects?.length ? (
                    <ol className="mt-1.5 list-decimal space-y-1 pl-4 font-mono wrap-anywhere">
                      {activeResult.redirects.map((url, idx) => <li key={`${url}-${idx}`}>{url}</li>)}
                    </ol>
                  ) : (
                    <p className="mt-1 text-muted">None</p>
                  )}
                </div>
                <div className="border-t pt-3">
                  <p className="font-medium text-muted">Response headers</p>
                  {Object.keys(activeResult.headers ?? {}).length > 0 ? (
                    <dl className="mt-2 divide-y font-mono text-[11px]">
                      {Object.entries(activeResult.headers).map(([key, value]) => (
                        <div className="grid gap-1 py-1.5 sm:grid-cols-[9rem_minmax(0,1fr)]" key={key}>
                          <dt className="font-semibold text-muted">{key}</dt>
                          <dd className="wrap-anywhere">{value}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <p className="mt-1 text-muted">No headers captured.</p>
                  )}
                </div>
              </div>
            </Card>

            <Card className="overflow-hidden">
              <div className="border-b px-5 py-3.5">
                <h3 className="text-sm font-semibold">TLS certificate chain (selected upstream)</h3>
                <p className="mt-0.5 font-mono text-xs text-muted wrap-anywhere">{activeResult.check.url}</p>
              </div>
              <div className="p-5 text-xs">
                {activeResult.chain?.length ? (
                  <ol className="space-y-3">
                    {activeResult.chain.map((cert, idx) => (
                      <li className="rounded-lg border bg-background/40 p-3 font-mono text-[11px]" key={idx}>
                        <p className="font-sans text-xs font-semibold">Certificate #{idx + 1}</p>
                        {cert.issuer && <p className="mt-1 text-muted">Issuer: {cert.issuer}</p>}
                        {cert.domains?.length ? (
                          <p className="mt-1 wrap-anywhere">Domains: {cert.domains.join(', ')}</p>
                        ) : null}
                        {(cert.notBefore || cert.expiresAt) && (
                          <p className="mt-1 text-muted tabular-nums">
                            Valid: {cert.notBefore ? formatDateTime(cert.notBefore) : '-'} to {cert.expiresAt ? formatDateTime(cert.expiresAt) : '-'}
                          </p>
                        )}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-muted">No TLS certificate chain returned (HTTP upstream or connection failed).</p>
                )}
              </div>
            </Card>
          </div>
        </div>
      )}
    </div>
  )
}

function HealthStatusBadge({ status }: { status: string }) {
  const tone =
    status === 'online'
      ? 'success'
      : status === 'degraded'
        ? 'warning'
        : status === 'offline'
          ? 'danger'
          : 'neutral'
  return <Badge className="capitalize" tone={tone}>{status}</Badge>
}

function StatCell({ className = '', label, value }: { className?: string; label: string; value: number }) {
  return (
    <div className={`px-5 py-4 ${className}`}>
      <p className="text-xs font-medium text-muted">{label}</p>
      <p className="mt-1.5 text-2xl font-semibold tracking-[-0.03em] tabular-nums">{value}</p>
    </div>
  )
}

function formatDateTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}
