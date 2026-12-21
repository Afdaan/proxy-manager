import type { CreateProxyHostInput, Deployment, ProxyHost } from '../api/client'

export type CertificateOptions = { email: string; redirectHttp: boolean }

export function certificateForNewHost(
  host: Pick<ProxyHost, 'id' | 'version' | 'configurationStatus' | 'enabled'>,
  deployment: Deployment['status'],
  options?: CertificateOptions,
) {
  if (!options || !host.enabled || deployment !== 'succeeded' || host.configurationStatus !== 'active') return
  return { id: host.id, version: host.version, ...options }
}

export function mergeSavedHost(hosts: ProxyHost[], host: ProxyHost, access?: CreateProxyHostInput['access']) {
  // Mutation responses omit the list's computed IP restriction flag.
  const accessRestricted = access
    ? Boolean(access.allowedCidrs.length || access.deniedCidrs.length)
    : hosts.find((item) => item.id === host.id)?.accessRestricted ?? host.accessRestricted
  return [{ ...host, accessRestricted }, ...hosts.filter((item) => item.id !== host.id)]
}

export interface DestinationFields {
  scheme: 'http' | 'https'
  host: string
  port: string
}

export function parseUpstreamURL(rawURL?: string): DestinationFields {
  if (!rawURL) {
    return { scheme: 'http', host: '', port: '' }
  }
  try {
    const parsed = new URL(rawURL)
    const scheme = parsed.protocol === 'https:' ? 'https' : 'http'
    const host = parsed.hostname.replace(/^\[|\]$/g, '')
    return { scheme, host, port: parsed.port }
  } catch {
    return { scheme: 'http', host: '', port: '' }
  }
}

export function isIPv6Literal(host: string): boolean {
  try {
    return new URL(`http://[${host}]`).hostname.startsWith('[')
  } catch {
    return false
  }
}

export function buildUpstreamURL(scheme: 'http' | 'https', rawHost: string, rawPort: string): string {
  const host = rawHost.trim().replace(/^\[|\]$/g, '')
  if (!host) {
    return ''
  }
  const formattedHost = host.includes(':') && isIPv6Literal(host) ? `[${host}]` : host
  const port = rawPort.trim()
  return port ? `${scheme}://${formattedHost}:${port}` : `${scheme}://${formattedHost}`
}

export function splitEntries(raw: string): string[] {
  return raw.split(/[\s,]+/).map((value) => value.trim()).filter(Boolean)
}
