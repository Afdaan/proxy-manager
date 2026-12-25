import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, Outlet, useLocation } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { WorkspaceContext } from '../lib/workspace'
import { Select, SelectItem } from './ui/select'
import { Activity, AlertTriangle, Boxes, HeartPulse, LogOut, Network, RefreshCw, ShieldCheck, UsersRound } from 'lucide-react'

import { APIError, getApplications, getCurrentUser, logout } from '../api/client'
import { cn } from '../lib/utils'
import { LoginPage } from '../pages/login'
import { ThemeToggle } from './theme-toggle'
import { Alert } from './ui/alert'
import { Avatar, AvatarFallback } from './ui/avatar'
import { Button } from './ui/button'
import { Card } from './ui/card'
import { Empty } from './ui/empty'
import { IndeterminateProgress } from './ui/progress'
import { Skeleton } from './ui/skeleton'
import { Spinner } from './ui/spinner'
import { Tooltip, TooltipProvider } from './ui/tooltip'

const navigation = [
  { to: '/', label: 'Overview', icon: Activity },
  { to: '/proxy-hosts', label: 'Proxy hosts', icon: Network },
  { to: '/operations', label: 'Operations', icon: HeartPulse },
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
    return (
      <div className="grid min-h-screen place-items-center px-4">
        <div className="flex items-center gap-2.5 text-sm text-muted" role="status">
          <Spinner aria-hidden="true" />
          <span>Checking session…</span>
        </div>
      </div>
    )
  }
  if (sessionQuery.error instanceof APIError && sessionQuery.error.status === 401) {
    return <LoginPage />
  }
  if (sessionQuery.isError) {
    return (
      <main className="grid min-h-screen place-items-center px-4">
        <Card className="page-enter w-full max-w-sm p-6 text-center">
          <div className="mx-auto grid size-11 place-items-center rounded-lg border border-danger/30 bg-danger/10 text-danger">
            <AlertTriangle className="size-5" />
          </div>
          <h1 className="mt-4 text-base font-semibold">Control plane unavailable</h1>
          <p className="mt-1.5 text-sm text-muted">Unable to reach the Proxy Manager API. Check that the server is running.</p>
          <Button className="mt-5 w-full" onClick={() => void sessionQuery.refetch()} variant="primary">
            <RefreshCw className="size-4" /> Retry connection
          </Button>
        </Card>
      </main>
    )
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
    <div className="min-h-screen lg:grid lg:grid-cols-[14.5rem_minmax(0,1fr)]">
      <aside className="sticky top-0 hidden h-dvh border-r bg-surface lg:flex lg:flex-col">
        <Brand />
        <nav className="flex-1 space-y-0.5 px-2.5 py-3" aria-label="Primary navigation">
          {visibleNavigation.map(({ to, label, icon: Icon }) => (
            <Link
              key={to}
              to={to}
              activeOptions={{ exact: to === '/' }}
              className="flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors"
              activeProps={{ className: 'bg-surface-strong font-semibold text-foreground' }}
              inactiveProps={{ className: 'font-medium text-muted hover:bg-surface-strong/60 hover:text-foreground' }}
            >
              <Icon className="size-4 shrink-0" />
              {label}
            </Link>
          ))}
        </nav>
        <div className="border-t p-2.5">
          <TooltipProvider delayDuration={350}>
            <div className="flex items-center gap-2.5 rounded-md px-2 py-1.5">
              <Avatar className="size-7">
                <AvatarFallback>{userInitials(user.displayName)}</AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-foreground">{user.displayName}</p>
                <p className="truncate text-[11px] text-muted">{user.email}</p>
              </div>
              <Tooltip content="Sign out">
                <Button
                  aria-label="Sign out"
                  className="size-8 shrink-0"
                  disabled={logoutMutation.isPending}
                  onClick={() => logoutMutation.mutate()}
                  size="icon"
                  variant="ghost"
                >
                  {logoutMutation.isPending ? <Spinner aria-hidden="true" /> : <LogOut className="size-4" />}
                </Button>
              </Tooltip>
            </div>
          </TooltipProvider>
        </div>
      </aside>

      <div className="min-w-0">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b bg-background/85 px-4 backdrop-blur-md md:px-8">
          {saving && (
            <div data-slot="app-progress" className="absolute inset-x-0 bottom-0">
              <IndeterminateProgress aria-label="Saving changes" />
            </div>
          )}
          <div className="flex min-w-0 items-center gap-3">
            <div className="lg:hidden"><Brand compact /></div>
            {accessPage || !apps.length ? (
              <h1 className="truncate text-sm font-semibold">{accessPage ? 'Access' : window.location.host}</h1>
            ) : apps.length === 1 ? (
              <span className="truncate text-sm font-semibold">{apps[0].name}</span>
            ) : (
              <Select label="Current workspace" className="max-w-60 bg-surface" disabled={saving} value={workspaceId || 'all'} onValueChange={setSelected}>
                {all && <SelectItem value="all">All Workspaces</SelectItem>}
                {apps.map((app) => <SelectItem value={app.id} key={app.id}>{app.name}</SelectItem>)}
              </Select>
            )}
          </div>
          <TooltipProvider delayDuration={350}>
            <div className="flex shrink-0 items-center gap-1.5">
              <ThemeToggle />
              <div className="lg:hidden">
                <Tooltip content="Sign out">
                  <Button
                    aria-label="Sign out"
                    disabled={logoutMutation.isPending}
                    onClick={() => logoutMutation.mutate()}
                    size="icon"
                    variant="ghost"
                  >
                    {logoutMutation.isPending ? <Spinner aria-hidden="true" /> : <LogOut className="size-4" />}
                  </Button>
                </Tooltip>
              </div>
            </div>
          </TooltipProvider>
        </header>

        <main className="mx-auto max-w-[1440px] px-4 py-6 pb-24 md:px-8 md:pt-8 lg:pb-8">
          {applications.isPending ? (
            <div className="space-y-6" role="status" aria-label="Loading workspaces">
              <span className="sr-only">Loading workspaces…</span>
              <div className="space-y-2">
                <Skeleton className="h-4 w-48" />
                <Skeleton className="h-9 w-64" />
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Skeleton className="h-24 rounded-xl" />
                <Skeleton className="h-24 rounded-xl" />
                <Skeleton className="h-24 rounded-xl" />
              </div>
              <Skeleton className="h-64 rounded-xl" />
            </div>
          ) : applications.isError ? (
            <Alert variant="destructive" className="flex flex-wrap items-center justify-between gap-3">
              <span>Unable to load workspaces.</span>
              <Button onClick={() => void applications.refetch()}>
                <RefreshCw className="size-4" /> Retry
              </Button>
            </Alert>
          ) : accessPage && canManageAccess ? (
            <Outlet key={JSON.stringify([user.id, user.platformAdmin])} />
          ) : !apps.length || accessPage ? (
            <Card>
              <Empty className="min-h-64" role="status">
                <div className="grid size-11 place-items-center rounded-lg border bg-background text-muted">
                  <Boxes className="size-5" />
                </div>
                <h2 className="font-semibold">No workspace access</h2>
                <p className="max-w-sm text-sm text-muted">Ask a platform administrator to assign you to a workspace.</p>
              </Empty>
            </Card>
          ) : (
            <WorkspaceContext.Provider key={scopeKey} value={{ scopeKey, user, applications: scoped, workspaceId, showGateway: user.platformAdmin && (!workspaceId || !all) }}>
              <Outlet />
            </WorkspaceContext.Provider>
          )}
        </main>

        <nav
          className="fixed inset-x-3 bottom-3 z-30 grid grid-flow-col auto-cols-fr gap-1 rounded-xl border bg-surface/95 p-1 shadow-xl backdrop-blur-md lg:hidden"
          aria-label="Mobile navigation"
        >
          {visibleNavigation.map(({ to, label, icon: Icon }) => (
            <Link
              key={to}
              to={to}
              activeOptions={{ exact: to === '/' }}
              className="flex min-h-12 flex-col items-center justify-center gap-1 rounded-lg text-[10px] font-semibold transition-colors"
              activeProps={{ className: 'bg-surface-strong text-foreground' }}
              inactiveProps={{ className: 'text-muted hover:text-foreground' }}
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

function userInitials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <div className={cn('flex h-14 items-center gap-2.5 border-b px-4', compact && 'h-auto border-0 px-0')}>
      <div className="grid size-7 shrink-0 place-items-center rounded-md bg-foreground text-background">
        <Boxes className="size-4" />
      </div>
      {!compact && (
        <p className="truncate text-sm font-semibold tracking-tight">Proxy Manager</p>
      )}
    </div>
  )
}
