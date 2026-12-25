import { createRootRoute, createRoute, createRouter } from '@tanstack/react-router'

import { AppShell } from './components/app-shell'
import { AccessPage } from './pages/access'
import { DashboardPage } from './pages/dashboard'
import { OperationsPage, type OperationsTab } from './pages/operations'
import { ProxyHostsPage } from './pages/proxy-hosts'
import { SecurityPage } from './pages/security'

const validOperationsTabs = new Set<OperationsTab>(['health', 'ssl', 'diagnostics'])

const rootRoute = createRootRoute({ component: AppShell })
const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: DashboardPage })
const proxyHostsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/proxy-hosts', component: ProxyHostsPage })
const operationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/operations',
  validateSearch: (search: Record<string, unknown>): { tab?: OperationsTab; host?: string } => ({
    tab: typeof search.tab === 'string' && validOperationsTabs.has(search.tab as OperationsTab)
      ? (search.tab as OperationsTab)
      : undefined,
    host: typeof search.host === 'string' && search.host.trim() ? search.host.trim() : undefined,
  }),
  component: OperationsPage,
})
const securityRoute = createRoute({ getParentRoute: () => rootRoute, path: '/security', component: SecurityPage })
const accessRoute = createRoute({ getParentRoute: () => rootRoute, path: '/access', component: AccessPage })

const routeTree = rootRoute.addChildren([indexRoute, proxyHostsRoute, operationsRoute, securityRoute, accessRoute])

export const router = createRouter({ routeTree })

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
