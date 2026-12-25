import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useWorkspace } from '../lib/workspace'
import { Link } from '@tanstack/react-router'
import { Activity, ChevronDown, HeartPulse, Lock, Network, Pencil, Plus, Search, Server, SlidersHorizontal, Trash2, X } from 'lucide-react'
import { useMemo, useState, type FormEvent, type ReactNode } from 'react'

import {
  APIError,
  createProxyHost,
  deleteProxyHost,
  getDeployments,
  getHostRequests,
  getOperations,
  getProxyHost,
  getProxyHosts,
  requestAutomaticCertificate,
  rollbackProxyHost,
  testProxyHostConnection,
  updateProxyHost,
  type Application,
  type CreateProxyHostInput,
  type CreateProxyHostResult,
  type Deployment,
  type OperationsHostHealth,
  type ProxyHost,
  type ProxyHostDetail,
  type ProxyHostList,
  type UpdateProxyHostInput,
  type UpstreamHealthCheck,
  type UpstreamInput,
} from '../api/client'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogTitle,
} from '../components/ui/alert-dialog'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog'
import { Input } from '../components/ui/input'
import { Alert } from '../components/ui/alert'
import { Checkbox } from '../components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../components/ui/collapsible'
import { Empty } from '../components/ui/empty'
import { Label } from '../components/ui/label'
import { IndeterminateProgress } from '../components/ui/progress'
import { Select, SelectItem } from '../components/ui/select'
import { Skeleton } from '../components/ui/skeleton'
import { Spinner } from '../components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table'
import { Tooltip, TooltipProvider } from '../components/ui/tooltip'
import { Textarea } from '../components/ui/textarea'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { buttonVariants } from '../components/ui/button-variants'
import { Card } from '../components/ui/card'
import { buildUpstreamURL, certificateForNewHost, type CertificateOptions, isIPLiteralURL, isIPv6Literal, mergeSavedHost, parseUpstreamURL, splitEntries } from '../lib/proxy-host-form'
import { cn } from '../lib/utils'
import { HealthCheckResult, HostHistoryPanel } from './proxy-host-panels'

const defaultBackend = (): UpstreamInput => ({
  url: '',
  weight: 1,
  maxFails: 3,
  failAfterSeconds: 10,
  backup: false,
})

const pendingDeploymentStatuses = new Set(['queued', 'validating', 'applying', 'retrying'])

type HostFormInput = CreateProxyHostInput & { enabled: boolean }
type LastAction =
  | { kind: 'save'; result: CreateProxyHostResult; ssl?: 'skipped' | 'configured' }
  | { kind: 'delete'; domain: string; deployment: Deployment }

