import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Ban, Gauge, Globe2, Network, RefreshCw, ShieldCheck } from 'lucide-react'

import { getProxyHosts, type ProxyHost } from '../api/client'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { buttonVariants } from '../components/ui/button-variants'
import { Card } from '../components/ui/card'
import { Progress } from '../components/ui/progress'
import { Skeleton } from '../components/ui/skeleton'
import { useWorkspace } from '../lib/workspace'

const modules = [
  {
    icon: Gauge,
    enabled: (host: ProxyHost) => host.rateLimitEnabled,
    name: 'Rate limiting',
    description: 'Dedicated request zone per proxy host, with burst and 429 controls.',
  },
  {
    icon: ShieldCheck,
    enabled: (host: ProxyHost) => host.wafMode !== 'off',
    name: 'Web application firewall',
    description: 'ModSecurity and OWASP CRS policy presets: off, detect, and block.',
  },
  {
    icon: Globe2,
    enabled: (host: ProxyHost) => host.geoRestricted,
    name: 'GeoIP policy',
    description: 'Country allow or block rules using the GeoIP2 country variable.',
  },
  {
    icon: Ban,
    enabled: (host: ProxyHost) => host.accessRestricted,
    name: 'Network access',
    description: 'Open Proxy hosts and expand Advanced settings to allow or deny IP addresses and networks.',
  },
]

export function SecurityPage() {
  const { scopeKey, workspaceId } = useWorkspace()
  const hosts = useQuery({
    queryKey: ['proxy-hosts', scopeKey],
    queryFn: () => getProxyHosts(workspaceId),
    select: (data) => data.proxyHosts,
  })
  const total = hosts.data?.length ?? 0

  return (
    <div className="page-enter space-y-5">
      <section className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-3xl font-semibold tracking-[-0.04em]">Security policies</h2>
          <p className="mt-1.5 max-w-2xl text-sm leading-6 text-muted">
            {hosts.isPending
              ? 'Loading host policy summary…'
              : hosts.isError
                ? 'Unable to load hosts.'
                : `Policy settings across ${total} ${total === 1 ? 'proxy host' : 'proxy hosts'}, including disabled hosts.`}
          </p>
        </div>
        <Link className={buttonVariants({ variant: 'secondary' })} to="/proxy-hosts">
          <Network className="size-4" /> Configure on Proxy hosts
        </Link>
      </section>

      {hosts.isError && (
        <Alert variant="destructive" className="flex flex-wrap items-center justify-between gap-3">
          <span>Unable to load proxy host security settings.</span>
          <Button onClick={() => void hosts.refetch()}>
            <RefreshCw className="size-4" /> Retry
          </Button>
        </Alert>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {modules.map(({ icon: Icon, name, description, enabled }) => {
          const activeCount = hosts.data ? hosts.data.filter(enabled).length : 0
          const ratio = total > 0 ? Math.round((activeCount / total) * 100) : 0
          return (
            <Card className="flex flex-col p-5" key={name}>
              <div className="flex items-start justify-between gap-4">
                <div className="grid size-10 shrink-0 place-items-center rounded-lg border bg-background text-muted">
                  <Icon className="size-5" />
                </div>
                {hosts.isPending ? (
                  <Skeleton className="h-5 w-24" />
                ) : hosts.isSuccess ? (
                  <Badge className="tabular-nums" tone={activeCount > 0 ? 'success' : 'neutral'}>
                    {activeCount} of {total} {total === 1 ? 'host' : 'hosts'}
                  </Badge>
                ) : null}
              </div>
              <h3 className="mt-5 font-bold">{name}</h3>
              <p className="mt-1.5 flex-1 text-sm leading-6 text-muted">{description}</p>
              {hosts.isSuccess && (
                <div className="mt-4">
                  <Progress aria-label={`${name} coverage: ${ratio}%`} value={ratio} />
                </div>
              )}
            </Card>
          )
        })}
      </div>

      <Alert variant="warning" role="note" className="p-5">
        <AlertTitle>Network limit</AlertTitle>
        <AlertDescription className="mt-1.5 leading-6">
          Gateway controls reduce application-layer abuse. They cannot recover bandwidth already saturated before traffic reaches NGINX.
        </AlertDescription>
      </Alert>
    </div>
  )
}
