import { describe, expect, it } from 'vitest'

import type { ProxyHostDetail, ProxyHostHistorySite } from '../api/client'
import { isIPLiteralURL } from './proxy-host-form'
import { diffProxyHostSnapshot } from './proxy-host-history'

const baseHost: ProxyHostDetail = {
  id: 'host-1',
  applicationId: 'app-1',
  application: 'Production',
  name: 'App',
  enabled: true,
  primaryDomain: 'app.example.com',
  domainAliases: ['www.app.example.com'],
  upstreams: [{ url: 'http://192.168.1.10:3000', weight: 1, maxFails: 3, failAfterSeconds: 10, backup: false }],
  loadBalancing: 'round_robin',
  tls: { mode: 'automatic', ready: true, redirectHttp: true },
  rateLimit: { enabled: false, requests: 60, periodSeconds: 60, burst: 20, rejectStatus: 429, noDelay: true },
  waf: { mode: 'off', paranoiaLevel: 1 },
  geo: { mode: 'off' },
  access: { allowedCidrs: [], deniedCidrs: [] },
  securityHeaders: true,
  maxBodySizeMb: 10,
  version: 3,
}

const baseSnapshot: ProxyHostHistorySite = {
  name: 'App',
  domains: ['app.example.com', 'www.app.example.com'],
  upstreams: [{ url: 'http://192.168.1.10:3000', weight: 1, maxFails: 3, failAfterSeconds: 10, backup: false }],
  loadBalancing: 'round_robin',
  rateLimit: { enabled: false, requests: 60, periodSeconds: 60, burst: 20, rejectStatus: 429, noDelay: true },
  waf: { mode: 'off', paranoiaLevel: 1 },
  access: { allowedCidrs: [], deniedCidrs: [] },
  securityHeaders: true,
  maxBodySizeMb: 10,
}

describe('isIPLiteralURL', () => {
  it('accepts IPv4 and IPv6 http/https URLs and rejects hostnames', () => {
    expect(isIPLiteralURL('http://192.168.1.10:8080')).toBe(true)
    expect(isIPLiteralURL('https://10.0.0.1')).toBe(true)
    expect(isIPLiteralURL('http://[fd00::1]:8080')).toBe(true)
    expect(isIPLiteralURL('http://nas.local:8080')).toBe(false)
    expect(isIPLiteralURL('http://999.1.1.1:80')).toBe(false)
    expect(isIPLiteralURL('ftp://192.168.1.10')).toBe(false)
    expect(isIPLiteralURL('')).toBe(false)
  })
})

describe('diffProxyHostSnapshot', () => {
  it('returns empty list when snapshot matches current host', () => {
    expect(diffProxyHostSnapshot(baseHost, baseSnapshot)).toEqual([])
  })

  it('reports changed fields against current host', () => {
    const diffs = diffProxyHostSnapshot(baseHost, {
      ...baseSnapshot,
      upstreams: [{ url: 'http://192.168.1.11:3000', weight: 1, maxFails: 3, failAfterSeconds: 10, backup: false }],
      waf: { mode: 'block', paranoiaLevel: 2 },
      maxBodySizeMb: 50,
    })
    expect(diffs.map((d) => d.field)).toEqual(['Backends', 'WAF', 'Max body size'])
    expect(diffs[0]).toEqual({
      field: 'Backends',
      current: 'http://192.168.1.10:3000',
      snapshot: 'http://192.168.1.11:3000',
    })
  })
})
