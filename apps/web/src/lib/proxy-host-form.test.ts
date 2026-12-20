import { describe, expect, it } from 'vitest'

import { buildUpstreamURL, isIPv6Literal, parseUpstreamURL, splitEntries } from './proxy-host-form'

describe('proxy-host-form helpers', () => {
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
