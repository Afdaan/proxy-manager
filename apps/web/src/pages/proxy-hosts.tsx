import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronDown, Lock, Network, Pencil, Plus, Search, Server, SlidersHorizontal, Trash2, X } from 'lucide-react'
import { useMemo, useState, type FormEvent, type ReactNode } from 'react'

import {
  APIError,
  createProxyHost,
  deleteProxyHost,
  getApplications,
  getDeployments,
  getHostRequests,
  getProxyHost,
  getProxyHosts,
  requestAutomaticCertificate,
  updateProxyHost,
  type Application,
  type CreateProxyHostInput,
  type CreateProxyHostResult,
  type Deployment,
  type ProxyHost,
  type ProxyHostDetail,
  type UpdateProxyHostInput,
  type UpstreamInput,
  type User,
} from '../api/client'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { buildUpstreamURL, isIPv6Literal, parseUpstreamURL, splitEntries } from '../lib/proxy-host-form'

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
  | { kind: 'save'; result: CreateProxyHostResult }
  | { kind: 'delete'; domain: string; deployment: Deployment }

export function ProxyHostsPage() {
  const [creating, setCreating] = useState(false)
  const [editingHostID, setEditingHostID] = useState('')
  const [lastAction, setLastAction] = useState<LastAction | null>(null)
  const [search, setSearch] = useState('')
  const queryClient = useQueryClient()
  const applicationsQuery = useQuery({ queryKey: ['applications'], queryFn: getApplications })
  const deploymentsQuery = useQuery({
    queryKey: ['deployments'],
    queryFn: getDeployments,
    retry: false,
    refetchInterval: (query) => {
      if (query.state.error) {
        return false
      }
      const deployments = query.state.data
      if (!deployments) {
        return false
      }
      if (lastAction?.kind === 'delete') {
        const live = deployments.find((item) => item.id === lastAction.deployment.id)
        if (!live || !pendingDeploymentStatuses.has(live.status)) {
          return false
        }
        return 3000
      }
      const latestStatus = deployments[0]?.status
      return latestStatus && pendingDeploymentStatuses.has(latestStatus) ? 3000 : false
    },
  })
  const hostsQuery = useQuery({
    queryKey: ['proxy-hosts'],
    queryFn: getProxyHosts,
    refetchInterval: (query) => {
      if (query.state.data?.some((host) => ['applying', 'retrying'].includes(host.configurationStatus))) {
        return 3000
      }
      const latestStatus = deploymentsQuery.data?.[0]?.status
      return latestStatus && pendingDeploymentStatuses.has(latestStatus) ? 3000 : false
    },
  })
  const detailQuery = useQuery({
    queryKey: ['proxy-host', editingHostID],
    queryFn: () => getProxyHost(editingHostID),
    enabled: editingHostID !== '',
  })

  const createMutation = useMutation({
    mutationFn: createProxyHost,
    onSuccess: async (result) => {
      setCreating(false)
      setLastAction({ kind: 'save', result })
      await invalidateGatewayQueries(queryClient)
    },
  })
  const updateMutation = useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateProxyHostInput }) => updateProxyHost(id, input),
    onSuccess: async (result) => {
      setEditingHostID('')
      setLastAction({ kind: 'save', result })
      await Promise.all([
        invalidateGatewayQueries(queryClient),
        queryClient.invalidateQueries({ queryKey: ['proxy-host', result.proxyHost.id] }),
      ])
    },
  })
  const certificateMutation = useMutation({
    mutationFn: ({ id, email, version, redirectHttp }: { id: string; email: string; version: number; redirectHttp: boolean }) =>
      requestAutomaticCertificate(id, email, version, redirectHttp),
    onSuccess: async (result) => {
      setLastAction({ kind: 'save', result })
      await Promise.all([
        invalidateGatewayQueries(queryClient),
        queryClient.invalidateQueries({ queryKey: ['proxy-host', result.proxyHost.id] }),
      ])
    },
    onError: async (_error, variables) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['proxy-hosts'] }),
        queryClient.invalidateQueries({ queryKey: ['proxy-host', variables.id] }),
      ])
    },
  })
  const deleteMutation = useMutation({
    mutationFn: ({ id, version }: { id: string; version: number; domain: string }) => deleteProxyHost(id, version),
    onSuccess: async (deployment, variables) => {
      setEditingHostID('')
      setLastAction({ kind: 'delete', domain: variables.domain, deployment })
      await invalidateGatewayQueries(queryClient)
    },
  })

  function resetMutations() {
    createMutation.reset()
    updateMutation.reset()
    deleteMutation.reset()
    certificateMutation.reset()
  }

  function closeForms() {
    setCreating(false)
    setEditingHostID('')
    resetMutations()
  }

  const hosts = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return hostsQuery.data ?? []
    return (hostsQuery.data ?? []).filter((host) =>
      [host.name, host.primaryDomain, host.upstreamUrl, host.application].some((value) => value.toLowerCase().includes(query)),
    )
  }, [hostsQuery.data, search])

  const latestDeployment = deploymentsQuery.data?.[0]
  const anyHostShowingIssue = hostsQuery.data?.some((host) => ['failed', 'retrying'].includes(host.configurationStatus)) ?? false
  const showFallbackGatewayBanner = !lastAction && latestDeployment && ['failed', 'retrying'].includes(latestDeployment.status) && !anyHostShowingIssue

  return (
    <div className="page-enter space-y-5">
      <section className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-3xl font-semibold tracking-[-0.04em]">Proxy hosts</h2>
          <p className="mt-2 text-sm text-muted">Forward domains to internal HTTP or HTTPS services. Changes validate and apply automatically.</p>
        </div>
        <Button
          onClick={() => {
            resetMutations()
            setEditingHostID('')
            setCreating((value) => !value)
          }}
          variant="primary"
        >
          {creating ? <X className="size-4" /> : <Plus className="size-4" />} {creating ? 'Cancel' : 'Add proxy host'}
        </Button>
      </section>

      {lastAction && (
        <ActionBanner
          action={lastAction}
          deployments={deploymentsQuery.data}
          hosts={hostsQuery.data}
        />
      )}
      {showFallbackGatewayBanner && latestDeployment && (
        <GatewayDeploymentBanner deployment={latestDeployment} />
      )}

      {creating && (
        <HostForm
          applications={applicationsQuery.data ?? []}
          disabled={createMutation.isPending || applicationsQuery.isPending}
          error={createMutation.error}
          onCancel={closeForms}
          onSubmit={({ enabled: _enabled, ...input }) => createMutation.mutate(input)}
        />
      )}

      {editingHostID && (
        detailQuery.isPending ? (
          <Card className="grid min-h-64 place-items-center font-mono text-xs text-muted">LOADING HOST CONFIGURATION</Card>
        ) : detailQuery.isError ? (
          <Card className="p-5 text-sm text-danger">{detailQuery.error instanceof APIError ? detailQuery.error.message : 'Unable to load proxy host.'}</Card>
        ) : (
          <HostForm
            applications={applicationsQuery.data ?? []}
            disabled={updateMutation.isPending || deleteMutation.isPending || certificateMutation.isPending}
            error={updateMutation.error ?? deleteMutation.error ?? certificateMutation.error}
            host={detailQuery.data}
            checkedAt={detailQuery.dataUpdatedAt}
            key={`${detailQuery.data.id}-${detailQuery.data.version}`}
            onCancel={closeForms}
            onCertificate={(email, redirectHttp) => certificateMutation.mutate({
              id: detailQuery.data.id,
              email,
              version: detailQuery.data.version,
              redirectHttp,
            })}
            onDelete={() => {
              if (window.confirm(`Delete ${detailQuery.data.primaryDomain}? The route is removed from NGINX once the new configuration validates.`)) {
                deleteMutation.mutate({
                  id: detailQuery.data.id,
                  version: detailQuery.data.version,
                  domain: detailQuery.data.primaryDomain,
                })
              }
            }}
            onSubmit={(input) => updateMutation.mutate({
              id: detailQuery.data.id,
              input: {
                enabled: input.enabled,
                access: input.access,
                name: input.name,
                primaryDomain: input.primaryDomain,
                domainAliases: input.domainAliases,
                upstreams: input.upstreams,
                loadBalancing: input.loadBalancing,
                rateLimit: input.rateLimit,
                waf: input.waf,
                securityHeaders: input.securityHeaders,
                maxBodySizeMb: input.maxBodySizeMb,
                version: detailQuery.data.version,
              },
            })}
          />
        )
      )}

      {editingHostID && detailQuery.data && queryClient.getQueryData<User>(['session'])?.platformAdmin && (
        <RequestLog key={editingHostID} id={editingHostID} />
      )}

      <Card className="overflow-hidden">
        <div className="flex items-center gap-3 border-b px-4 py-3">
          <Search className="size-4 text-muted" />
          <input
            aria-label="Search proxy hosts"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted"
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search domain, backend, or application"
            value={search}
          />
        </div>
        <div className="hidden grid-cols-[1.4fr_1fr_170px_110px_44px] border-b bg-background/60 px-5 py-3 text-[10px] font-bold tracking-wider text-muted uppercase md:grid">
          <span>Domain</span>
          <span>Destination</span>
          <span>Policy</span>
          <span>Status</span>
          <span className="sr-only">Actions</span>
        </div>
        {hostsQuery.isPending ? (
          <div className="grid min-h-72 place-items-center font-mono text-xs text-muted">LOADING HOSTS</div>
        ) : hostsQuery.isError ? (
          <div className="grid min-h-72 place-items-center text-sm text-danger">Unable to load proxy hosts.</div>
        ) : hosts.length ? (
          <div className="divide-y">
            {hosts.map((host) => (
              <div className="grid gap-3 px-5 py-4 md:grid-cols-[1.4fr_1fr_170px_110px_44px] md:items-center" key={host.id}>
                <div className={host.enabled ? '' : 'opacity-65'}>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold">{host.primaryDomain}</p>
                    {!host.enabled && <Badge tone="warning">disabled</Badge>}
                  </div>
                  <p className="mt-1 text-xs text-muted">
                    {host.name !== host.primaryDomain ? `${host.name} · ` : ''}{host.application}
                  </p>
                </div>
                <div className="min-w-0">
                  <p className="truncate font-mono text-xs text-muted">{host.upstreamUrl}</p>
                  <p className="mt-1 text-[11px] text-muted">
                    {host.upstreamCount > 1
                      ? `${host.upstreamCount} backends · ${host.loadBalancing.replace('_', ' ')}`
                      : 'Single backend'}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Badge>{host.tlsMode}</Badge>
                  {host.accessRestricted && <Badge title="Check deployment status to confirm enforcement">IP rules</Badge>}
                  {host.wafMode !== 'off' && <Badge tone="success">WAF {host.wafMode}</Badge>}
                  {host.rateLimitEnabled && <Badge tone="success">Rate limit</Badge>}
                </div>
                <ConfigurationBadge host={host} />
                {host.canWrite ? (
                  <Button
                    aria-label={`Edit ${host.primaryDomain}`}
                    onClick={() => {
                      resetMutations()
                      setCreating(false)
                      setEditingHostID((current) => current === host.id ? '' : host.id)
                    }}
                    variant="ghost"
                  >
                    {editingHostID === host.id ? <X className="size-4" /> : <Pencil className="size-4" />}
                  </Button>
                ) : <span />}
              </div>
            ))}
          </div>
        ) : (
          <EmptyHosts />
        )}
      </Card>
    </div>
  )
}

