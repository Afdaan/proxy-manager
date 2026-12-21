import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, Outlet, useLocation } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { WorkspaceContext } from '../lib/workspace'
import { Select, SelectItem } from './ui/select'
import { Activity, Boxes, LogOut, Network, ShieldCheck, UsersRound } from 'lucide-react'

import { APIError, getApplications, getCurrentUser, logout } from '../api/client'
import { cn } from '../lib/utils'
import { LoginPage } from '../pages/login'
import { ThemeToggle } from './theme-toggle'
import { Button } from './ui/button'

const navigation = [
  { to: '/', label: 'Overview', icon: Activity },
  { to: '/proxy-hosts', label: 'Proxy hosts', icon: Network },
  { to: '/security', label: 'Security', icon: ShieldCheck },
  { to: '/access', label: 'Access', icon: UsersRound },
] as const

export function AppShell() {
  const client = useQueryClient()
  const accessPage = useLocation({ select: (location) => location.pathname === '/access' })
  const [selected, setSelected] = useState('')
  useEffect(() => {
    function refreshAccess() {
      void client.invalidateQueries({ queryKey: ['session'] })
      void client.invalidateQueries({ queryKey: ['applications'] })
    }
    window.addEventListener('access-denied', refreshAccess)
    return () => window.removeEventListener('access-denied', refreshAccess)
  }, [client])
  const saving = useIsMutating() > 0
  const sessionQuery = useQuery({
    queryKey: ['session'],
    queryFn: getCurrentUser,
    retry: false,
    refetchInterval: (query) => query.state.status === 'success' ? 30000 : false,
    refetchOnWindowFocus: true,
  })
  const applications = useQuery({
    queryKey: ['applications', sessionQuery.data?.id, sessionQuery.data?.platformAdmin],
    queryFn: getApplications,
    enabled: sessionQuery.isSuccess,
    refetchInterval: 30000,
    refetchOnWindowFocus: true,
  })
  const logoutMutation = useMutation({
    mutationFn: logout,
    onSuccess: () => { client.clear(); window.location.reload() },
  })

  if (sessionQuery.isPending) {
    return <div className="grid min-h-screen place-items-center font-mono text-xs text-muted">Checking session…</div>
  }
  if (sessionQuery.error instanceof APIError && sessionQuery.error.status === 401) {
    return <LoginPage />
  }
  if (sessionQuery.isError) {
    return <div className="grid min-h-screen place-items-center text-sm text-danger">Control plane unavailable.</div>
  }

  const user = sessionQuery.data
  const apps = applications.data ?? []
  const all = user.platformAdmin && apps.length > 1
  const workspaceId = apps.some((app) => app.id === selected) ? selected : all ? '' : apps[0]?.id ?? ''
  const scoped = workspaceId ? apps.filter((app) => app.id === workspaceId) : apps
  const scopeKey = JSON.stringify([user.id, user.platformAdmin, workspaceId, scoped])
  const canManageAccess = user.platformAdmin || apps.some((app) => app.canManageMembers)
  const visibleNavigation = navigation.filter((item) => item.to !== '/access' || canManageAccess)

  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[14rem_minmax(0,1fr)]">
      <aside className="sticky top-0 hidden h-dvh border-r bg-surface lg:flex lg:flex-col">
        <Brand />
        <nav className="flex-1 space-y-1 px-3 py-5" aria-label="Primary navigation">
          {visibleNavigation.map(({ to, label, icon: Icon }) => (
            <Link
              key={to}
              to={to}
              activeOptions={{ exact: to === '/' }}
              className="flex h-10 items-center gap-3 rounded-md px-3 text-sm font-semibold text-muted transition-colors hover:bg-surface-strong hover:text-foreground"
              activeProps={{ className: 'bg-accent/10 text-accent' }}
            >
              <Icon className="size-4" />
              {label}
            </Link>
          ))}
        </nav>
      </aside>

      <div className="min-w-0">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b bg-background/90 px-4 backdrop-blur md:px-8">
          {saving && <div className="progress absolute inset-x-0 bottom-0" role="progressbar" aria-label="Saving changes" />}
          <div className="flex min-w-0 items-center gap-2">
            <div className="lg:hidden"><Brand compact /></div>
            {accessPage || !apps.length ? (
              <h1 className="truncate text-sm font-semibold">{accessPage ? 'Access' : window.location.host}</h1>
            ) : apps.length === 1 ? (
              <span className="truncate text-sm font-semibold">{apps[0].name}</span>
            ) : (
              <Select label="Current workspace" className="max-w-60" disabled={saving} value={workspaceId || 'all'} onValueChange={setSelected}>
                {all && <SelectItem value="all">All Workspaces</SelectItem>}
                {apps.map((app) => <SelectItem value={app.id} key={app.id}>{app.name}</SelectItem>)}
              </Select>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="hidden text-xs font-semibold text-muted sm:block">{sessionQuery.data.displayName}</span>
            <ThemeToggle />
            <Button
              aria-label="Sign out"
              disabled={logoutMutation.isPending}
              onClick={() => logoutMutation.mutate()}
              variant="ghost"
            >
              <LogOut className="size-4" />
            </Button>
          </div>
        </header>

        <main className="mx-auto max-w-[1440px] px-4 py-6 pb-24 md:px-8 md:pt-8 lg:pb-8">
          {applications.isPending ? <p role="status">Loading workspaces…</p>
            : applications.isError ? <p role="alert">Unable to load workspaces. <Button onClick={() => void applications.refetch()}>Retry</Button></p>
            : accessPage && canManageAccess ? <Outlet key={JSON.stringify([user.id, user.platformAdmin])} />
            : !apps.length || accessPage ? <p role="status">No access here. Ask a platform administrator for workspace access.</p>
            : (
              <WorkspaceContext.Provider key={scopeKey} value={{ scopeKey, user, applications: scoped, workspaceId, showGateway: user.platformAdmin && (!workspaceId || !all) }}>
                <Outlet />
              </WorkspaceContext.Provider>
            )}
        </main>

        <nav
          className="fixed inset-x-3 bottom-3 z-30 grid grid-flow-col auto-cols-fr rounded-xl border bg-surface/95 p-1 shadow-xl backdrop-blur lg:hidden"
          aria-label="Mobile navigation"
        >
          {visibleNavigation.map(({ to, label, icon: Icon }) => (
            <Link
              key={to}
              to={to}
              activeOptions={{ exact: to === '/' }}
              className="flex min-h-12 flex-col items-center justify-center gap-1 rounded-lg text-[10px] font-bold text-muted"
              activeProps={{ className: 'bg-accent/10 text-accent' }}
            >
              <Icon className="size-4" />
              {label}
            </Link>
          ))}
        </nav>
      </div>
    </div>
  )
}

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <div className={cn('flex h-16 items-center gap-3 border-b px-5', compact && 'h-auto border-0 px-0')}>
      <div className="grid size-9 place-items-center rounded-lg bg-foreground text-background">
        <Boxes className="size-5" />
      </div>
      {!compact && (
        <div>
          <p className="font-bold leading-none">Proxy Manager</p>
        </div>
      )}
    </div>
  )
}
