export interface User {
  id: string
  email: string
  displayName: string
  platformAdmin: boolean
}

export interface ApplicationRole {
  id: string
  name: string
  permissions: string[]
}

export interface UserMembership {
  applicationId: string
  applicationName: string
  roleId: string
  roleName: string
}

export interface ManagedUser extends User {
  enabled: boolean
  memberships: UserMembership[]
  version: number
  createdAt: string
  lastLoginAt?: string
}

export interface AccessAuditLog {
  id: number
  actorEmail: string
  action: string
  resourceType: string
  resourceId?: string
  sourceIp?: string
  details: Record<string, unknown>
  createdAt: string
}

export interface AccessOverview {
  applications: Application[]
  roles: ApplicationRole[]
  users: ManagedUser[]
  auditLogs: AccessAuditLog[]
}

export interface ManagedUserInput {
  email: string
  displayName: string
  platformAdmin: boolean
  memberships: Array<{ applicationId: string; roleId: string }>
}

export interface FeatureStatus {
  id: string
  name: string
  status: 'foundation' | 'planned' | 'renderer-ready' | 'schema-ready'
}

export interface SystemOverview {
  agentStatus: 'online' | 'offline'
  proxyHosts: number
  certificates: number
  blockedToday: number
  features: FeatureStatus[]
}

export interface Application {
  id: string
  name: string
  slug: string
  canWrite: boolean
  canDelete: boolean
  canManageSecurity: boolean
  canManageMembers: boolean
  canPublish: boolean
  allowSSL: boolean
}

export interface ProxyHostList {
  proxyHosts: ProxyHost[]
  pendingRemovals: string[]
}

export interface ProxyHost {
  tlsStatus?: string
  geoRestricted?: boolean
  createdBy?: string
  createdById?: string
  lastModifiedBy?: string
  id: string
  applicationId: string
  application: string
  name: string
  enabled: boolean
  primaryDomain: string
  upstreamUrl: string
  upstreamCount: number
  loadBalancing: 'round_robin' | 'least_conn' | 'ip_hash'
  tlsMode: string
  wafMode: string
  accessRestricted: boolean
  rateLimitEnabled: boolean
  canWrite: boolean
  configurationStatus: 'pending' | 'applying' | 'retrying' | 'active' | 'failed'
  configurationError?: string
  version: number
}

export interface UpstreamInput {
  url: string
  weight: number
  maxFails: number
  failAfterSeconds: number
  backup: boolean
}

export interface CreateProxyHostInput {
  access?: { allowedCidrs: string[]; deniedCidrs: string[] }
  applicationId: string
  name: string
  primaryDomain: string
  domainAliases: string[]
  upstreams: UpstreamInput[]
  loadBalancing: ProxyHost['loadBalancing']
  rateLimit: {
    enabled: boolean
    requests: number
    periodSeconds: 1 | 60
    burst: number
    rejectStatus: number
    noDelay: boolean
  }
  waf: {
    mode: 'off' | 'detect' | 'block'
    paranoiaLevel: number
    excludedRuleIds?: string[]
  }
  securityHeaders: boolean
  maxBodySizeMb: number
}

export interface CertificateInfo {
  exists: boolean
  expiresAt?: string
  notBefore?: string
  domains?: string[]
  issuer?: string
}

export interface ProxyHostDetail {
  id: string
  applicationId: string
  application: string
  name: string
  enabled: boolean
  primaryDomain: string
  domainAliases: string[]
  upstreams: UpstreamInput[]
  loadBalancing: ProxyHost['loadBalancing']
  tls: { mode: string; email?: string; ready: boolean; status?: string; error?: string; redirectHttp: boolean }
  certificateInfo?: CertificateInfo
  rateLimit: CreateProxyHostInput['rateLimit']
  waf: CreateProxyHostInput['waf']
  geo: { mode: 'off' | 'allow' | 'block'; countries?: string[] }
  access: { allowedCidrs?: string[]; deniedCidrs?: string[] }
  securityHeaders: boolean
  maxBodySizeMb: number
  version: number
}