export function ProxyHostsPage() {
  const [creating, setCreating] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<ProxyHost | ProxyHostDetail | null>(null)
  const [editingHostID, setEditingHostID] = useState('')
  const [lastAction, setLastAction] = useState<LastAction | null>(null)
  const [search, setSearch] = useState('')
  const queryClient = useQueryClient()
  const { user, applications, workspaceId, showGateway, scopeKey } = useWorkspace()
  const [creator, setCreator] = useState('all')
  const hostsKey = ['proxy-hosts', scopeKey]
  const deploymentsQuery = useQuery({
    queryKey: ['deployments', user.id],
    queryFn: getDeployments,
    enabled: showGateway,
    retry: false,
    refetchInterval: (query) => {
      if (query.state.error) {
        return false
      }
      const deployments = query.state.data
      if (!deployments) {
        return false
      }
      const latestStatus = deployments[0]?.status
      if (latestStatus === 'failed') return 15000
      return latestStatus && pendingDeploymentStatuses.has(latestStatus) ? 3000 : false
    },
  })
  const hostsQuery = useQuery({
    queryKey: hostsKey,
    queryFn: () => getProxyHosts(workspaceId),
    refetchInterval: (query) => {
      if (query.state.data?.proxyHosts.some((host) => ['pending', 'applying', 'retrying'].includes(host.configurationStatus))) {
        return 3000
      }
      if (query.state.data?.pendingRemovals?.length || query.state.data?.proxyHosts.some((host) => host.configurationStatus === 'failed')) return 15000
      const latestStatus = deploymentsQuery.data?.[0]?.status
      return latestStatus && pendingDeploymentStatuses.has(latestStatus) ? 3000 : false
    },
  })
  const hostRows = hostsQuery.data?.proxyHosts
  const removals = hostsQuery.data?.pendingRemovals ?? []
  const operationsQuery = useQuery({
    queryKey: ['operations', scopeKey],
    queryFn: () => getOperations(workspaceId),
    retry: false,
  })
  const healthByHostId = useMemo(
    () => new Map<string, OperationsHostHealth>((operationsQuery.data?.hosts ?? []).map((item) => [item.id, item.health])),
    [operationsQuery.data],
  )
  const detailQuery = useQuery({
    queryKey: ['proxy-host', editingHostID, scopeKey],
    queryFn: () => getProxyHost(editingHostID, workspaceId),
    enabled: editingHostID !== '',
    gcTime: 0,
  })

  function saved(result: CreateProxyHostResult, access?: CreateProxyHostInput['access'], ssl?: 'skipped' | 'configured', created = false) {
    setCreating(false)
    setEditingHostID('')
    setSearch('')
    setCreator('all')
    setLastAction({ kind: 'save', result, ssl })
    const host = result.proxyHost
    queryClient.setQueryData<ProxyHostList>(hostsKey, (data) => {
      const hosts = data?.proxyHosts ?? []
      const previous = hosts.find((item) => item.id === host.id)
      const proxyHosts = mergeSavedHost(hosts, {
        ...host,
        createdBy: previous?.createdBy ?? (created ? user.displayName : ''),
        createdById: previous?.createdById ?? (created ? user.id : ''),
        lastModifiedBy: user.displayName,
      }, access)
      return { proxyHosts, pendingRemovals: data?.pendingRemovals ?? [] }
    })
    void invalidateGatewayQueries(queryClient)
    window.scrollTo(0, 0)
  }

  const updateMutation = useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateProxyHostInput }) => updateProxyHost(id, input),
    onSuccess: (result, { input }) => saved(result, input.access),
  })
  const rollbackMutation = useMutation({
    mutationFn: ({ id, generation, version }: { id: string; generation: number; version: number }) =>
      rollbackProxyHost(id, { generation, version }),
    onSuccess: (result) => saved(result),
  })
  const certificateMutation = useMutation({
    mutationFn: ({ id, email, version, redirectHttp }: CertificateOptions & { id: string; version: number }) =>
      requestAutomaticCertificate(id, email, version, redirectHttp),
    onSuccess: (result) => saved(result, undefined, 'configured'),
    onError: async (_error, variables) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['proxy-hosts'] }),
        queryClient.invalidateQueries({ queryKey: ['proxy-host', variables.id] }),
      ])
    },
  })
  const createMutation = useMutation({
    mutationFn: ({ input }: { input: CreateProxyHostInput; ssl?: CertificateOptions }) => createProxyHost(input),
    onSuccess: (result, { input, ssl }) => {
      const request = certificateForNewHost(result.proxyHost, result.deployment.status, ssl)
      saved(result, input.access, ssl && !request ? 'skipped' : undefined, true)
      if (!request) return
      certificateMutation.mutate(request, {
        // A failed issuance can bump the host version. Reopen with fresh data for a certificate-only retry.
        onError: () => setEditingHostID(request.id),
      })
    },
  })
  const deleteMutation = useMutation({
    mutationFn: ({ id, version }: { id: string; version: number; domain: string }) => deleteProxyHost(id, version),
    onSuccess: (deployment, variables) => {
      setDeleteTarget(null)
      setEditingHostID('')
      setLastAction({ kind: 'delete', domain: variables.domain, deployment })
      queryClient.setQueryData<ProxyHostList>(hostsKey, (data) => data && {
        ...data, proxyHosts: data.proxyHosts.filter((host) => host.id !== variables.id),
      })
      void invalidateGatewayQueries(queryClient)
      window.scrollTo(0, 0)
    },
  })

  function resetMutations() {
    createMutation.reset()
    updateMutation.reset()
    rollbackMutation.reset()
    deleteMutation.reset()
    certificateMutation.reset()
  }

  function closeForms() {
    setCreating(false)
    setEditingHostID('')
    resetMutations()
  }

  const busy = certificateMutation.isPending ? 'Requesting certificate'
    : rollbackMutation.isPending ? 'Rolling back host'
    : deleteMutation.isPending ? 'Deleting host'
    : createMutation.isPending || updateMutation.isPending ? 'Saving host' : ''

  const creators = new Map((hostRows ?? []).map((host) => [host.createdById || 'unknown', host.createdBy || 'Unknown']))
  const nameCounts = new Map<string, number>()
  for (const name of creators.values()) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1)
  const hosts = useMemo(() => {
    const query = search.trim().toLowerCase()
    const rows = (hostRows ?? []).filter((host) => creator === 'all' || (host.createdById || 'unknown') === creator)
    const recent = lastAction?.kind === 'save' ? lastAction.result.proxyHost.id : null
    const ordered = recent ? rows.toSorted((a, b) => Number(b.id === recent) - Number(a.id === recent)) : rows
    if (!query) return ordered
    return ordered.filter((host) =>
      [host.name, host.primaryDomain, host.upstreamUrl, host.application, host.createdBy ?? ''].some((value) => value.toLowerCase().includes(query)),
    )
  }, [hostRows, search, lastAction, creator])

  const latestDeployment = showGateway ? deploymentsQuery.data?.[0] : undefined
  const anyHostShowingIssue = hostRows?.some((host) => ['failed', 'retrying'].includes(host.configurationStatus)) ?? false
  const showFallbackGatewayBanner = !lastAction && latestDeployment && ['failed', 'retrying'].includes(latestDeployment.status) && !anyHostShowingIssue

  return (
    <div className="page-enter space-y-5">
      <section className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-3xl font-semibold tracking-[-0.04em]">Proxy hosts</h2>
          <p className="mt-1 text-sm text-muted">Route public domains to services on your network.</p>
        </div>
        <Button disabled={!applications.some((app) => app.canPublish)} onClick={() => { resetMutations(); setCreating(true) }} variant="primary">
          <Plus className="size-4" /> Add proxy host
        </Button>
      </section>

      {applications.some((app) => app.canWrite) && !applications.some((app) => app.canPublish) && (
        <Alert>Publishing is blocked. {user?.platformAdmin ? 'Choose Unrestricted or complete the allowlists in Access → Workspaces → Restrictions.' : 'Ask a platform administrator to configure workspace restrictions.'}</Alert>
      )}

      {removals.length > 0 && (
        <Alert className="border-amber-500/40 wrap-anywhere" role="alert">
          <p className="font-semibold">Removal pending on the gateway</p>
          <p className="mt-1 text-sm">The last confirmed NGINX configuration still includes {removals.join(', ')}.</p>
          {showGateway ? <Link className="text-sm underline" to="/">Check gateway status</Link>
            : <p className="text-sm">Ask a platform administrator to check the gateway if this persists.</p>}
        </Alert>
      )}
      {lastAction && (
        <ActionBanner
          action={lastAction}
          onDismiss={() => setLastAction(null)}
          onEdit={(id) => { resetMutations(); setEditingHostID(id) }}
          applications={applications}
          deployments={showGateway ? deploymentsQuery.data : undefined}
          hosts={hostRows}
        />
      )}
      {showFallbackGatewayBanner && latestDeployment && (
        <GatewayDeploymentBanner deployment={latestDeployment} />
      )}

      {(creating || editingHostID || certificateMutation.isPending) && (
        <HostDialog creating={!editingHostID} busy={busy} onCancel={closeForms}>
          {certificateMutation.isPending && !editingHostID ? (
            <p className="flex items-center gap-2 p-6 text-sm" role="status">
              <Spinner aria-hidden="true" /> Host saved. Requesting a Let’s Encrypt certificate…
            </p>
          ) : editingHostID && detailQuery.isPending ? (
            <p className="flex items-center gap-2 p-6 text-sm text-muted" role="status"><Spinner aria-hidden="true" /> Loading settings…</p>
          ) : editingHostID && detailQuery.isError ? (
            <Alert className="p-6 text-sm text-danger">Unable to load settings. Close and try again.</Alert>
          ) : creating ? (
            <HostForm
              applications={applications}
              busy={busy}
              error={createMutation.error}
              onCancel={closeForms}
              accountEmail={user?.email}
              onSubmit={({ enabled: _enabled, ...input }, ssl) => createMutation.mutate({ input, ssl })}
            />
          ) : detailQuery.data && (
            <HostForm
              applications={applications}
              busy={busy}
              error={updateMutation.error}
              certificateError={certificateMutation.error}
              previousRequest={certificateMutation.variables}
              host={detailQuery.data}
              checkedAt={detailQuery.dataUpdatedAt}
              key={`${detailQuery.data.id}-${detailQuery.data.version}`}
              onCancel={closeForms}
              onCertificate={(email, redirectHttp) => {
                resetMutations()
                certificateMutation.mutate({
                  id: detailQuery.data.id,
                  email,
                  version: detailQuery.data.version,
                  redirectHttp,
                })
              }}
              onDelete={() => setDeleteTarget(detailQuery.data)}
              onSubmit={({ applicationId: _applicationId, ...input }) => {
                resetMutations()
                updateMutation.mutate({
                  id: detailQuery.data.id,
                  input: { ...input, version: detailQuery.data.version },
                })
              }}
            />
          )}
          {editingHostID && detailQuery.data && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t bg-background/40 px-5 py-3 text-xs">
                <span className="text-muted">Monitor uptime, expiry, and diagnostics in Operations.</span>
                <div className="flex flex-wrap gap-2">
                  <Link
                    className={buttonVariants({ variant: 'ghost', size: 'sm' })}
                    search={{ tab: 'health', host: detailQuery.data.id }}
                    to="/operations"
                  >
                    <HeartPulse className="size-3.5" /> Health
                  </Link>
                  <Link
                    className={buttonVariants({ variant: 'ghost', size: 'sm' })}
                    search={{ tab: 'diagnostics', host: detailQuery.data.id }}
                    to="/operations"
                  >
                    <Activity className="size-3.5" /> Diagnostics
                  </Link>
                </div>
              </div>
              <HostHistoryPanel
                canWrite={Boolean(applications.find((app) => app.id === detailQuery.data.applicationId)?.canWrite)}
                host={detailQuery.data}
                key={`history-${editingHostID}-${detailQuery.data.version}`}
                onResetRollbackError={() => rollbackMutation.reset()}
                onRollback={(generation) => {
                  resetMutations()
                  rollbackMutation.mutate({
                    id: detailQuery.data.id,
                    generation,
                    version: detailQuery.data.version,
                  })
                }}
                rollbackError={rollbackMutation.error}
                rollingBack={rollbackMutation.isPending}
              />
            </>
          )}
          {editingHostID && detailQuery.data && user?.platformAdmin && (
            <RequestLog key={editingHostID} id={editingHostID} />
          )}
        </HostDialog>
      )}

      {deleteTarget && (
        <AlertDialog open onOpenChange={(open) => {
          if (!open && !deleteMutation.isPending) {
            deleteMutation.reset()
            setDeleteTarget(null)
          }
        }}>
          <AlertDialogContent>
            <AlertDialogTitle className="text-lg font-semibold tracking-tight">Delete proxy host?</AlertDialogTitle>
            <AlertDialogDescription className="text-sm leading-6 text-muted wrap-anywhere">
              NGINX will stop routing traffic for <strong className="text-foreground">{deleteTarget.primaryDomain}</strong> and any aliases
              once the new configuration is applied. The backend service will keep running.
            </AlertDialogDescription>
            {deleteMutation.error && (
              <Alert className="text-danger">
                {deleteMutation.error instanceof APIError ? deleteMutation.error.message : 'Could not confirm deletion. Refresh the host list before retrying.'}
              </Alert>
            )}
            <div className="mt-1 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <AlertDialogCancel asChild><Button disabled={deleteMutation.isPending}>Cancel</Button></AlertDialogCancel>
              <Button
                variant="destructive"
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate({
                  id: deleteTarget.id,
                  version: deleteTarget.version,
                  domain: deleteTarget.primaryDomain,
                })}
              >
                {deleteMutation.isPending ? <Spinner aria-hidden="true" /> : <Trash2 className="size-4" />}
                {deleteMutation.isPending ? 'Deleting…' : 'Delete host'}
              </Button>
            </div>
          </AlertDialogContent>
        </AlertDialog>
      )}

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b px-5 py-2.5">
          <div className="flex min-w-44 flex-1 items-center gap-2.5 rounded-md px-1 focus-within:ring-2 focus-within:ring-accent/30">
            <Search className="size-4 shrink-0 text-muted" />
            <Input
              aria-label="Search proxy hosts"
              className="h-8 flex-1 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search domains, backends, workspaces…"
              value={search}
            />
            {search && <Button aria-label="Clear search" className="size-6 px-0" variant="ghost" onClick={() => setSearch('')}><X className="size-4" /></Button>}
          </div>
          {user.platformAdmin && (creators.size > 1 || creator !== 'all') && (
            <Select label="Filter by creator" className="max-sm:order-last sm:w-48" value={creator} onValueChange={setCreator}>
              <SelectItem value="all">All creators</SelectItem>
              {Array.from(creators, ([id, name]) => <SelectItem key={id} value={id}>
                {name}{id !== 'unknown' && (nameCounts.get(name) ?? 0) > 1 ? ' · ' + id.slice(0, 8) : ''}
              </SelectItem>)}
            </Select>
          )}
          {hostsQuery.data && <span className="text-xs font-medium text-muted tabular-nums">{hosts.length} {hosts.length === 1 ? 'host' : 'hosts'}</span>}
        </div>
        {hostsQuery.isRefetchError && hostsQuery.data && <Alert className="p-4 text-sm text-danger">Couldn’t refresh hosts. Showing the last known settings. <Button variant="link" onClick={() => void hostsQuery.refetch()}>Retry</Button></Alert>}
        {hostsQuery.isPending ? (
          <div role="status" className="space-y-4 p-5">
            <span className="sr-only">Loading hosts…</span>
            {[1, 2, 3].map((row) => <Skeleton key={row} className="h-12" />)}
          </div>
        ) : hostsQuery.isError && !hostsQuery.data ? (
          <Alert className="border-0 text-danger">Unable to load proxy hosts. <Button variant="link" onClick={() => void hostsQuery.refetch()}>Retry</Button></Alert>
        ) : hosts.length ? (
          <TooltipProvider delayDuration={350}>
            <Table aria-label="Proxy hosts" className="table-fixed max-md:block">
              <TableHeader className="bg-background/60 max-md:sr-only">
                <TableRow>
                  <TableHead className="pl-5">Public domain / Workspace</TableHead>
                  <TableHead className="hidden w-[20%] xl:table-cell">Created by / Last modified by</TableHead>
                  <TableHead className="w-[24%]">Backend</TableHead>
                  <TableHead className="w-36">SSL &amp; rules</TableHead>
                  <TableHead className="w-24">Gateway</TableHead>
                  <TableHead className="w-28"><span className="sr-only">Actions</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="max-md:block">
                {hosts.map((host) => (
                  <TableRow key={host.id} className="max-md:grid max-md:grid-cols-[1fr_auto] max-md:items-center max-md:gap-y-2 max-md:p-3 max-md:[&_td]:py-0">
                    <TableCell className={host.enabled ? 'md:pl-5' : 'opacity-65 md:pl-5'}>
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-semibold">{host.primaryDomain}</p>
                        {!host.enabled && host.configurationStatus !== 'active' && <Badge tone="warning">disabled</Badge>}
                      </div>
                      <p className="mt-1 text-xs text-muted">
                        {host.name !== host.primaryDomain ? `${host.name} · ` : ''}{host.application}
                      </p>
                      <Collapsible className="mt-1 xl:hidden">
                        <CollapsibleTrigger asChild>
                          <Button className="group h-auto gap-1 px-0 py-0.5 text-xs font-medium text-muted hover:bg-transparent hover:text-foreground" type="button" variant="ghost">
                            Host details
                            <ChevronDown className="size-3 transition-transform group-data-[state=open]:rotate-180" />
                          </Button>
                        </CollapsibleTrigger>
                        <CollapsibleContent className="mt-1 space-y-0.5 text-xs text-muted">
                          <p>Created by {host.createdBy || 'Unknown'}</p>
                          <p>Last modified by {host.lastModifiedBy || 'Unknown'}</p>
                        </CollapsibleContent>
                      </Collapsible>
                    </TableCell>
                    <TableCell className="hidden xl:table-cell">
                      <p>{host.createdBy || 'Unknown'}</p>
                      <p className="mt-1 text-xs text-muted">{host.lastModifiedBy || 'Unknown'}</p>
                    </TableCell>
                    <TableCell className="max-md:col-span-full">
                      <p className="font-mono text-xs">{host.upstreamUrl}</p>
                      {host.upstreamCount > 1 && <p className="mt-1 text-xs text-muted">{host.upstreamCount} backends · {host.loadBalancing.replace('_', ' ')}</p>}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="flex items-center gap-1.5 text-xs text-muted">
                          {host.tlsMode !== 'off' && <Lock className="size-3.5" />}
                          <span className="md:hidden">SSL</span>
                          {host.tlsMode === 'off' ? 'Off' : host.tlsMode === 'automatic' ? 'Automatic' : host.tlsMode}
                          {host.tlsStatus === 'failed' && <Badge tone="danger">SSL request failed</Badge>}
                          {host.tlsStatus === 'pending' && <Badge tone="warning">SSL pending</Badge>}
                        </span>
                        {host.accessRestricted && (
                          <Tooltip content="Check deployment status to confirm enforcement">
                            <Badge tabIndex={0}>IP rules</Badge>
                          </Tooltip>
                        )}
                        {host.wafMode !== 'off' && <Badge tone="success">WAF {host.wafMode}</Badge>}
                        {host.rateLimitEnabled && <Badge tone="success">Rate limit</Badge>}
                      </div>
                    </TableCell>
                    <TableCell className="max-md:text-right">
                      <div className="flex flex-wrap items-center gap-1.5 max-md:justify-end">
                        <ConfigurationBadge host={host} />
                        {(() => {
                          const health = healthByHostId.get(host.id)
                          if (!health || health.status === 'unknown' || health.status === 'disabled') return null
                          const tone = health.status === 'online' ? 'success' : health.status === 'degraded' ? 'warning' : 'danger'
                          return (
                            <Link
                              aria-label={`Open health monitor for ${host.primaryDomain}`}
                              search={{ tab: 'health', host: host.id }}
                              to="/operations"
                            >
                              <Badge className="capitalize" tone={tone}>{health.status}</Badge>
                            </Link>
                          )
                        })()}
                      </div>
                    </TableCell>
                    <TableCell className="text-right max-md:col-start-2 max-md:row-start-1 md:pr-5">
                      <div className="flex justify-end gap-1">
                        <Tooltip content="Open in Operations">
                          <Link
                            aria-label={`Operations for ${host.primaryDomain}`}
                            className={buttonVariants({ variant: 'ghost', size: 'icon' })}
                            search={{ tab: 'health', host: host.id }}
                            to="/operations"
                          >
                            <HeartPulse className="size-4" />
                          </Link>
                        </Tooltip>
                        {host.canWrite && (
                          <>
                            <Tooltip content="Edit host">
                              <Button
                                aria-label={`Edit ${host.primaryDomain}`}
                                onClick={() => { resetMutations(); setEditingHostID(host.id) }}
                                size="icon"
                                variant="ghost"
                              >
                                <Pencil className="size-4" />
                              </Button>
                            </Tooltip>
                            {applications.some((app) => app.id === host.applicationId && app.canDelete) && (
                              <Tooltip content="Delete host">
                                <Button
                                  aria-label={`Delete ${host.primaryDomain}`}
                                  className="text-danger hover:bg-danger/10 hover:text-danger"
                                  onClick={() => setDeleteTarget(host)}
                                  size="icon"
                                  variant="ghost"
                                >
                                  <Trash2 className="size-4" />
                                </Button>
                              </Tooltip>
                            )}
                          </>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TooltipProvider>
        ) : search.trim() || creator !== 'all' ? (
          <Empty className="text-sm">
            <p>No hosts match your search.</p>
            <Button onClick={() => { setSearch(''); setCreator('all') }}>Clear filters</Button>
          </Empty>
        ) : (
          <EmptyHosts />
        )}
      </Card>
    </div>
  )
}

function HostDialog({ creating, busy, onCancel, children }: {
  creating: boolean
  busy: string
  onCancel: () => void
  children: ReactNode
}) {
  const [opener] = useState(() => document.activeElement)
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onCancel() }}>
      <DialogContent
        className="max-w-2xl max-sm:max-h-dvh max-sm:w-full max-sm:rounded-none"
        onInteractOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (opener instanceof HTMLElement) opener.focus({ preventScroll: true })
        }}
      >
        <header className="sticky top-0 z-10 flex items-center justify-between border-b bg-surface px-5 py-4">
          <div>
            <DialogTitle className="text-lg font-semibold tracking-tight">{creating ? 'Add proxy host' : 'Edit proxy host'}</DialogTitle>
            <DialogDescription className="text-sm text-muted">
              {creating ? 'Connect a public domain to an internal service.' : 'Manage routing, HTTPS and access rules.'}
            </DialogDescription>
          </div>
          <Button aria-label="Close editor" disabled={Boolean(busy)} size="icon" variant="ghost" onClick={onCancel}><X className="size-4" /></Button>
          {busy && <IndeterminateProgress className="absolute inset-x-0 bottom-0" aria-label={busy} />}
        </header>
        {children}
      </DialogContent>
    </Dialog>
  )
}

