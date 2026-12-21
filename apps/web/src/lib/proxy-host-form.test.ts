import { describe, expect, it } from 'vitest'

import { buildUpstreamURL, certificateForNewHost, isIPv6Literal, mergeSavedHost, parseUpstreamURL, splitEntries } from './proxy-host-form'

describe('proxy-host-form helpers', () => {
  it('requests SSL only for an active new host and preserves the redirect choice', () => {
    const host = { id: 'new', version: 3, enabled: true, configurationStatus: 'active' } as const
    const ssl = { email: 'admin@example.com', redirectHttp: false }
    expect(certificateForNewHost(host, 'succeeded', ssl)).toEqual({ id: 'new', version: 3, ...ssl })
    expect(certificateForNewHost(host, 'succeeded')).toBeUndefined()
    expect(certificateForNewHost(host, 'queued', ssl)).toBeUndefined()
    expect(certificateForNewHost(host, 'failed', ssl)).toBeUndefined()
    expect(certificateForNewHost({ ...host, configurationStatus: 'applying' }, 'succeeded', ssl)).toBeUndefined()
    expect(certificateForNewHost({ ...host, enabled: false }, 'succeeded', ssl)).toBeUndefined()
  })

  it('shows a saved host once, preserving gateway status and unchanged IP rules until refresh', () => {
    const host = {
      id: '1', applicationId: 'a', application: 'Home', name: 'Test', primaryDomain: 'test.example.com',
      enabled: true, upstreamUrl: 'http://nas:8080', upstreamCount: 1, loadBalancing: 'round_robin',
      tlsMode: 'off', wafMode: 'off', rateLimitEnabled: false, accessRestricted: false, canWrite: true,
      configurationStatus: 'applying', version: 1,
    } as const
    const created = mergeSavedHost([], host, { allowedCidrs: ['192.168.1.0/24'], deniedCidrs: [] })
    expect(created).toEqual([{ ...host, accessRestricted: true }])
    const failed = { ...host, version: 2, configurationStatus: 'failed' } as const
    expect(mergeSavedHost(created, failed)).toEqual([{ ...failed, accessRestricted: true }])
    expect(mergeSavedHost(created, failed, { allowedCidrs: [], deniedCidrs: [] })).toEqual([failed])
  })

  it('parses and rebuilds IPv4, hostname, and IPv6 upstream URLs', () => {
    expect(parseUpstreamURL('http://192.168.1.11:8080')).toEqual({
      scheme: 'http',
      host: '192.168.1.11',
      port: '8080',
    })
    expect(buildUpstreamURL('http', '192.168.1.11', '8080')).toBe('http://192.168.1.11:8080')

    expect(parseUpstreamURL('https://proxmox.lan')).toEqual({
      scheme: 'https',
      host: 'proxmox.lan',
      port: '',
    })
    expect(buildUpstreamURL('https', 'proxmox.lan', '')).toBe('https://proxmox.lan')

    expect(parseUpstreamURL('http://[::1]:3000')).toEqual({
      scheme: 'http',
      host: '::1',
      port: '3000',
    })
    expect(buildUpstreamURL('http', '::1', '3000')).toBe('http://[::1]:3000')
    expect(buildUpstreamURL('https', '[fd00::10]', '8443')).toBe('https://[fd00::10]:8443')
    expect(isIPv6Literal('::1')).toBe(true)
    expect(isIPv6Literal('nas:8080')).toBe(false)
    expect(buildUpstreamURL('http', 'nas:8080', '')).toBe('http://nas:8080')
  })

  it('keeps addresses and prefixes intact across lines and commas', () => {
    expect(splitEntries('192.168.1.0/24, 10.0.0.7\n2001:db8::1')).toEqual(['192.168.1.0/24', '10.0.0.7', '2001:db8::1'])
  })

  it('splits comma and whitespace separated aliases cleanly', () => {
    expect(splitEntries('www.example.com,  app.example.com\napi.example.com ')).toEqual([
      'www.example.com',
      'app.example.com',
      'api.example.com',
    ])
    expect(splitEntries('')).toEqual([])
  })
})