export type UpdateProxyHostInput = Omit<CreateProxyHostInput, 'applicationId'> & {
  enabled: boolean
  version: number
}

export interface Deployment {
  activeGeneration?: number
  actor?: string
  workspace?: string
  domain?: string
  trigger?: string
  id: string
  generation: number
  revision: string
  status: 'queued' | 'validating' | 'applying' | 'retrying' | 'succeeded' | 'failed' | 'superseded' | 'rolled_back'
  errorMessage?: string
  startedAt?: string
  finishedAt?: string
  createdAt: string
}

export interface CreateProxyHostResult {
  proxyHost: ProxyHost
  deployment: Deployment
}

export interface UpstreamHealthCheck {
  url: string
  status: 'online' | 'offline' | 'degraded'
  latencyMs: number
  httpStatus?: number
  message?: string
  checkedAt: string
}

export interface ProxyHostHistorySite {
  name: string
  domains: string[]
  upstreams: UpstreamInput[]
  loadBalancing: ProxyHost['loadBalancing']
  rateLimit: CreateProxyHostInput['rateLimit']
  waf: CreateProxyHostInput['waf']
  access: { allowedCidrs?: string[]; deniedCidrs?: string[] }
  securityHeaders: boolean
  maxBodySizeMb: number
}

export interface ProxyHostHistoryEntry {
  generation: number
  createdAt: string
  site: ProxyHostHistorySite
}

export interface OperationsHealthEvent {
  status: string
  at: string
}

export interface OperationsHostHealth {
  status: 'online' | 'offline' | 'degraded' | 'unknown' | 'disabled'
  checkedAt?: string
  latencyMs?: number
  uptime24h?: number
  uptime7d?: number
  events?: OperationsHealthEvent[]
}

export interface OperationsHost extends ProxyHost {
  health: OperationsHostHealth
  certificateInfo?: CertificateInfo
}

export interface OperationsOverview {
  hosts: OperationsHost[]
}

export interface ProxyHostDiagnosticsResult {
  check: UpstreamHealthCheck
  dns: {
    a: string[]
    aaaa: string[]
    cname: string
  }
  headers: Record<string, string>
  redirects: string[]
  chain: CertificateInfo[]
  notice?: string
}

export class APIError extends Error {
  status: number
  code: string

  constructor(message: string, status: number, code = 'request_failed') {
    super(message)
    this.status = status
    this.code = code
  }
}

