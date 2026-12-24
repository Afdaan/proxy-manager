import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock3,
  Lock,
  Network,
  RefreshCw,
  XCircle,
} from 'lucide-react'

import {
  APIError,
  createDeployment,
  getDeployments,
  getProxyHosts,
  getSystemOverview,
  type Deployment,
  type ProxyHost,
} from '../api/client'
import { Alert } from '../components/ui/alert'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { buttonVariants } from '../components/ui/button-variants'
import { Card } from '../components/ui/card'
import { Empty } from '../components/ui/empty'
import { Skeleton } from '../components/ui/skeleton'
import { Spinner } from '../components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table'
import { useWorkspace } from '../lib/workspace'

const emptyOverview = {
  agentStatus: 'offline' as const,
  proxyHosts: 0,
  certificates: 0,
  blockedToday: 0,
  features: [],
}

const triggerLabels: Record<string, string> = {
  'proxy_host.create': 'Host added',
  'proxy_host.update': 'Host edited',
  'proxy_host.delete': 'Host deleted',
  'certificate.request': 'SSL requested',
  'certificate.activate': 'SSL activation',
  'gateway.retry': 'Manual retry',
}

export function DashboardPage() {
  const queryClient = useQueryClient()
  const { user, workspaceId, applications, showGateway, scopeKey } = useWorkspace()

  const overviewQuery = useQuery({
    queryKey: ['overview', scopeKey],
    queryFn: () => getSystemOverview(workspaceId),
    refetchInterval: (query) => showGateway && query.state.data?.agentStatus === 'offline' ? 15000 : false,
  })

  const hostsQuery = useQuery({
    queryKey: ['proxy-hosts', scopeKey],
    queryFn: () => getProxyHosts(workspaceId),
  })

  const deploymentsQuery = useQuery({
    queryKey: ['deployments', user.id],
    queryFn: getDeployments,
    enabled: showGateway,
    retry: false,
    refetchInterval: (query) => {
      const status = query.state.data?.[0]?.status
      if (status === 'failed') return 15000
      return status && ['queued', 'validating', 'applying', 'retrying'].includes(status) ? 3000 : false
    },
  })

  const retryMutation = useMutation({
    mutationFn: createDeployment,
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['deployments'] }),
        queryClient.invalidateQueries({ queryKey: ['proxy-hosts'] }),
        queryClient.invalidateQueries({ queryKey: ['overview'] }),
      ])
    },
  })

  const overview = overviewQuery.data ?? emptyOverview
  const allHosts = hostsQuery.data?.proxyHosts ?? []
  const pendingRemovals = hostsQuery.data?.pendingRemovals ?? []
  const deployments = deploymentsQuery.data ?? []
  const latestDeployment = deployments[0]
  const recentDeployments = deployments.slice(1, 5)
  const canDeploy = deploymentsQuery.isSuccess

  const enabledCount = allHosts.filter((host) => host.enabled).length
  const disabledCount = allHosts.length - enabledCount
  const protectedCount = allHosts.filter(
    (host) => host.wafMode !== 'off' || host.rateLimitEnabled || host.accessRestricted || host.geoRestricted,
  ).length
  const issueHosts = allHosts.filter(
    (host) => host.configurationStatus === 'failed' || host.tlsStatus === 'failed',
  )
  const sortedHosts = [...allHosts].sort((a, b) => hostPriority(a) - hostPriority(b)).slice(0, 6)
  const httpsPercent = allHosts.length > 0 ? Math.round((overview.certificates / allHosts.length) * 100) : 0

  return (
    <div className="page-enter space-y-6">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-2xl font-semibold tracking-[-0.03em] sm:text-3xl">
            {workspaceId ? applications[0].name : 'All Workspaces'}
          </h2>
          {overviewQuery.isPending ? (
            <Skeleton className="h-5 w-24" />
          ) : (
            <Badge tone={overview.agentStatus === 'online' ? 'success' : 'warning'}>
              Gateway {overview.agentStatus}
            </Badge>
          )}
        </div>
        <Link className={buttonVariants({ variant: 'primary' })} to="/proxy-hosts">
          <Network className="size-4" /> Proxy hosts
        </Link>
      </header>

      {overviewQuery.isError && (
        <Alert variant="destructive" className="flex flex-wrap items-center justify-between gap-3">
          <span>Unable to refresh overview metrics.</span>
          <Button onClick={() => void overviewQuery.refetch()} size="sm">
            <RefreshCw className="size-3.5" /> Retry
          </Button>
        </Alert>
      )}

      {(issueHosts.length > 0 || pendingRemovals.length > 0) && (
        <Alert variant="warning" className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="text-sm">
              {issueHosts.length > 0 && (
                <p>
                  <strong className="font-semibold">{issueHosts.length} {issueHosts.length === 1 ? 'host needs' : 'hosts need'} attention</strong>
                  {': '}
                  {issueHosts.slice(0, 3).map((host) => host.primaryDomain).join(', ')}
                  {issueHosts.length > 3 ? ` +${issueHosts.length - 3} more` : ''}.
                </p>
              )}
              {pendingRemovals.length > 0 && (
                <p className="text-xs text-muted">
                  Pending removal on gateway: {pendingRemovals.join(', ')}.
                </p>
              )}
            </div>
          </div>
          <Link className={buttonVariants({ variant: 'secondary', size: 'sm' })} to="/proxy-hosts">
            Review hosts <ArrowRight className="size-3.5" />
          </Link>
        </Alert>
      )}

      <Card className="grid divide-y sm:grid-cols-2 sm:divide-y-0 xl:grid-cols-4 xl:divide-x">
        <StatCell
          label="Proxy hosts"
          loading={overviewQuery.isPending}
          note={hostsQuery.isSuccess ? (disabledCount > 0 ? `${enabledCount} enabled, ${disabledCount} disabled` : `${enabledCount} enabled`) : undefined}
          value={overview.proxyHosts}
        />
        <StatCell
          className="sm:border-l xl:border-l-0"
          label="Certificates"
          loading={overviewQuery.isPending}
          note={hostsQuery.isSuccess && allHosts.length > 0 ? `${httpsPercent}% HTTPS coverage` : 'No routes yet'}
          value={overview.certificates}
        />
        <StatCell
          className="sm:border-t xl:border-t-0"
          label="Protected routes"
          loading={hostsQuery.isPending}
          note="WAF, rate limit, or IP rules"
          value={protectedCount}
        />
        <StatCell
          className="sm:border-t sm:border-l xl:border-t-0 xl:border-l-0"
          label="Blocked today"
          loading={overviewQuery.isPending}
          note="Rejected by gateway policy"
          value={overview.blockedToday}
        />
      </Card>

      <section className={showGateway ? 'grid items-start gap-5 xl:grid-cols-[1.45fr_1fr]' : ''}>
        <Card className="overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b px-5 py-4">
            <div>
              <h3 className="text-sm font-semibold">Routes</h3>
              <p className="mt-0.5 text-xs text-muted">
                {hostsQuery.isSuccess
                  ? `Showing ${sortedHosts.length} of ${allHosts.length} ${allHosts.length === 1 ? 'host' : 'hosts'}`
                  : 'Configured reverse proxy hosts'}
              </p>
            </div>
            <Link className={buttonVariants({ variant: 'ghost', size: 'sm' })} to="/proxy-hosts">
              View all <ArrowRight className="size-3.5" />
            </Link>
          </div>

          {hostsQuery.isPending ? (
            <div className="space-y-3 p-5" role="status" aria-label="Loading routes">
              <span className="sr-only">Loading routes…</span>
              {[1, 2, 3, 4].map((row) => <Skeleton className="h-10" key={row} />)}
            </div>
          ) : hostsQuery.isError ? (
            <div className="p-5">
              <Alert variant="destructive" className="flex items-center justify-between gap-3">
                <span>Unable to load proxy hosts.</span>
                <Button onClick={() => void hostsQuery.refetch()} size="sm">Retry</Button>
              </Alert>
            </div>
          ) : sortedHosts.length === 0 ? (
            <Empty className="min-h-56">
              <div className="grid size-10 place-items-center rounded-lg border bg-background text-muted">
                <Network className="size-5" />
              </div>
              <p className="text-sm font-semibold">No proxy hosts configured</p>
              <p className="max-w-xs text-xs text-muted">Add a domain and point it to an internal service to publish your first route.</p>
              <Link className={buttonVariants({ variant: 'primary', size: 'sm' })} to="/proxy-hosts">
                Add proxy host
              </Link>
            </Empty>
          ) : (
            <Table aria-label="Proxy hosts summary">
              <TableHeader className="bg-background/50">
                <TableRow>
                  <TableHead className="pl-5">Domain</TableHead>
                  <TableHead className="hidden sm:table-cell">Backend</TableHead>
                  <TableHead>SSL</TableHead>
                  <TableHead className="pr-5 text-right">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortedHosts.map((host) => (
                  <TableRow key={host.id}>
                    <TableCell className={`pl-5 ${host.enabled ? '' : 'opacity-60'}`}>
                      <p className="font-semibold">{host.primaryDomain}</p>
                      {!workspaceId && (
                        <p className="mt-0.5 text-xs text-muted">{host.application}</p>
                      )}
                    </TableCell>
                    <TableCell className="hidden font-mono text-xs text-muted sm:table-cell">
                      {host.upstreamUrl}
                    </TableCell>
                    <TableCell>
                      <HostSSLBadge host={host} />
                    </TableCell>
                    <TableCell className="pr-5 text-right">
                      <HostStatusBadge host={host} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>

        {showGateway && (
          <DeploymentPanel
            agentOnline={overview.agentStatus === 'online'}
            canDeploy={canDeploy}
            error={retryMutation.error}
            latest={latestDeployment}
            loading={deploymentsQuery.isPending}
            pending={retryMutation.isPending}
            recent={recentDeployments}
            onRetry={() => retryMutation.mutate()}
          />
        )}
      </section>
    </div>
  )
}

function hostPriority(host: ProxyHost) {
  if (host.configurationStatus === 'failed' || host.tlsStatus === 'failed') return 0
  if (host.configurationStatus !== 'active' || host.tlsStatus === 'pending') return 1
  if (host.enabled) return 2
  return 3
}

function StatCell({
  className = '',
  label,
  loading,
  note,
  value,
}: {
  className?: string
  label: string
  loading?: boolean
  note?: string
  value: number
}) {
  return (
    <div className={`px-5 py-4 ${className}`}>
      <p className="text-xs font-medium text-muted">{label}</p>
      {loading ? (
        <Skeleton className="mt-2 h-8 w-14" />
      ) : (
        <p className="mt-1.5 text-2xl font-semibold tracking-[-0.03em] tabular-nums">{value}</p>
      )}
      {note && <p className="mt-1 text-xs text-muted">{note}</p>}
    </div>
  )
}

function HostSSLBadge({ host }: { host: ProxyHost }) {
  if (host.tlsStatus === 'failed') return <Badge tone="danger">Failed</Badge>
  if (host.tlsStatus === 'pending') return <Badge tone="warning">Pending</Badge>
  if (host.tlsMode === 'off') return <span className="text-xs text-muted">HTTP</span>
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-foreground">
      <Lock className="size-3 text-emerald-600 dark:text-emerald-400" />
      HTTPS
    </span>
  )
}

function HostStatusBadge({ host }: { host: ProxyHost }) {
  if (!host.enabled && host.configurationStatus === 'active') return <Badge>Disabled</Badge>
  const tone = host.configurationStatus === 'active' ? 'success' : host.configurationStatus === 'failed' ? 'danger' : 'warning'
  return (
    <Badge className="capitalize" tone={tone}>
      {host.configurationStatus === 'pending' ? 'Queued' : host.configurationStatus}
    </Badge>
  )
}

function DeploymentPanel({
  agentOnline,
  canDeploy,
  error,
  latest,
  loading,
  pending,
  recent,
  onRetry,
}: {
  agentOnline: boolean
  canDeploy: boolean
  error: Error | null
  latest?: Deployment
  loading: boolean
  pending: boolean
  recent: Deployment[]
  onRetry: () => void
}) {
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b px-5 py-4">
        <div>
          <h3 className="text-sm font-semibold">NGINX configuration</h3>
          <p className="mt-0.5 text-xs text-muted">Atomic validation and reload status</p>
        </div>
        {latest && <DeploymentBadge status={latest.status} />}
      </div>
      <div className="p-5">
        {loading ? (
          <div className="space-y-3" role="status" aria-label="Loading configuration state">
            <span className="sr-only">Loading configuration state…</span>
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-20 w-full" />
          </div>
        ) : latest ? (
          <div className="space-y-4">
            <dl className="grid grid-cols-2 gap-3 rounded-lg border bg-background/50 p-3.5 text-xs">
              <div>
                <dt className="text-muted">Generation</dt>
                <dd className="mt-0.5 font-semibold tabular-nums">#{latest.generation}</dd>
              </div>
              <div>
                <dt className="text-muted">Active</dt>
                <dd className="mt-0.5 font-semibold tabular-nums">
                  {latest.activeGeneration ? `#${latest.activeGeneration}` : 'None'}
                </dd>
              </div>
              <div className="col-span-2 border-t pt-2.5">
                <dt className="text-muted">Last change</dt>
                <dd className="mt-0.5 font-medium wrap-anywhere">
                  {[triggerLabels[latest.trigger ?? ''], latest.domain, latest.actor].filter(Boolean).join(', ') || 'Unknown'}
                </dd>
                <dd className="mt-0.5 text-muted tabular-nums">{formatDeploymentTime(latest.createdAt)}</dd>
              </div>
              <div className="col-span-2 border-t pt-2.5">
                <dt className="text-muted">Revision</dt>
                <dd className="mt-0.5 break-all font-mono text-[11px] text-foreground">{latest.revision}</dd>
              </div>
            </dl>

            {latest.status === 'failed' && (
              <p className="text-xs leading-5 text-muted">
                Validation covers all workspaces. <Link className="font-medium text-foreground underline" to="/proxy-hosts">Review proxy hosts</Link> to fix or disable the affected route.
              </p>
            )}
            {latest.errorMessage && (
              <Alert variant="destructive" className="p-3 text-xs leading-5">
                {latest.errorMessage}
              </Alert>
            )}
          </div>
        ) : (
          <p className="text-sm leading-6 text-muted">
            No revision applied yet. Saving a proxy host creates and validates the first revision automatically.
          </p>
        )}

        {error && (
          <p className="mt-3 text-xs text-danger" role="alert">
            {error instanceof APIError ? error.message : 'Configuration retry failed'}
          </p>
        )}
        {latest?.status === 'failed' && (
          <Button className="mt-4 w-full" disabled={!agentOnline || !canDeploy || pending} onClick={onRetry} variant="primary">
            {pending ? <Spinner aria-hidden="true" /> : <RefreshCw className="size-4" />}
            {pending ? 'Retrying…' : 'Retry all workspaces'}
          </Button>
        )}
        {latest?.status === 'retrying' && (
          <p className="mt-3 text-xs leading-5 text-muted">
            Retrying automatically while the last valid revision stays active.
          </p>
        )}
        {latest?.status === 'failed' && !agentOnline && (
          <p className="mt-2 text-center text-[11px] text-muted">Gateway agent must be online before retrying.</p>
        )}
        {latest?.status === 'failed' && !canDeploy && (
          <p className="mt-2 text-center text-[11px] text-muted">Your role cannot retry gateway configuration.</p>
        )}

        {recent.length > 0 && (
          <div className="mt-5 border-t pt-4">
            <p className="text-xs font-medium text-muted">Recent revisions</p>
            <ul className="mt-2.5 divide-y text-xs">
              {recent.map((item) => (
                <li className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0" key={item.id}>
                  <div className="min-w-0">
                    <p className="truncate font-medium">
                      <span className="font-mono text-muted tabular-nums">#{item.generation}</span>{' '}
                      {triggerLabels[item.trigger ?? ''] || 'Revision'}
                      {item.domain ? ` (${item.domain})` : ''}
                    </p>
                    <p className="mt-0.5 text-[11px] text-muted tabular-nums">{formatDeploymentTime(item.createdAt)}</p>
                  </div>
                  <DeploymentBadge status={item.status} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Card>
  )
}

function DeploymentBadge({ status }: { status: Deployment['status'] }) {
  const tone = status === 'succeeded' ? 'success' : status === 'failed' ? 'danger' : 'warning'
  const Icon = status === 'succeeded' ? CheckCircle2 : status === 'failed' ? XCircle : Clock3
  return <Badge tone={tone}><Icon className="mr-0.5 size-3" /> {status.replace('_', ' ')}</Badge>
}

function formatDeploymentTime(value: string) {
  return new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Jakarta',
  }).format(new Date(value))
}
