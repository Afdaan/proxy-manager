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

export function parseDomainAliases(raw: string): string[] {
  return raw.split(/[\s,]+/).map((value) => value.trim()).filter(Boolean)
}