export async function login(email: string, password: string): Promise<User> {
  const result = await request<{ user: User }>('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  })
  return result.user
}

export async function logout(): Promise<void> {
  await request<void>('/api/v1/auth/logout', { method: 'POST' })
}

export async function getCurrentUser(): Promise<User> {
  const result = await request<{ user: User }>('/api/v1/auth/me')
  return result.user
}

function workspaceQuery(id: string) {
  return id ? '?workspaceId=' + encodeURIComponent(id) : ''
}

export function getSystemOverview(workspaceId: string): Promise<SystemOverview> {
  return request<SystemOverview>('/api/v1/overview' + workspaceQuery(workspaceId))
}

export async function getApplications(): Promise<Application[]> {
  const result = await request<{ applications: Application[] }>('/api/v1/applications')
  return result.applications
}

export function getProxyHosts(workspaceId: string) {
  return request<ProxyHostList>('/api/v1/proxy-hosts' + workspaceQuery(workspaceId))
}

export function createProxyHost(input: CreateProxyHostInput): Promise<CreateProxyHostResult> {
  return request<CreateProxyHostResult>('/api/v1/proxy-hosts', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function getHostRequests(id: string, workspaceId: string) {
  return request<{
    enabled: boolean
    entries?: Array<{ time: string; host: string; method: string; status: number; seconds: number }>
  }>(`/api/v1/proxy-hosts/${encodeURIComponent(id)}/requests` + workspaceQuery(workspaceId))
}

export async function getProxyHost(proxyHostId: string, workspaceId: string): Promise<ProxyHostDetail> {
  const result = await request<{ proxyHost: ProxyHostDetail; certificateInfo?: CertificateInfo }>(`/api/v1/proxy-hosts/${encodeURIComponent(proxyHostId)}` + workspaceQuery(workspaceId))
  return { ...result.proxyHost, certificateInfo: result.certificateInfo }
}

export function updateProxyHost(proxyHostId: string, input: UpdateProxyHostInput): Promise<CreateProxyHostResult> {
  return request<CreateProxyHostResult>(`/api/v1/proxy-hosts/${encodeURIComponent(proxyHostId)}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  })
}

export function deleteProxyHost(proxyHostId: string, version: number): Promise<Deployment> {
  return request<{ deployment: Deployment }>(`/api/v1/proxy-hosts/${encodeURIComponent(proxyHostId)}`, {
    method: 'DELETE',
    body: JSON.stringify({ version }),
  }).then((result) => result.deployment)
}

export function testProxyHostConnection(input: {
  applicationId: string
  primaryDomain: string
  url: string
}): Promise<{ checks: UpstreamHealthCheck[] }> {
  return request<{ checks: UpstreamHealthCheck[] }>('/api/v1/proxy-hosts/test-connection', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function checkProxyHostHealth(proxyHostId: string): Promise<{ checks: UpstreamHealthCheck[] }> {
  return request<{ checks: UpstreamHealthCheck[] }>(`/api/v1/proxy-hosts/${encodeURIComponent(proxyHostId)}/health`, {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

export function getProxyHostHistory(proxyHostId: string, workspaceId: string): Promise<{ history: ProxyHostHistoryEntry[] }> {
  return request<{ history: ProxyHostHistoryEntry[] }>(
    `/api/v1/proxy-hosts/${encodeURIComponent(proxyHostId)}/history` + workspaceQuery(workspaceId),
  )
}

export function rollbackProxyHost(
  proxyHostId: string,
  input: { generation: number; version: number },
): Promise<CreateProxyHostResult> {
  return request<CreateProxyHostResult>(`/api/v1/proxy-hosts/${encodeURIComponent(proxyHostId)}/rollback`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function getOperations(workspaceId: string): Promise<OperationsOverview> {
  return request<OperationsOverview>('/api/v1/operations' + workspaceQuery(workspaceId))
}

export function runProxyHostDiagnostics(
  proxyHostId: string,
  index: number,
): Promise<ProxyHostDiagnosticsResult> {
  return request<ProxyHostDiagnosticsResult>(`/api/v1/proxy-hosts/${encodeURIComponent(proxyHostId)}/diagnostics`, {
    method: 'POST',
    body: JSON.stringify({ index }),
  })
}

export async function getDeployments(): Promise<Deployment[]> {
  const result = await request<{ deployments: Deployment[] }>('/api/v1/deployments')
  return result.deployments
}

export interface WorkspacePolicy {
  unrestricted: boolean
  allowedNetworks: string[]
  allowedPorts: string[]
  allowedDomains: string[]
  allowSSL: boolean
}

interface WorkspacePolicyResult {
  policy: WorkspacePolicy | null
  version: number
  protectedNetworks: string[]
  hostnameBackends: string[]
  conflicts: string[]
}

export function getWorkspacePolicy(id: string) {
  return request<WorkspacePolicyResult>(`/api/v1/workspaces/${encodeURIComponent(id)}/policy`)
}

export function updateWorkspacePolicy(id: string, input: { policy: WorkspacePolicy; version: number }, preview: boolean) {
  return request<WorkspacePolicyResult>(`/api/v1/workspaces/${encodeURIComponent(id)}/policy${preview ? '/preview' : ''}`, {
    method: preview ? 'POST' : 'PUT',
    body: JSON.stringify(input),
  })
}

export interface WorkspaceMember {
  email: string
  displayName: string
  roleId: string
  enabled: boolean
  version: number
}

export function createWorkspace(input: { name: string; slug: string; ownerEmail: string; unrestricted: boolean }) {
  return request<{ id: string }>('/api/v1/workspaces', { method: 'POST', body: JSON.stringify(input) })
}

export function renameWorkspace(id: string, name: string) {
  return request<void>(`/api/v1/workspaces/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ name }) })
}