function RequestLog({ id }: { id: string }) {
  const [errorsOnly, setErrorsOnly] = useState(false)
  const { workspaceId, scopeKey } = useWorkspace()
  const log = useQuery({
    queryKey: ['host-requests', id, scopeKey],
    queryFn: () => getHostRequests(id, workspaceId),
    enabled: false,
    retry: false,
    gcTime: 0,
  })
  const rows = log.data?.entries?.filter((entry) => !errorsOnly || entry.status >= 400)
  return (
    <Card className="space-y-3 rounded-none border-x-0 border-b-0 p-5 shadow-none">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="mr-auto text-sm font-bold">Recent requests</h3>
        {log.data?.enabled && (
          <Label className="flex items-center gap-2 text-xs">
            <Checkbox checked={errorsOnly} onCheckedChange={(checked) => setErrorsOnly(checked === true)} />
            HTTP errors only
          </Label>
        )}
        <Button disabled={log.isFetching} onClick={() => void log.refetch()}>
          {log.isFetching ? 'Loading…' : log.data ? 'Refresh' : 'Load requests'}
        </Button>
      </div>
      {log.isError ? <Alert className="text-sm text-danger">Cannot read the gateway log.</Alert>
        : log.data && !log.data.enabled ? <p className="text-sm text-muted">Request logging is disabled on this gateway.</p>
          : rows && (rows.length ? (
            <div className="max-h-72 overflow-auto">
              <Table className="min-w-[36rem] text-left font-mono text-xs">
                <caption className="caption-top pb-2 text-left text-muted">Up to 50 entries from the last 128 KiB of the gateway log</caption>
                <TableHeader><TableRow>{['Time', 'Host', 'Method', 'Status', 'Duration'].map((label) => <TableHead className="pr-4" key={label}>{label}</TableHead>)}</TableRow></TableHeader>
                <TableBody>{rows.map((entry, index) => (
                  <TableRow key={index} className="border-t tabular-nums">
                    <TableCell className="whitespace-nowrap py-2 pr-4">{new Date(entry.time).toLocaleString()}</TableCell>
                    <TableCell className="pr-4">{entry.host}</TableCell>
                    <TableCell className="pr-4">{entry.method}</TableCell>
                    <TableCell className={entry.status >= 400 ? 'text-danger' : ''}>{entry.status}</TableCell>
                    <TableCell>{Math.round(entry.seconds * 1000)} ms</TableCell>
                  </TableRow>
                ))}</TableBody>
              </Table>
            </div>
          ) : <p className="text-sm text-muted">No matching requests in the latest log sample.</p>)}
    </Card>
  )
}

