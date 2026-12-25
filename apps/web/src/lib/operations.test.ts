import { describe, expect, it } from 'vitest'

import type { OperationsHost } from '../api/client'
import { classifyHostSSL, formatUptimePercent } from './operations'

const baseHost: OperationsHost = {
  id: 'h1',
  applicationId: 'a1',
  application: 'Prod',
  name: 'App',
  enabled: true,
  primaryDomain: 'app.example.com',
  upstreamUrl: 'http://192.168.1.10:8080',
  upstreamCount: 1,
  loadBalancing: 'round_robin',
  tlsMode: 'automatic',
  wafMode: 'off',
  accessRestricted: false,
  rateLimitEnabled: false,
  canWrite: true,
  configurationStatus: 'active',
  version: 1,
  health: { status: 'online' },
}

describe('classifyHostSSL', () => {
  const now = Date.parse('2026-12-25T00:00:00Z')

  it('classifies valid, expiring soon, expired, and inactive hosts', () => {
    const valid = classifyHostSSL({
      ...baseHost,
      certificateInfo: { exists: true, expiresAt: '2027-03-01T00:00:00Z' },
    }, now)
    expect(valid.bucket).toBe('valid')
    expect(valid.tone).toBe('success')

    const expiring = classifyHostSSL({
      ...baseHost,
      certificateInfo: { exists: true, expiresAt: '2027-01-10T00:00:00Z' },
    }, now)
    expect(expiring.bucket).toBe('expiring')
    expect(expiring.tone).toBe('warning')

    const expired = classifyHostSSL({
      ...baseHost,
      certificateInfo: { exists: true, expiresAt: '2026-12-20T00:00:00Z' },
    }, now)
    expect(expired.bucket).toBe('expired')
    expect(expired.tone).toBe('danger')

    const off = classifyHostSSL({ ...baseHost, tlsMode: 'off' }, now)
    expect(off.bucket).toBe('inactive')
    expect(off.label).toBe('Off')
  })

  it('distinguishes undefined certificateInfo, exists:false, and invalid expiry', () => {
    const unknown = classifyHostSSL({ ...baseHost, certificateInfo: undefined }, now)
    expect(unknown.bucket).toBe('inactive')
    expect(unknown.label).toBe('Unknown')
    expect(unknown.tone).toBe('neutral')

    const missing = classifyHostSSL({ ...baseHost, certificateInfo: { exists: false } }, now)
    expect(missing.bucket).toBe('inactive')
    expect(missing.label).toBe('Missing')
    expect(missing.tone).toBe('danger')

    const invalidExpiry = classifyHostSSL({
      ...baseHost,
      certificateInfo: { exists: true, expiresAt: 'not-a-date' },
    }, now)
    expect(invalidExpiry.bucket).toBe('inactive')
    expect(invalidExpiry.label).toBe('Unknown')
    expect(invalidExpiry.tone).toBe('neutral')
  })
})

describe('formatUptimePercent', () => {
  it('formats sampled percentages and clamps to 0-100', () => {
    expect(formatUptimePercent(undefined)).toBe('-')
    expect(formatUptimePercent(100)).toBe('100%')
    expect(formatUptimePercent(99.84)).toBe('99.8%')
    expect(formatUptimePercent(-5)).toBe('0%')
    expect(formatUptimePercent(105)).toBe('100%')
  })
})