export function getWorkspaceMembers(id: string) {
  return request<{ members: WorkspaceMember[]; roles: ApplicationRole[] }>(`/api/v1/workspaces/${encodeURIComponent(id)}/members`)
}

export function setWorkspaceMember(id: string, input: Pick<WorkspaceMember, 'email' | 'roleId' | 'version'>) {
  return request<void>(`/api/v1/workspaces/${encodeURIComponent(id)}/members`, { method: 'PUT', body: JSON.stringify(input) })
}

export function getAccessOverview(): Promise<AccessOverview> {
  return request<AccessOverview>('/api/v1/admin/access')
}

export async function createManagedUser(input: ManagedUserInput & { password: string }): Promise<ManagedUser> {
  const result = await request<{ user: ManagedUser }>('/api/v1/admin/users', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return result.user
}

export async function updateManagedUser(
  userId: string,
  input: ManagedUserInput & { enabled: boolean; version: number },
): Promise<ManagedUser> {
  const result = await request<{ user: ManagedUser }>(`/api/v1/admin/users/${encodeURIComponent(userId)}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  })
  return result.user
}

export function resetManagedUserPassword(userId: string, password: string): Promise<void> {
  return request<void>(`/api/v1/admin/users/${encodeURIComponent(userId)}/password`, {
    method: 'POST',
    body: JSON.stringify({ password }),
  })
}

export async function createDeployment(): Promise<Deployment> {
  const result = await request<{ deployment: Deployment }>('/api/v1/deployments', { method: 'POST' })
  return result.deployment
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('Accept', 'application/json')
  if (init.body) {
    headers.set('Content-Type', 'application/json')
  }
  if (init.method && !['GET', 'HEAD'].includes(init.method)) {
    const csrfToken = readCookie('proxy_manager_csrf')
    if (csrfToken) {
      headers.set('X-CSRF-Token', csrfToken)
    }
  }

  const response = await fetch(path, { ...init, headers })
  if (!response.ok) {
    if ((response.status === 401 || response.status === 403) && !path.startsWith('/api/v1/auth/') && path !== '/api/v1/applications') {
      window.dispatchEvent(new Event('access-denied'))
    }
    const error = (await response.json().catch(() => null)) as { code?: string; error?: string } | null
    throw new APIError(error?.error ?? `Request failed with ${response.status}`, response.status, error?.code)
  }
  if (response.status === 204) {
    return undefined as T
  }
  return response.json() as Promise<T>
}

function readCookie(name: string): string | undefined {
  const prefix = `${encodeURIComponent(name)}=`
  const cookie = document.cookie.split('; ').find((value) => value.startsWith(prefix))
  return cookie ? decodeURIComponent(cookie.slice(prefix.length)) : undefined
}
export function requestAutomaticCertificate(
  proxyHostId: string,
  email: string,
  version: number,
  redirectHttp?: boolean,
): Promise<CreateProxyHostResult> {
  return request<CreateProxyHostResult>(`/api/v1/proxy-hosts/${encodeURIComponent(proxyHostId)}/certificate`, {
    method: 'POST',
    body: JSON.stringify({ email, version, redirectHttp }),
  })
}

interface ProtectedNetworks {
  version: number
  networks: string[]
}

export function getProtectedNetworks() {
  return request<ProtectedNetworks>('/api/v1/admin/protected-networks')
}

export function saveProtectedNetworks(input: ProtectedNetworks) {
  return request<ProtectedNetworks>('/api/v1/admin/protected-networks', {
    method: 'PUT',
    body: JSON.stringify(input),
  })
}