function HostForm({
  applications,
  busy,
  error,
  host,
  checkedAt = 0,
  accountEmail,
  previousRequest,
  certificateError,
  onCancel,
  onCertificate,
  onDelete,
  onSubmit,
}: {
  applications: Application[]
  busy: string
  error: Error | null
  host?: ProxyHostDetail
  checkedAt?: number
  accountEmail?: string
  previousRequest?: CertificateOptions
  certificateError?: Error | null
  onCancel: () => void
  onCertificate?: (email: string, redirectHttp: boolean) => void
  onDelete?: () => void
  onSubmit: (input: HostFormInput, ssl?: CertificateOptions) => void
}) {
  const disabled = Boolean(busy)
  const writableApps = useMemo(() => applications.filter((application) => application.canPublish), [applications])
  const [selectedApp, setSelectedApp] = useState(() => (writableApps.length === 1 ? writableApps[0].id : ''))
  const { workspaceId } = useWorkspace()
  const applicationId = host?.applicationId ?? (workspaceId || selectedApp)
  const workspace = applications.find((app) => app.id === applicationId)
  const canManageSecurity = workspace?.canManageSecurity
  const canRequestSSL = canManageSecurity && workspace?.allowSSL
  const originalAllow = host?.access.allowedCidrs?.join('\n') ?? ''
  const originalDeny = host?.access.deniedCidrs?.join('\n') ?? ''
  const [allow, setAllow] = useState(originalAllow)
  const [deny, setDeny] = useState(originalDeny)
  const accessChanged = allow !== originalAllow || deny !== originalDeny
  const initialDestination = parseUpstreamURL(host?.upstreams[0]?.url)

  const [primaryDomain, setPrimaryDomain] = useState(host?.primaryDomain ?? '')
  const [scheme, setScheme] = useState<'http' | 'https'>(initialDestination.scheme)
  const [destHost, setDestHost] = useState(initialDestination.host)
  const [destPort, setDestPort] = useState(initialDestination.port)
  const [confirmation, setConfirmation] = useState<HostFormInput | null>(null)
  const [localError, setLocalError] = useState('')
  const [backends, setBackends] = useState<UpstreamInput[]>(host?.upstreams.length ? host.upstreams : [defaultBackend()])
  const [rateLimitEnabled, setRateLimitEnabled] = useState(host?.rateLimit.enabled ?? false)
  const [wafMode, setWafMode] = useState<'off' | 'detect' | 'block'>(host?.waf.mode ?? 'off')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [hostEdited, setHostEdited] = useState(false)
  const [enableSSL, setEnableSSL] = useState(false)
  const [certEmail, setCertEmail] = useState(previousRequest?.email ?? host?.tls.email ?? accountEmail ?? '')
  const [redirectHTTP, setRedirectHTTP] = useState(previousRequest?.redirectHttp ?? (host?.tls.mode === 'automatic' ? host.tls.redirectHttp : true))
  const [testResults, setTestResults] = useState<Record<number, { url: string; check?: UpstreamHealthCheck; error?: string }>>({})
  const [testingIndex, setTestingIndex] = useState<number | null>(null)

  const testConnectionMutation = useMutation({
    mutationFn: ({ url }: { index: number; url: string }) =>
      testProxyHostConnection({ applicationId, primaryDomain: primaryDomain.trim(), url }),
    onMutate: ({ index }) => {
      setTestingIndex(index)
    },
    onSuccess: (data, { index, url }) => {
      const check = data.checks[0]
      setTestResults((current) => ({
        ...current,
        [index]: check ? { url, check } : { url, error: 'No check result returned.' },
      }))
    },
    onError: (err, { index, url }) => {
      setTestResults((current) => ({
        ...current,
        [index]: { url, error: err instanceof APIError ? err.message : 'Connection test failed.' },
      }))
    },
    onSettled: () => {
      setTestingIndex(null)
    },
  })

  const certificateMessage = certificateError instanceof APIError ? certificateError.message : host?.tls.error
  const certificate = host?.certificateInfo
  const certificateProblem = host?.tls.mode === 'automatic' && host.tls.ready && (
    !certificate ? 'unverified' : !certificate.exists ? 'missing' :
      certificate.expiresAt && Date.parse(certificate.expiresAt) <= checkedAt ? 'expired' : null
  )
  const primaryBackendURL = buildUpstreamURL(scheme, destHost, destPort)
  const canWriteHost = Boolean(workspace?.canWrite)
  const primaryIsIPLiteral = isIPLiteralURL(primaryBackendURL)
  const canTestPrimary = Boolean(canWriteHost && applicationId && primaryDomain.trim() && primaryIsIPLiteral && !disabled)
  const primaryTest = testResults[0]?.url === primaryBackendURL ? testResults[0] : undefined
  const hasDomain = primaryDomain.trim().length > 0
  const sslReady = Boolean(canRequestSSL && hasDomain)
  const autoTLSLocked = Boolean(host && host.tls.mode === 'automatic' && host.tls.ready)
  const advancedSummary = useMemo(() => {
    const items: string[] = []
    if (host && !host.enabled) items.push('Disabled')
    if (backends.length > 1) items.push(`${backends.length} backends`)
    if (allow.trim() || deny.trim()) items.push('IP rules')
    if (rateLimitEnabled) items.push('Rate limit')
    if (wafMode !== 'off') items.push(`WAF ${wafMode}`)
    return items.join(' · ')
  }, [allow, deny, backends.length, host, rateLimitEnabled, wafMode])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (disabled || noWritableApps || (!host && !workspace?.canPublish)) return
    const cleanHost = destHost.trim().replace(/^\[|\]$/g, '')
    if (cleanHost.includes(':') && !isIPv6Literal(cleanHost)) {
      setLocalError('Enter a hostname or IP without a port in the destination field; put the port in the Port field.')
      return
    }
    if (accessChanged && !canManageSecurity) {
      setLocalError('Select a workspace where you can manage IP rules or reset the rules.')
      return
    }
    const allowedCidrs = splitEntries(allow)
    const deniedCidrs = splitEntries(deny)
    if ((allow.trim() && !allowedCidrs.length) || (deny.trim() && !deniedCidrs.length)) {
      setLocalError('Enter an IP or CIDR, or leave the field blank.')
      return
    }
    setLocalError('')
    const form = new FormData(event.currentTarget)
    const normalizedPrimary = primaryDomain.trim()
    const displayName = String(form.get('name') ?? '').trim() || normalizedPrimary
    const updatedBackends = backends.map((backend, index) => (
      index === 0 ? { ...backend, url: primaryBackendURL } : backend
    ))

    const input: HostFormInput = {
      applicationId,
      access: accessChanged ? { allowedCidrs, deniedCidrs } : undefined,
      enabled: host ? form.get('enabled') === 'on' : true,
      name: displayName,
      primaryDomain: normalizedPrimary,
      domainAliases: splitEntries(String(form.get('domainAliases') ?? '')),
      upstreams: updatedBackends,
      loadBalancing: String(form.get('loadBalancing') ?? host?.loadBalancing ?? 'round_robin') as CreateProxyHostInput['loadBalancing'],
      rateLimit: {
        enabled: rateLimitEnabled,
        requests: Number(form.get('rateRequests') ?? host?.rateLimit.requests ?? 60),
        periodSeconds: Number(form.get('ratePeriod') ?? host?.rateLimit.periodSeconds ?? 60) as 1 | 60,
        burst: Number(form.get('rateBurst') ?? host?.rateLimit.burst ?? 20),
        rejectStatus: host?.rateLimit.rejectStatus || 429,
        noDelay: host?.rateLimit.noDelay ?? true,
      },
      waf: {
        mode: wafMode,
        paranoiaLevel: Number(form.get('wafParanoia') ?? host?.waf.paranoiaLevel ?? 1),
        excludedRuleIds: host?.waf.excludedRuleIds,
      },
      securityHeaders: canManageSecurity ? form.get('securityHeaders') === 'on' : host?.securityHeaders ?? true,
      maxBodySizeMb: Number(form.get('maxBodySizeMb') ?? host?.maxBodySizeMb ?? 10),
    }
    if (accessChanged && originalAllow && !allowedCidrs.length) {
      setConfirmation(input)
    } else {
      const ssl = !host && enableSSL && sslReady ? { email: certEmail.trim(), redirectHttp: redirectHTTP } : undefined
      if (ssl && input.domainAliases.length >= 20) {
        setLocalError('A certificate can cover up to 20 domains including the primary domain.')
        return
      }
      onSubmit(input, ssl)
    }
  }

  function updateBackend(index: number, patch: Partial<UpstreamInput>) {
    setBackends((current) => current.map((backend, backendIndex) => backendIndex === index ? { ...backend, ...patch } : backend))
  }

  const noWritableApps = !host && writableApps.length === 0

  return (
    <>
      {host && (
        <form
          className="border-b bg-background/50 p-5 wrap-anywhere"
          onSubmit={(event) => {
            event.preventDefault()
            if (canRequestSSL && !disabled && !hostEdited && certEmail.trim() && host.enabled) onCertificate?.(certEmail.trim(), redirectHTTP)
          }}
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-semibold">{host.primaryDomain}</p>
              {certificateError && <p role="alert" className="text-sm text-danger">Host saved. Certificate request failed.</p>}
              <div className="flex flex-wrap items-center gap-2">
                <p className="flex items-center gap-2 text-sm font-bold"><Lock className="size-4" /> Public HTTPS (SSL)</p>
                <Badge tone={certificateProblem || host.tls.status === 'failed' ? 'danger' : host.tls.ready ? 'success' : 'warning'}>
                  {certificateProblem || (host.tls.mode === 'custom' ? 'custom' : host.tls.ready ? 'configured' : host.tls.status || 'off')}
                </Badge>
              </div>
              {host.tls.mode === 'custom' ? (
                <p className="text-xs text-muted">Custom certificate configured on the gateway. Automatic Let’s Encrypt issuance is disabled to preserve it.</p>
              ) : (
                <p className="text-xs text-muted">
                  {certificateError || host.tls.error
                    ? certificateMessage || 'Could not confirm the certificate request.'
                    : certificateProblem
                      ? 'Check the certificate on the gateway before relying on HTTPS.'
                      : host.tls.ready
                        ? `HTTPS configured on port 443${host.tls.redirectHttp ? ' with HTTP to HTTPS redirect' : ' (HTTP redirect off)'}.`
                        : canRequestSSL ? 'Issue a Let’s Encrypt certificate after DNS points to this server.' : 'Certificate requests are unavailable for this workspace or role.'}
                </p>
              )}
              <Link
                className="inline-block text-xs font-medium text-accent hover:underline"
                search={{ tab: 'ssl', host: host.id }}
                to="/operations"
              >
                View certificate expiry &amp; details in Operations
              </Link>
            </div>
            {host.tls.mode !== 'custom' && canRequestSSL && (
              <div className="flex flex-col items-start gap-2 sm:w-72 sm:shrink-0">
                <div className="flex w-full flex-wrap items-center gap-2">
                  <Label htmlFor="cert-email" className="text-xs font-semibold">Certificate contact email</Label>
                  <Input
                    id="cert-email"
                    disabled={disabled}
                    onChange={(event) => setCertEmail(event.target.value)}
                    placeholder="admin@example.com"
                    required
                    type="email"
                    value={certEmail}
                  />
                  <Button
                    disabled={disabled || hostEdited || !certEmail.trim() || !host.enabled}
                    type="submit"
                    variant="primary"
                  >
                    {busy === 'Requesting certificate' ? 'Requesting…' : host.tls.ready ? 'Renew if due' : certificateError || host.tls.status === 'failed' ? 'Retry SSL' : 'Request certificate'}
                  </Button>
                </div>
                <Label className="flex items-center gap-2 text-xs font-semibold text-muted">
                  <Checkbox
                    checked={redirectHTTP}
                    disabled={disabled}
                    onCheckedChange={(checked) => setRedirectHTTP(checked === true)}
                  />
                  Redirect HTTP to HTTPS on certificate request
                </Label>
                {host.tls.ready && (
                  <p className="text-[11px] text-muted">Certbot retains valid certificates until renewal is due.</p>
                )}
                {hostEdited && <p className="text-xs text-muted">Save host changes before requesting a certificate.</p>}
                {!host.enabled && <p className="text-[11px] text-muted">Enable this route before requesting a certificate.</p>}
              </div>
            )}
          </div>
        </form>
      )}

      <form onSubmit={submit} onChange={() => setHostEdited(true)}>
        <fieldset disabled={disabled} className="min-w-0">
          <div className="space-y-4 p-5">
            {!host && !workspaceId && writableApps.length > 1 && (
              <Field label="Workspace">
                <Select
                  label="Destination workspace"
                  placeholder="Select workspace"
                  value={applicationId}
                  onValueChange={(value) => {
                    setSelectedApp(value)
                    const nextApp = applications.find((app) => app.id === value)
                    if (!(nextApp?.canManageSecurity && nextApp?.allowSSL)) {
                      setEnableSSL(false)
                    }
                    if (!nextApp?.canManageSecurity) {
                      setRateLimitEnabled(false)
                      setWafMode('off')
                    }
                  }}
                  name="applicationId"
                  required
                >
                  {writableApps.map((application) => (
                    <SelectItem key={application.id} value={application.id}>{application.name}</SelectItem>
                  ))}
                </Select>
              </Field>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Public domain">
                <Input
                  className={autoTLSLocked ? 'text-muted' : ''}
                  name="primaryDomain"
                  onChange={(event) => setPrimaryDomain(event.target.value)}
                  placeholder="cloud.example.com"
                  readOnly={autoTLSLocked}
                  required
                  value={primaryDomain}
                />
              </Field>
              <Field label="Domain aliases (optional)">
                <Input
                  className={autoTLSLocked ? 'text-muted' : ''}
                  defaultValue={host?.domainAliases?.join(', ') ?? ''}
                  name="domainAliases"
                  placeholder="www.cloud.example.com, alt.example.com"
                  readOnly={autoTLSLocked}
                />
              </Field>
            </div>

            {!host && !noWritableApps && (
              <div
                className={cn(
                  'rounded-lg border p-3.5 transition-opacity',
                  sslReady
                    ? 'border-border bg-background/50'
                    : 'border-dashed border-border/60 bg-background/20 opacity-50 select-none',
                )}
              >
                <Label className={cn('flex items-center gap-2 font-semibold', !sslReady && 'text-muted')}>
                  <Checkbox
                    checked={Boolean(enableSSL && sslReady)}
                    disabled={!sslReady}
                    onCheckedChange={(checked) => setEnableSSL(checked === true)}
                  />
                  <Lock className="size-4 shrink-0 text-muted" />
                  <span>Enable HTTPS (SSL)</span>
                </Label>
                {!applicationId && !hasDomain ? (
                  <p className="mt-1.5 pl-6 text-xs leading-5 text-muted">
                    Select a workspace and enter a public domain first.
                  </p>
                ) : !applicationId ? (
                  <p className="mt-1.5 pl-6 text-xs leading-5 text-muted">
                    Select a workspace above to enable automatic Let’s Encrypt HTTPS.
                  </p>
                ) : !canRequestSSL ? (
                  <p className="mt-1.5 pl-6 text-xs leading-5 text-muted">
                    Automatic HTTPS is unavailable for this workspace or role.
                  </p>
                ) : !hasDomain ? (
                  <p className="mt-1.5 pl-6 text-xs leading-5 text-muted">
                    Enter a public domain above to enable automatic Let’s Encrypt HTTPS.
                  </p>
                ) : enableSSL ? (
                  <div className="mt-3 space-y-3 border-t pt-3">
                    <p className="text-xs leading-5 text-muted">
                      Point the domain and aliases to this gateway. Let’s Encrypt needs port 80 open.
                      The host starts on HTTP while the certificate is issued.
                    </p>
                    <Field label="Certificate contact email">
                      <Input type="email" required autoComplete="email" placeholder="admin@example.com"
                        value={certEmail} onChange={(event) => setCertEmail(event.target.value)} />
                    </Field>
                    <Label className="flex items-center gap-2">
                      <Checkbox checked={redirectHTTP} onCheckedChange={(checked) => setRedirectHTTP(checked === true)} />
                      Force HTTPS (redirect HTTP to HTTPS)
                    </Label>
                  </div>
                ) : (
                  <p className="mt-1.5 pl-6 text-xs leading-5 text-muted">
                    Request a Let’s Encrypt certificate automatically right after saving.
                  </p>
                )}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
              <div>
                <h3 className="flex items-center gap-2 text-sm font-bold"><Server className="size-4" /> Backend</h3>
                <p className="mt-1 text-xs text-muted">Use HTTP unless your internal service already accepts HTTPS.</p>
              </div>
              {canWriteHost && (
                <Button
                  disabled={!canTestPrimary || testConnectionMutation.isPending}
                  onClick={() => testConnectionMutation.mutate({ index: 0, url: primaryBackendURL })}
                  size="sm"
                  type="button"
                >
                  {testingIndex === 0 ? <Spinner aria-hidden="true" /> : <Activity className="size-3.5" />}
                  {testingIndex === 0 ? 'Testing…' : 'Test connection'}
                </Button>
              )}
            </div>
            <div className="grid grid-cols-[1fr_6rem] gap-4 sm:grid-cols-[120px_1fr_110px]">
              <Field label="Protocol">
                <Select
                  onValueChange={(value) => { setHostEdited(true); setScheme(value === 'https' ? 'https' : 'http') }}
                  value={scheme}
                >
                  <SelectItem value="http">HTTP</SelectItem>
                  <SelectItem value="https">HTTPS</SelectItem>
                </Select>
              </Field>
              <Field label="Internal IP or hostname" className="col-span-2 row-start-1 sm:col-span-1 sm:row-auto">
                <Input
                  className="font-mono text-sm"
                  onChange={(event) => setDestHost(event.target.value)}
                  placeholder="192.168.1.11 or nas.local"
                  required
                  type="text"
                  value={destHost}
                />
              </Field>
              <Field label="Port">
                <Input
                  className="font-mono text-sm"
                  max="65535"
                  min="1"
                  onChange={(event) => setDestPort(event.target.value)}
                  placeholder={scheme === 'https' ? '443' : '80'}
                  type="number"
                  value={destPort}
                />
              </Field>
            </div>
            {canWriteHost && destHost.trim() && !primaryIsIPLiteral && (
              <p className="text-xs text-muted">Connection test supports IP literals only (IPv4 or IPv6).</p>
            )}
            {primaryTest?.check && <HealthCheckResult check={primaryTest.check} />}
            {primaryTest?.error && <Alert variant="destructive">{primaryTest.error}</Alert>}

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Display name (optional)" className={!host && !workspaceId && writableApps.length > 1 ? 'sm:col-span-2' : ''}>
                <Input
                  defaultValue={host?.name ?? ''}
                  maxLength={120}
                  name="name"
                  placeholder={primaryDomain.trim() || 'Defaults to primary domain'}
                />
              </Field>
              {(host || workspaceId || writableApps.length === 1) && !noWritableApps && (
                <dl className="min-w-0 text-sm">
                  <dt className="font-semibold">Workspace</dt>
                  <dd className="mt-2 flex min-h-9 items-center gap-2 wrap-anywhere">
                    {host && <Lock className="size-4 shrink-0 text-muted" aria-hidden="true" />}
                    {host?.application ?? workspace?.name ?? writableApps[0]?.name}
                    {host && <span className="text-xs text-muted">Read only</span>}
                  </dd>
                </dl>
              )}
            </div>

            {noWritableApps && (
              <Alert className="text-sm text-danger">No writable workspace is assigned to your account.</Alert>
            )}
            {autoTLSLocked && (
              <Alert role="note" className="border-amber-500/30 bg-amber-500/10 text-xs leading-5 text-muted">
                Primary domain and aliases cannot be changed while automatic TLS is active. Other settings can still be edited normally.
              </Alert>
            )}
          </div>

          <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen} className="border-t">
            <CollapsibleTrigger asChild>
              <Button type="button" variant="ghost" className="group h-auto w-full justify-between rounded-none px-5 py-4 text-foreground focus-visible:ring-inset">
                <span className="flex flex-wrap items-center gap-2">
                  <SlidersHorizontal className="size-4" /> Advanced settings
                  {advancedSummary && <span className="text-xs font-normal text-muted">{advancedSummary}</span>}
                </span>
                <ChevronDown className="size-4 text-muted transition-transform group-data-[state=open]:rotate-180" />
              </Button>
            </CollapsibleTrigger>
            {/* Keep named controls in FormData when the panel is closed. */}
            <CollapsibleContent
              forceMount
              onInvalidCapture={() => setAdvancedOpen(true)}
              className="space-y-6 border-t bg-background/35 p-5 data-[state=closed]:hidden"
            >
              <div className="grid gap-3 sm:grid-cols-3 sm:items-end">
                {host && (
                  <Label className="flex min-h-9 items-center gap-2 text-sm">
                    <Checkbox onCheckedChange={() => setHostEdited(true)} defaultChecked={host.enabled} name="enabled" /> Route enabled
                  </Label>
                )}
                <Label className="flex min-h-9 items-center gap-2 text-sm">
                  <Checkbox disabled={!canManageSecurity} onCheckedChange={() => setHostEdited(true)} defaultChecked={host?.securityHeaders ?? true} name="securityHeaders" /> Security headers
                </Label>
                <Field label="Maximum request body">
                  <div className="relative">
                    <Input className="pr-12" defaultValue={host?.maxBodySizeMb ?? 10} max="10240" min="1" name="maxBodySizeMb" type="number" />
                    <span className="pointer-events-none absolute inset-y-0 right-3 grid place-items-center text-xs text-muted">MB</span>
                  </div>
                </Field>
              </div>

              <fieldset className="space-y-3 border-t pt-4">
                <legend className="text-sm font-bold">IP access rules</legend>
                <p className="text-xs leading-5 text-muted">
                  Enter IPs or CIDRs separated by commas or new lines. Deny rules run first.
                  Leave Allow empty to accept everyone else. For LAN only, enter your LAN subnet under Allow.
                </p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Allow">
                    <Textarea className="min-h-20 py-2 font-mono" readOnly={!canManageSecurity} value={allow} onChange={(event) => setAllow(event.target.value)} placeholder="192.168.1.0/24" />
                  </Field>
                  <Field label="Deny">
                    <Textarea className="min-h-20 py-2 font-mono" readOnly={!canManageSecurity} value={deny} onChange={(event) => setDeny(event.target.value)} placeholder="192.168.1.50" />
                  </Field>
                </div>
                {!canManageSecurity && <p className="text-xs text-muted">Security permission required to edit IP rules.</p>}
                {accessChanged && <Button type="button" onClick={() => { setAllow(originalAllow); setDeny(originalDeny) }}>Reset IP rules</Button>}
              </fieldset>

              <section className="border-t pt-6">
                <SectionTitle icon={Server} title="Backend pool" description="Most homelab services only need one backend. Add extra backends only when replicating the same service." />
                <div className="mt-4 space-y-3">
                  {backends.map((backend, index) => {
                    const extraUrl = backend.url.trim()
                    const extraIsIP = index > 0 && isIPLiteralURL(extraUrl)
                    const extraTest = index > 0 && testResults[index]?.url === extraUrl ? testResults[index] : undefined
                    return (
                      <div className="space-y-2.5 rounded-lg border bg-surface p-3" key={index}>
                        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_90px_110px_auto] md:items-end">
                          {index === 0 ? (
                            <Field label="Primary backend (synced above)">
                              <Input className="font-mono text-sm text-muted" readOnly type="text" value={primaryBackendURL || 'Enter destination above'} />
                            </Field>
                          ) : (
                            <Field label={`Backend ${index + 1} URL`}>
                              <Input className="font-mono text-sm" onChange={(event) => updateBackend(index, { url: event.target.value })} placeholder="http://192.168.1.12:8080" required type="url" value={backend.url} />
                            </Field>
                          )}
                          <Field label="Weight">
                            <Input max="100" min="1" onChange={(event) => updateBackend(index, { weight: Number(event.target.value) })} type="number" value={backend.weight} />
                          </Field>
                          <Label className="flex h-9 items-center gap-2 text-sm font-semibold">
                            <Checkbox checked={backend.backup} disabled={backends.length === 1 && !backend.backup} onCheckedChange={(checked) => { setHostEdited(true); updateBackend(index, { backup: checked === true }) }} /> Backup only
                          </Label>
                          {index > 0 && (
                            <div className="flex items-center gap-1">
                              {canWriteHost && (
                                <Button
                                  disabled={!extraIsIP || !applicationId || !primaryDomain.trim() || disabled || testConnectionMutation.isPending}
                                  onClick={() => testConnectionMutation.mutate({ index, url: extraUrl })}
                                  size="sm"
                                  type="button"
                                >
                                  {testingIndex === index ? <Spinner aria-hidden="true" /> : <Activity className="size-3.5" />}
                                  {testingIndex === index ? 'Testing…' : 'Test'}
                                </Button>
                              )}
                              <Button
                                aria-label={`Remove backend ${index + 1}`}
                                onClick={() => {
                                  setHostEdited(true)
                                  setTestResults({})
                                  setBackends((current) => current.filter((_, backendIndex) => backendIndex !== index))
                                }}
                                size="icon"
                                type="button"
                                variant="ghost"
                              >
                                <Trash2 className="size-4" />
                              </Button>
                            </div>
                          )}
                        </div>
                        {index > 0 && canWriteHost && extraUrl && !extraIsIP && (
                          <p className="text-xs text-muted">Connection test supports IP literals only (IPv4 or IPv6).</p>
                        )}
                        {extraTest?.check && <HealthCheckResult check={extraTest.check} />}
                        {extraTest?.error && <Alert variant="destructive">{extraTest.error}</Alert>}
                      </div>
                    )
                  })}
                </div>
                <div className="mt-3 flex flex-wrap items-end gap-3">
                  <Button onClick={() => { setHostEdited(true); setBackends((current) => [...current, defaultBackend()]) }} type="button"><Plus className="size-4" /> Add backend</Button>
                  <Field label="Load balancing">
                    <Select className="min-w-44" defaultValue={host?.loadBalancing ?? 'round_robin'} name="loadBalancing" onValueChange={() => setHostEdited(true)}>
                      <SelectItem value="round_robin">Round robin</SelectItem>
                      <SelectItem value="least_conn">Least connections</SelectItem>
                      <SelectItem value="ip_hash">IP hash</SelectItem>
                    </Select>
                  </Field>
                </div>
              </section>

              <section className="grid gap-4 border-t pt-6 sm:grid-cols-2">
                <Card className="min-w-0 p-4">
                  <Label className="flex items-center justify-between gap-4 text-sm font-semibold">
                    Rate limiting
                    <Checkbox disabled={!canManageSecurity} checked={rateLimitEnabled} onCheckedChange={(checked) => { setHostEdited(true); setRateLimitEnabled(checked === true) }} />
                  </Label>
                  <div className="mt-4 grid grid-cols-2 gap-3">
                    <Field label="Requests"><Input defaultValue={host?.rateLimit.requests || 60} disabled={!rateLimitEnabled} min="1" name="rateRequests" type="number" /></Field>
                    <Field label="Period" className="col-span-2 row-start-2">
                      <Select
                        defaultValue={String(host?.rateLimit.periodSeconds || 60)}
                        onValueChange={() => setHostEdited(true)}
                        disabled={!rateLimitEnabled}
                        name="ratePeriod"
                      >
                        <SelectItem value="60">Minute</SelectItem>
                        <SelectItem value="1">Second</SelectItem>
                      </Select>
                    </Field>
                    <Field label="Burst"><Input defaultValue={host?.rateLimit.burst ?? 20} disabled={!rateLimitEnabled} min="0" name="rateBurst" type="number" /></Field>
                  </div>
                </Card>
                <Card className="min-w-0 p-4">
                  <Field label="Web application firewall">
                    <Select disabled={!canManageSecurity} onValueChange={(value) => { setHostEdited(true); setWafMode(value as typeof wafMode) }} value={wafMode}>
                      <SelectItem value="off">Off</SelectItem>
                      <SelectItem value="detect">Detect only</SelectItem>
                      <SelectItem value="block">Block requests</SelectItem>
                    </Select>
                  </Field>
                  <p className="mt-3 text-xs leading-5 text-muted">Requires ModSecurity and OWASP CRS rules installed on the gateway host.</p>
                  {wafMode !== 'off' && <div className="mt-3"><Field label="Paranoia level"><Input defaultValue={host?.waf.paranoiaLevel || 1} max="4" min="1" name="wafParanoia" type="number" /></Field></div>}
                </Card>
              </section>
            </CollapsibleContent>
          </Collapsible>

        </fieldset>
        <div className="sticky bottom-0 flex flex-col gap-3 border-t bg-surface px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 text-sm wrap-anywhere">
            {busy ? (
              <p role="status" className="flex items-center gap-2"><Spinner aria-hidden="true" />{busy} for {primaryDomain}…</p>
            ) : localError || error ? (
              <Alert className="max-h-24 overflow-auto border-danger/30 text-danger">{localError || (error instanceof APIError ? error.message : 'Could not confirm the change. Check the host before retrying.')}</Alert>
            ) : (
              <p className="text-xs text-muted">NGINX validates changes before applying them.</p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            {host && workspace?.canDelete && (
              <Button disabled={disabled} className="px-1 text-danger sm:px-3" variant="ghost" onClick={onDelete} type="button">
                {busy === 'Deleting host' ? 'Deleting…' : 'Delete'}
              </Button>
            )}
            <Button disabled={disabled} onClick={onCancel} type="button">Cancel</Button>
            <Button disabled={disabled || noWritableApps || !applicationId || Boolean(host && !hostEdited)} type="submit" variant="primary">
              {busy === 'Saving host' ? 'Saving…' : host ? 'Save changes' : enableSSL && sslReady ? 'Save & request SSL' : 'Save host'}
            </Button>
          </div>
        </div>
      </form>

      {host && confirmation && (
        <AlertDialog open onOpenChange={(open) => { if (!open) setConfirmation(null) }}>
          <AlertDialogContent>
            <AlertDialogTitle className="text-lg font-semibold tracking-tight">
              Remove IP allowlist?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-sm leading-6 text-muted wrap-anywhere">
              Saving these changes will allow all IP addresses except those on the deny list to access <strong className="text-foreground">{confirmation.primaryDomain}</strong>.
            </AlertDialogDescription>
            <div className="mt-1 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <AlertDialogCancel asChild><Button type="button">Cancel</Button></AlertDialogCancel>
              <AlertDialogAction asChild>
                <Button
                  variant="destructive"
                  disabled={disabled}
                  onClick={() => onSubmit(confirmation)}
                  type="button"
                >
                  Remove allowlist and save
                </Button>
              </AlertDialogAction>
            </div>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  )
}

function SectionTitle({ icon: Icon, title, description }: { icon: typeof Server; title: string; description: string }) {
  return (
    <div className="flex gap-3">
      <div className="grid size-9 shrink-0 place-items-center rounded-md border bg-surface"><Icon className="size-4" /></div>
      <div><h3 className="text-sm font-bold">{title}</h3><p className="mt-1 text-xs leading-5 text-muted">{description}</p></div>
    </div>
  )
}

function EmptyHosts() {
  return (
    <Empty className="min-h-64">
      <div className="grid size-11 place-items-center rounded-lg border bg-background text-muted">
        <Network className="size-5" />
      </div>
      <h3 className="font-semibold">No proxy hosts yet</h3>
      <p className="max-w-sm text-sm text-muted">Add a domain and point it to an internal IP and port.</p>
    </Empty>
  )
}

function ActionBanner({
  action,
  onDismiss,
  onEdit,
  applications,
  deployments,
  hosts,
}: {
  action: LastAction
  onDismiss: () => void
  onEdit: (id: string) => void
  applications?: Application[]
  deployments?: Deployment[]
  hosts?: ProxyHost[]
}) {
  const dismiss = <Button aria-label="Dismiss notification" className="float-right size-8 px-0" variant="ghost" onClick={onDismiss}><X className="size-4" /></Button>
  if (action.kind === 'delete') {
    return (
      <Alert role="status" className="wrap-anywhere">
        {dismiss}
        <strong>{action.domain}</strong> removed from saved hosts.
        {action.deployment.status === 'succeeded' ? ' Gateway updated.'
          : ' Removal was not confirmed at save time. Check the gateway before reusing this domain.'}
      </Alert>
    )
  }

  const currentHost = hosts?.find((host) => host.id === action.result.proxyHost.id) ?? action.result.proxyHost
  const failed = currentHost.configurationStatus === 'failed'
  const succeeded = currentHost.configurationStatus === 'active'
  if (succeeded) {
    const message = !currentHost.enabled ? 'saved as disabled.'
      : action.ssl === 'skipped' ? 'is active. SSL setup is still needed.'
      : action.ssl === 'configured' ? 'is active with HTTPS.'
      : 'is active on NGINX.'
    const offerSSL = currentHost.enabled && currentHost.canWrite && currentHost.tlsMode === 'off'
      && applications?.some((app) => app.id === currentHost.applicationId && app.canManageSecurity && app.allowSSL)
    return (
      <Alert variant="success" role="status" className="grid grid-cols-[1fr_auto] items-center gap-3 sm:flex px-4 py-3 text-sm">
        <p className="min-w-0 flex-1 wrap-anywhere"><strong>{currentHost.primaryDomain}</strong> {message}</p>
        {offerSSL && <Button className="col-span-full row-start-2" onClick={() => onEdit(currentHost.id)}><Lock className="size-4" /> Set up HTTPS</Button>}
        {dismiss}
      </Alert>
    )
  }
  return (
    <Alert role={failed ? 'alert' : 'status'} className={`border-l-4 p-4 wrap-anywhere ${failed ? 'border-l-red-500' : 'border-l-amber-400'}`}>
      {dismiss}
      <p className="text-sm font-bold">
        {failed ? 'Host saved, gateway configuration failed' : 'Host saved, waiting for the gateway'}
      </p>
      <p className="mt-1 text-xs leading-5 text-muted">
        {action.ssl === 'skipped' && 'SSL was not requested. Set up HTTPS after the host is active. '}
        {currentHost.primaryDomain} · {failed
          ? currentHost.configurationError || 'A platform administrator can review the gateway configuration.'
          : 'NGINX keeps the last valid configuration until the new revision is applied.'}
      </p>
      {failed && deployments && (
        <Link className="mt-2 inline-block text-xs font-semibold underline" to="/">Open Overview</Link>
      )}
    </Alert>
  )
}

function GatewayDeploymentBanner({ deployment }: { deployment: Deployment }) {
  const failed = deployment.status === 'failed'
  return (
    <Alert role={failed ? 'alert' : 'status'} className={`border-l-4 p-4 wrap-anywhere ${failed ? 'border-l-red-500' : 'border-l-amber-400'}`}>
      <p className="text-sm font-bold">
        {failed ? 'Latest gateway deployment failed' : 'Gateway deployment retrying'}
      </p>
      <p className="mt-1 text-xs leading-5 text-muted">
        {deployment.errorMessage ? `${deployment.errorMessage} ` : ''}
        {failed
          ? 'Previous NGINX routes (including any recently deleted host) may still be active until this is resolved.'
          : 'Existing traffic remains on the last valid revision while retries run automatically.'}
      </p>
      {failed && (
        <Link className="mt-2 inline-block text-xs font-semibold underline" to="/">Open Overview</Link>
      )}
    </Alert>
  )
}

function ConfigurationBadge({ host }: { host: ProxyHost }) {
  const tone = host.configurationStatus === 'active' ? 'success' : host.configurationStatus === 'failed' ? 'danger' : 'warning'
  if (!host.enabled && host.configurationStatus === 'active') return <Badge>Disabled</Badge>
  const badge = <Badge className="capitalize" tabIndex={host.configurationError ? 0 : undefined} tone={tone}>{host.configurationStatus === 'pending' ? 'Queued' : host.configurationStatus}</Badge>
  return host.configurationError ? <Tooltip content={host.configurationError}>{badge}</Tooltip> : badge
}

function Field({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return <Label className={cn('block min-w-0 text-sm font-semibold', className)}>{label}<span className="mt-2 block">{children}</span></Label>
}

async function invalidateGatewayQueries(queryClient: QueryClient) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['proxy-hosts'] }),
    queryClient.invalidateQueries({ queryKey: ['operations'] }),
    queryClient.invalidateQueries({ queryKey: ['overview'] }),
    queryClient.invalidateQueries({ queryKey: ['deployments'] }),
  ])
}
