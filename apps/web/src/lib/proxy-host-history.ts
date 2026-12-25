import type { ProxyHostDetail, ProxyHostHistorySite, UpstreamInput } from '../api/client'

export interface HistoryDiffItem {
  field: string
  current: string
  snapshot: string
}

function formatUpstreams(upstreams: UpstreamInput[]): string {
  return upstreams
    .map((u) => {
      const flags: string[] = []
      if (u.weight !== 1) flags.push(`w=${u.weight}`)
      if (u.backup) flags.push('backup')
      return flags.length ? `${u.url} (${flags.join(', ')})` : u.url
    })
    .join(', ')
}

function formatRateLimit(rateLimit: ProxyHostHistorySite['rateLimit']): string {
  if (!rateLimit.enabled) return 'Off'
  const unit = rateLimit.periodSeconds === 1 ? 's' : 'min'
  return `${rateLimit.requests}/${unit}, burst ${rateLimit.burst}`
}

function formatWaf(waf: ProxyHostHistorySite['waf']): string {
  if (waf.mode === 'off') return 'Off'
  return `${waf.mode} (PL${waf.paranoiaLevel || 1})`
}

function formatAccess(access: { allowedCidrs?: string[]; deniedCidrs?: string[] }): string {
  const allow = [...(access.allowedCidrs ?? [])].sort()
  const deny = [...(access.deniedCidrs ?? [])].sort()
  if (!allow.length && !deny.length) return 'Open'
  const parts: string[] = []
  if (allow.length) parts.push(`Allow: ${allow.join(', ')}`)
  if (deny.length) parts.push(`Deny: ${deny.join(', ')}`)
  return parts.join('; ')
}

export function diffProxyHostSnapshot(current: ProxyHostDetail, snapshot: ProxyHostHistorySite): HistoryDiffItem[] {
  const diffs: HistoryDiffItem[] = []
  const add = (field: string, cur: string, snap: string) => {
    if (cur !== snap) diffs.push({ field, current: cur, snapshot: snap })
  }

  add('Name', current.name, snapshot.name)

  const currentDomains = [current.primaryDomain, ...(current.domainAliases ?? [])].join(', ')
  const snapshotDomains = snapshot.domains.join(', ')
  add('Domains', currentDomains, snapshotDomains)

  add('Backends', formatUpstreams(current.upstreams), formatUpstreams(snapshot.upstreams))
  add('Load balancing', current.loadBalancing.replace('_', ' '), snapshot.loadBalancing.replace('_', ' '))
  add('Rate limit', formatRateLimit(current.rateLimit), formatRateLimit(snapshot.rateLimit))
  add('WAF', formatWaf(current.waf), formatWaf(snapshot.waf))
  add('IP rules', formatAccess(current.access), formatAccess(snapshot.access))
  add('Security headers', current.securityHeaders ? 'On' : 'Off', snapshot.securityHeaders ? 'On' : 'Off')
  add('Max body size', `${current.maxBodySizeMb} MB`, `${snapshot.maxBodySizeMb} MB`)

  return diffs
}