function RequestLog({ id }: { id: string }) {
  const [errorsOnly, setErrorsOnly] = useState(false)
  const log = useQuery({
    queryKey: ['host-requests', id],
    queryFn: () => getHostRequests(id),
    enabled: false,
    retry: false,
    gcTime: 0,
  })
  const rows = log.data?.entries?.filter((entry) => !errorsOnly || entry.status >= 400)
  return (
    <Card className="space-y-3 p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="mr-auto text-sm font-bold">Recent requests</h3>
        {log.data?.enabled && (
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={errorsOnly} onChange={(event) => setErrorsOnly(event.target.checked)} />
            HTTP errors only
          </label>
        )}
        <Button disabled={log.isFetching} onClick={() => void log.refetch()}>
          {log.isFetching ? 'Loading…' : log.data ? 'Refresh' : 'Load requests'}
        </Button>
      </div>
      {log.isError ? <p role="alert" className="text-sm text-danger">Cannot read the gateway log.</p>
        : log.data && !log.data.enabled ? <p className="text-sm text-muted">Request logging is disabled on this gateway.</p>
          : rows && (rows.length ? (
            <div className="max-h-72 overflow-auto">
              <table className="w-full text-left font-mono text-xs">
                <caption className="pb-2 text-left text-muted">Up to 50 entries from the last 128 KiB of the gateway log</caption>
                <thead><tr>{['Time', 'Host', 'Method', 'Status', 'Duration'].map((label) => <th className="pr-4" key={label}>{label}</th>)}</tr></thead>
                <tbody>{rows.map((entry, index) => (
                  <tr key={index} className="border-t">
                    <td className="whitespace-nowrap py-2 pr-4">{new Date(entry.time).toLocaleString()}</td>
                    <td className="pr-4">{entry.host}</td>
                    <td className="pr-4">{entry.method}</td>
                    <td className={entry.status >= 400 ? 'text-danger' : ''}>{entry.status}</td>
                    <td>{Math.round(entry.seconds * 1000)} ms</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <p className="text-sm text-muted">No matching requests in the latest log sample.</p>)}
    </Card>
  )
}

function HostForm({
  applications,
  disabled,
  error,
  host,
  checkedAt = 0,
  onCancel,
  onCertificate,
  onDelete,
  onSubmit,
}: {
  applications: Application[]
  disabled: boolean
  error: Error | null
  host?: ProxyHostDetail
  checkedAt?: number
  onCancel: () => void
  onCertificate?: (email: string, redirectHttp: boolean) => void
  onDelete?: () => void
  onSubmit: (input: HostFormInput) => void
}) {
  const writableApps = useMemo(() => applications.filter((application) => application.canWrite), [applications])
  const [selectedApp, setSelectedApp] = useState('')
  const applicationId = host?.applicationId ?? (selectedApp || writableApps[0]?.id || '')
  const canManageSecurity = applications.some((app) => app.id === applicationId && app.canManageSecurity)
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
  const [localError, setLocalError] = useState('')
  const [backends, setBackends] = useState<UpstreamInput[]>(host?.upstreams.length ? host.upstreams : [defaultBackend()])
  const [rateLimitEnabled, setRateLimitEnabled] = useState(host?.rateLimit.enabled ?? false)
  const [wafMode, setWafMode] = useState<'off' | 'detect' | 'block'>(host?.waf.mode ?? 'off')
  const [hostEdited, setHostEdited] = useState(false)
  const [certEmail, setCertEmail] = useState(host?.tls.email ?? '')
  const [redirectHTTP, setRedirectHTTP] = useState(host?.tls.mode === 'automatic' ? host.tls.redirectHttp : true)

  const certificate = host?.certificateInfo
  const certificateProblem = host?.tls.mode === 'automatic' && host.tls.ready && (
    !certificate ? 'unverified' : !certificate.exists ? 'missing' :
      certificate.expiresAt && Date.parse(certificate.expiresAt) <= checkedAt ? 'expired' : null
  )
  const primaryBackendURL = buildUpstreamURL(scheme, destHost, destPort)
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
    const cleanHost = destHost.trim().replace(/^\[|\]$/g, '')
    if (cleanHost.includes(':') && !isIPv6Literal(cleanHost)) {
      setLocalError('Enter a hostname or IP without a port in the destination field; put the port in the Port field.')
      return
    }
    if (accessChanged && !canManageSecurity) {
      setLocalError('Select an application where you can manage IP rules or reset the rules.')
      return
    }
    const allowedCidrs = splitEntries(allow)
    const deniedCidrs = splitEntries(deny)
    if ((allow.trim() && !allowedCidrs.length) || (deny.trim() && !deniedCidrs.length)) {
      setLocalError('Enter an IP or CIDR, or leave the field blank.')
      return
    }
    if (accessChanged && originalAllow && !allowedCidrs.length && !window.confirm('Removing the allowlist opens this route to everyone except denied addresses. Continue?')) return
    setLocalError('')
    const form = new FormData(event.currentTarget)
    const normalizedPrimary = primaryDomain.trim()
    const displayName = String(form.get('name') ?? '').trim() || normalizedPrimary
    const updatedBackends = backends.map((backend, index) => (
      index === 0 ? { ...backend, url: primaryBackendURL } : backend
    ))

    onSubmit({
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
      securityHeaders: form.get('securityHeaders') === 'on',
      maxBodySizeMb: Number(form.get('maxBodySizeMb') ?? host?.maxBodySizeMb ?? 10),
    })
  }

  function updateBackend(index: number, patch: Partial<UpstreamInput>) {
    setBackends((current) => current.map((backend, backendIndex) => backendIndex === index ? { ...backend, ...patch } : backend))
  }

  const noWritableApps = !host && writableApps.length === 0

  return (
    <Card className="overflow-hidden">
      <form onSubmit={submit} onChange={(event) => { if (!(event.target as HTMLElement).closest('[data-certificate]')) setHostEdited(true) }}>
        <div className="space-y-4 p-5">
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Primary domain">
              <input
                className={`field ${autoTLSLocked ? 'text-muted' : ''}`}
                name="primaryDomain"
                onChange={(event) => setPrimaryDomain(event.target.value)}
                placeholder="cloud.example.com"
                readOnly={autoTLSLocked}
                required
                value={primaryDomain}
              />
            </Field>
            <Field label="Domain aliases (optional)">
              <input
                className={`field ${autoTLSLocked ? 'text-muted' : ''}`}
                defaultValue={host?.domainAliases?.join(', ') ?? ''}
                name="domainAliases"
                placeholder="www.cloud.example.com, alt.example.com"
                readOnly={autoTLSLocked}
              />
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-[120px_1fr_130px]">
            <Field label="Scheme">
              <select
                className="field"
                onChange={(event) => setScheme(event.target.value === 'https' ? 'https' : 'http')}
                value={scheme}
              >
                <option value="http">HTTP</option>
                <option value="https">HTTPS</option>
              </select>
            </Field>
            <Field label="Destination IP / hostname">
              <input
                className="field font-mono text-sm"
                onChange={(event) => setDestHost(event.target.value)}
                placeholder="192.168.1.11 or nas.local"
                required
                type="text"
                value={destHost}
              />
            </Field>
            <Field label="Port">
              <input
                className="field font-mono text-sm"
                max="65535"
                min="1"
                onChange={(event) => setDestPort(event.target.value)}
                placeholder={scheme === 'https' ? '443' : '80'}
                type="number"
                value={destPort}
              />
            </Field>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Display name (optional)">
              <input
                className="field"
                defaultValue={host?.name ?? ''}
                maxLength={120}
                name="name"
                placeholder={primaryDomain.trim() || 'Defaults to primary domain'}
              />
            </Field>
            <Field label="Application">
              <select
                className="field"
                value={applicationId}
                onChange={(event) => setSelectedApp(event.target.value)}
                disabled={Boolean(host) || noWritableApps}
                name="applicationId"
                required
              >
                {host ? (
                  <option value={host.applicationId}>{host.application}</option>
                ) : (
                  writableApps.map((application) => (
                    <option key={application.id} value={application.id}>{application.name}</option>
                  ))
                )}
              </select>
            </Field>
          </div>

          {noWritableApps && (
            <p className="text-sm text-danger" role="alert">No writable application is assigned to your account.</p>
          )}
          {autoTLSLocked && (
            <p className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-5 text-muted">
              Primary domain and aliases cannot be changed while automatic TLS is active. Other settings can still be edited normally.
            </p>
          )}
          <p className="text-xs text-muted">
            WebSocket upgrades are forwarded automatically. Existing TLS, additional backends, and advanced policies are preserved on save.
          </p>
        </div>

        <details className="group border-t">
          <summary className="flex cursor-pointer list-none items-center justify-between px-5 py-4 text-sm font-bold">
            <span className="flex items-center gap-2">
              <SlidersHorizontal className="size-4" /> Advanced settings
              {advancedSummary && <span className="font-normal text-xs text-muted">({advancedSummary})</span>}
            </span>
            <ChevronDown className="size-4 text-muted transition-transform group-open:rotate-180" />
          </summary>
          <div className="space-y-6 border-t bg-background/35 p-5">
            <div className="grid gap-4 md:grid-cols-3 md:items-end">
              {host && (
                <label className="flex h-10 items-center gap-3 text-sm font-semibold">
                  <input defaultChecked={host.enabled} name="enabled" type="checkbox" /> Route enabled
                </label>
              )}
              <label className="flex h-10 items-center gap-3 text-sm font-semibold">
                <input defaultChecked={host?.securityHeaders ?? true} name="securityHeaders" type="checkbox" /> Add safe security headers
              </label>
              <Field label="Maximum request body">
                <div className="relative">
                  <input className="field pr-12" defaultValue={host?.maxBodySizeMb ?? 10} max="10240" min="1" name="maxBodySizeMb" type="number" />
                  <span className="pointer-events-none absolute inset-y-0 right-3 grid place-items-center text-xs text-muted">MB</span>
                </div>
              </Field>
            </div>

            {host && (
              <section data-certificate className="rounded-lg border bg-surface p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="flex items-center gap-2 text-sm font-bold"><Lock className="size-4" /> TLS certificate</p>
                      <Badge tone={certificateProblem || host.tls.status === 'failed' ? 'danger' : host.tls.ready ? 'success' : 'warning'}>
                        {certificateProblem || (host.tls.mode === 'custom' ? 'custom' : host.tls.ready ? 'configured' : host.tls.status || 'off')}
                      </Badge>
                    </div>
                    {host.tls.mode === 'custom' ? (
                      <p className="text-xs text-muted">Custom certificate configured on the gateway. Automatic Let’s Encrypt issuance is disabled to preserve it.</p>
                    ) : (
                      <>
                        <p className="text-xs text-muted">
                          {host.tls.error
                            ? `Last certificate request failed: ${host.tls.error}`
                            : certificateProblem
                              ? 'Check the certificate on the gateway before relying on HTTPS.'
                              : host.tls.ready
                                ? `HTTPS configured on port 443${host.tls.redirectHttp ? ' with HTTP to HTTPS redirect' : ' (HTTP redirect off)'}.`
                                : 'Issue a Let’s Encrypt certificate after DNS points to this server.'}
                        </p>
                        {host.certificateInfo?.exists && host.certificateInfo.expiresAt && (
                          <p className="font-mono text-[11px] text-muted">
                            {formatCertificateExpiry(host.certificateInfo.expiresAt, checkedAt)}
                          </p>
                        )}
                      </>
                    )}
                  </div>
                  {host.tls.mode !== 'custom' && canManageSecurity && (
                    <div className="flex flex-col items-start gap-2 sm:items-end">
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          className="field min-w-56"
                          disabled={disabled}
                          onChange={(event) => setCertEmail(event.target.value)}
                          aria-label="Certificate contact email"
                          placeholder="admin@example.com"
                          type="email"
                          value={certEmail}
                        />
                        <Button
                          disabled={disabled || hostEdited || !certEmail.trim() || !host.enabled}
                          onClick={() => onCertificate?.(certEmail, redirectHTTP)}
                          type="button"
                          variant="secondary"
                        >
                          {host.tls.ready ? 'Check renewal' : 'Request certificate'}
                        </Button>
                      </div>
                      <label className="flex items-center gap-2 text-xs font-semibold text-muted">
                        <input
                          checked={redirectHTTP}
                          disabled={disabled}
                          onChange={(event) => setRedirectHTTP(event.target.checked)}
                          type="checkbox"
                        />
                        Redirect HTTP to HTTPS on certificate request
                      </label>
                      {hostEdited && <p className="text-xs text-muted">Save host changes before requesting a certificate.</p>}
                      {!host.enabled && <p className="text-[11px] text-muted">Enable this route before requesting a certificate.</p>}
                    </div>
                  )}
                </div>
              </section>
            )}

            <fieldset className="space-y-3 border-t pt-4">
              <legend className="text-sm font-bold">IP access rules</legend>
              <p className="text-xs leading-5 text-muted">
                Enter IPs or CIDRs separated by commas or new lines. Deny rules run first.
                Leave Allow empty to accept everyone else. For LAN only, enter your LAN subnet under Allow.
              </p>
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Allow">
                  <textarea className="field min-h-20 py-2 font-mono" readOnly={!canManageSecurity} value={allow} onChange={(event) => setAllow(event.target.value)} placeholder="192.168.1.0/24" />
                </Field>
                <Field label="Deny">
                  <textarea className="field min-h-20 py-2 font-mono" readOnly={!canManageSecurity} value={deny} onChange={(event) => setDeny(event.target.value)} placeholder="192.168.1.50" />
                </Field>
              </div>
              {!canManageSecurity && <p className="text-xs text-muted">Security permission required to edit IP rules.</p>}
              {accessChanged && <Button type="button" onClick={() => { setAllow(originalAllow); setDeny(originalDeny) }}>Reset IP rules</Button>}
            </fieldset>

            <section className="border-t pt-6">
              <SectionTitle icon={Server} title="Backend pool" description="Most homelab services only need one backend. Add extra backends only when replicating the same service." />
              <div className="mt-4 space-y-3">
                {backends.map((backend, index) => (
                  <div className="grid gap-3 rounded-lg border bg-surface p-3 md:grid-cols-[1fr_100px_110px_auto] md:items-end" key={index}>
                    {index === 0 ? (
                      <Field label="Primary backend (synced above)">
                        <input className="field font-mono text-sm text-muted" readOnly type="text" value={primaryBackendURL || 'Enter destination above'} />
                      </Field>
                    ) : (
                      <Field label={`Backend ${index + 1} URL`}>
                        <input className="field font-mono text-sm" onChange={(event) => updateBackend(index, { url: event.target.value })} placeholder="http://192.168.1.12:8080" required type="url" value={backend.url} />
                      </Field>
                    )}
                    <Field label="Weight">
                      <input className="field" max="100" min="1" onChange={(event) => updateBackend(index, { weight: Number(event.target.value) })} type="number" value={backend.weight} />
                    </Field>
                    <label className="flex h-10 items-center gap-2 text-sm font-semibold">
                      <input checked={backend.backup} disabled={backends.length === 1 && !backend.backup} onChange={(event) => updateBackend(index, { backup: event.target.checked })} type="checkbox" /> Backup only
                    </label>
                    {index > 0 && (
                      <Button aria-label={`Remove backend ${index + 1}`} onClick={() => { setHostEdited(true); setBackends((current) => current.filter((_, backendIndex) => backendIndex !== index)) }} type="button" variant="ghost">
                        <Trash2 className="size-4" />
                      </Button>
                    )}
                  </div>
                ))}
              </div>
              <div className="mt-3 flex flex-wrap items-end gap-3">
                <Button onClick={() => { setHostEdited(true); setBackends((current) => [...current, defaultBackend()]) }} type="button"><Plus className="size-4" /> Add backend</Button>
                <Field label="Load balancing">
                  <select className="field min-w-44" defaultValue={host?.loadBalancing ?? 'round_robin'} name="loadBalancing">
                    <option value="round_robin">Round robin</option>
                    <option value="least_conn">Least connections</option>
                    <option value="ip_hash">IP hash</option>
                  </select>
                </Field>
              </div>
            </section>

            <section className="grid gap-4 border-t pt-6 md:grid-cols-2">
              <div className="rounded-lg border bg-surface p-4">
                <label className="flex items-center justify-between gap-4 text-sm font-bold">
                  Rate limiting
                  <input checked={rateLimitEnabled} onChange={(event) => setRateLimitEnabled(event.target.checked)} type="checkbox" />
                </label>
                <div className="mt-4 grid grid-cols-3 gap-3">
                  <Field label="Requests"><input className="field" defaultValue={host?.rateLimit.requests || 60} disabled={!rateLimitEnabled} min="1" name="rateRequests" type="number" /></Field>
                  <Field label="Period"><select className="field" defaultValue={host?.rateLimit.periodSeconds || 60} disabled={!rateLimitEnabled} name="ratePeriod"><option value="60">Minute</option><option value="1">Second</option></select></Field>
                  <Field label="Burst"><input className="field" defaultValue={host?.rateLimit.burst ?? 20} disabled={!rateLimitEnabled} min="0" name="rateBurst" type="number" /></Field>
                </div>
              </div>
              <div className="rounded-lg border bg-surface p-4">
                <Field label="Web application firewall">
                  <select className="field" onChange={(event) => setWafMode(event.target.value as typeof wafMode)} value={wafMode}>
                    <option value="off">Off</option>
                    <option value="detect">Detect only</option>
                    <option value="block">Block requests</option>
                  </select>
                </Field>
                <p className="mt-3 text-xs leading-5 text-muted">Requires ModSecurity and OWASP CRS rules installed on the gateway host.</p>
                {wafMode !== 'off' && <div className="mt-3"><Field label="Paranoia level"><input className="field" defaultValue={host?.waf.paranoiaLevel || 1} max="4" min="1" name="wafParanoia" type="number" /></Field></div>}
              </div>
            </section>
          </div>
        </details>

        <div className="flex flex-col gap-3 border-t px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            {localError ? (
              <p className="text-sm text-danger" role="alert">{localError}</p>
            ) : error ? (
              <p className="text-sm text-danger" role="alert">{error instanceof APIError ? error.message : 'Unable to save proxy host'}</p>
            ) : (
              <p className="text-xs text-muted">Save validates and applies the complete NGINX configuration.</p>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {host && (
              <Button disabled={disabled || (!canManageSecurity && Boolean(originalAllow || originalDeny))} onClick={onDelete} type="button">
                <Trash2 className="size-4" /> Delete
              </Button>
            )}
            <Button disabled={disabled} onClick={onCancel} type="button">Cancel</Button>
            <Button disabled={disabled || noWritableApps} type="submit" variant="primary">
              {host ? <Pencil className="size-4" /> : <Plus className="size-4" />} {disabled ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </div>
      </form>
    </Card>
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
    <div className="grid min-h-72 place-items-center p-8 text-center">
      <div>
        <div className="mx-auto grid size-12 place-items-center rounded-xl border bg-background"><Network className="size-5" /></div>
        <h3 className="mt-4 font-bold">No proxy hosts yet</h3>
        <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-muted">Add a domain and point it to an internal IP and port. NGINX configuration validates and applies automatically.</p>
      </div>
    </div>
  )
}

function ActionBanner({
  action,
  deployments,
  hosts,
}: {
  action: LastAction
  deployments?: Deployment[]
  hosts?: ProxyHost[]
}) {
  if (action.kind === 'delete') {
    const liveDeployment = deployments?.find((item) => item.id === action.deployment.id) ?? action.deployment
    const status = liveDeployment.status
    const failed = status === 'failed' || status === 'rolled_back'
    const waiting = pendingDeploymentStatuses.has(status)
    return (
      <Card className={`border-l-4 p-4 ${failed ? 'border-l-red-500' : waiting ? 'border-l-amber-400' : 'border-l-emerald-400'}`}>
        <p className="text-sm font-bold">
          {status === 'rolled_back'
            ? `Deleted ${action.domain} from database, gateway rolled back`
            : failed
              ? `Deleted ${action.domain} from database, gateway rejected removal`
              : waiting
                ? `Deleted ${action.domain} from database, removal pending`
                : status === 'superseded'
                  ? `Deleted ${action.domain}; superseded by a newer revision`
                  : `Deleted ${action.domain}`}
        </p>
        <p className="mt-1 text-xs leading-5 text-muted">
          {failed
            ? `${liveDeployment.errorMessage ? `${liveDeployment.errorMessage} ` : ''}The route may still be active on the previous NGINX revision. Check Overview to retry once resolved.`
            : waiting
              ? 'Existing traffic remains on the last valid revision until NGINX validates and reloads.'
              : status === 'superseded'
                ? 'A newer gateway configuration revision will apply the final state.'
                : 'Route removed from the active NGINX configuration.'}
        </p>
        {failed && (
          <Link className="mt-2 inline-block text-xs font-semibold underline" to="/">Open Overview</Link>
        )}
      </Card>
    )
  }

  const currentHost = hosts?.find((host) => host.id === action.result.proxyHost.id) ?? action.result.proxyHost
  const liveDeployment = deployments?.find((item) => item.id === action.result.deployment.id) ?? action.result.deployment
  const deploymentStatus = liveDeployment.status
  const failed = deploymentStatus === 'failed' || deploymentStatus === 'rolled_back'
  const waiting = pendingDeploymentStatuses.has(deploymentStatus) || (!failed && ['applying', 'retrying', 'pending'].includes(currentHost.configurationStatus) && deploymentStatus !== 'succeeded')
  const succeeded = deploymentStatus === 'succeeded' || (deploymentStatus === 'superseded' && currentHost.configurationStatus === 'active')
  return (
    <Card className={`border-l-4 p-4 ${failed ? 'border-l-red-500' : waiting || !succeeded ? 'border-l-amber-400' : 'border-l-emerald-400'}`}>
      <p className="text-sm font-bold">
        {deploymentStatus === 'rolled_back'
          ? 'Host saved, gateway rolled back'
          : failed
            ? 'Host saved, gateway rejected configuration'
            : waiting
              ? 'Host saved, waiting for gateway'
              : deploymentStatus === 'superseded' && !succeeded
                ? 'Host saved; superseded by a newer revision'
                : currentHost.enabled
                  ? 'Host active'
                  : 'Host saved (disabled)'}
      </p>
      <p className="mt-1 text-xs leading-5 text-muted">
        {failed
          ? liveDeployment.errorMessage || currentHost.configurationError || 'Check Overview to inspect and retry.'
          : waiting
            ? 'Existing traffic remains on the last valid revision while the gateway validates and retries automatically.'
            : deploymentStatus === 'superseded' && !succeeded
              ? 'A newer gateway configuration revision will apply the final state.'
              : currentHost.enabled
                ? `${currentHost.primaryDomain} is active on the gateway.`
                : `${currentHost.primaryDomain} is applied as disabled.`}
      </p>
      {failed && (
        <Link className="mt-2 inline-block text-xs font-semibold underline" to="/">Open Overview</Link>
      )}
    </Card>
  )
}

function GatewayDeploymentBanner({ deployment }: { deployment: Deployment }) {
  const failed = deployment.status === 'failed'
  return (
    <Card className={`border-l-4 p-4 ${failed ? 'border-l-red-500' : 'border-l-amber-400'}`}>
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
    </Card>
  )
}

function ConfigurationBadge({ host }: { host: ProxyHost }) {
  const labels: Record<ProxyHost['configurationStatus'], string> = {
    active: 'active',
    applying: 'applying',
    failed: 'failed',
    pending: 'pending',
    retrying: 'retrying',
  }
  const tone = host.configurationStatus === 'active' ? 'success' : host.configurationStatus === 'failed' ? 'danger' : 'warning'
  return <Badge title={host.configurationError} tone={tone}>{labels[host.configurationStatus]}</Badge>
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="text-sm font-semibold">{label}<span className="mt-2 block">{children}</span></label>
}

function formatCertificateExpiry(expiresAt: string, checkedAt: number) {
  const date = new Date(expiresAt)
  if (Number.isNaN(date.getTime())) {
    return `Expires ${expiresAt}`
  }
  const days = Math.ceil((date.getTime() - checkedAt) / (1000 * 60 * 60 * 24))
  const formatted = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' }).format(date)
  return date.getTime() <= checkedAt ? `Expired on ${formatted} UTC` : `Expires ${formatted} UTC (${days}d remaining)`
}

async function invalidateGatewayQueries(queryClient: QueryClient) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['proxy-hosts'] }),
    queryClient.invalidateQueries({ queryKey: ['overview'] }),
    queryClient.invalidateQueries({ queryKey: ['deployments'] }),
  ])
}
