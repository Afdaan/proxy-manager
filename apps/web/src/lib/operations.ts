import type { OperationsHost } from '../api/client'

export type SSLFilterState = 'all' | 'expiring' | 'valid' | 'expired' | 'inactive'

export interface SSLSummary {
  bucket: Exclude<SSLFilterState, 'all'>
  label: string
  tone: 'neutral' | 'success' | 'warning' | 'danger'
  daysRemaining: number | null
  expiryText: string
  renewalLabel: string
}

export function classifyHostSSL(host: OperationsHost, nowMs: number): SSLSummary {
  const cert = host.certificateInfo
  const renewalLabel =
    host.tlsMode === 'custom'
      ? 'Custom'
      : host.tlsMode === 'off'
        ? 'Off'
        : host.tlsStatus === 'failed'
          ? 'Failed'
          : host.tlsStatus === 'pending'
            ? 'Pending'
            : 'Automatic'

  if (host.tlsStatus === 'failed') {
    return { bucket: 'inactive', label: 'Failed', tone: 'danger', daysRemaining: null, expiryText: '-', renewalLabel }
  }
  if (host.tlsStatus === 'pending') {
    return { bucket: 'inactive', label: 'Pending', tone: 'warning', daysRemaining: null, expiryText: '-', renewalLabel }
  }
  if (host.tlsMode === 'off') {
    return { bucket: 'inactive', label: 'Off', tone: 'neutral', daysRemaining: null, expiryText: '-', renewalLabel }
  }
  if (!cert) {
    return { bucket: 'inactive', label: 'Unknown', tone: 'neutral', daysRemaining: null, expiryText: '-', renewalLabel }
  }
  if (!cert.exists) {
    return { bucket: 'inactive', label: 'Missing', tone: 'danger', daysRemaining: null, expiryText: '-', renewalLabel }
  }
  if (!cert.expiresAt) {
    return { bucket: 'inactive', label: 'Unknown', tone: 'neutral', daysRemaining: null, expiryText: '-', renewalLabel }
  }

  const expiryMs = Date.parse(cert.expiresAt)
  if (Number.isNaN(expiryMs)) {
    return { bucket: 'inactive', label: 'Unknown', tone: 'neutral', daysRemaining: null, expiryText: cert.expiresAt, renewalLabel }
  }

  const days = Math.ceil((expiryMs - nowMs) / (1000 * 60 * 60 * 24))
  const formatted = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(expiryMs))

  if (expiryMs <= nowMs) {
    return {
      bucket: 'expired',
      label: 'Expired',
      tone: 'danger',
      daysRemaining: days,
      expiryText: `${formatted} UTC (${Math.abs(days)}d ago)`,
      renewalLabel,
    }
  }
  if (days <= 30) {
    return {
      bucket: 'expiring',
      label: 'Expiring soon',
      tone: 'warning',
      daysRemaining: days,
      expiryText: `${formatted} UTC (${days}d left)`,
      renewalLabel,
    }
  }
  return {
    bucket: 'valid',
    label: 'Valid',
    tone: 'success',
    daysRemaining: days,
    expiryText: `${formatted} UTC (${days}d left)`,
    renewalLabel,
  }
}

export function formatUptimePercent(value?: number): string {
  if (typeof value !== 'number' || Number.isNaN(value)) return '-'
  const clamped = Math.max(0, Math.min(100, value))
  return Number.isInteger(clamped) ? `${clamped}%` : `${clamped.toFixed(1)}%`
}
