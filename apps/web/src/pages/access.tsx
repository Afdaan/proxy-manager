import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, KeyRound, Pencil, Plus, RefreshCw, Search, Shield, X } from 'lucide-react'
import { useMemo, useState, type FormEvent, type ReactNode } from 'react'

import {
  APIError,
  createManagedUser,
  getAccessOverview,
  getCurrentUser,
  resetManagedUserPassword,
  updateManagedUser,
  type AccessOverview,
  type ManagedUser,
} from '../api/client'
import { Alert } from '../components/ui/alert'
import { Avatar, AvatarFallback } from '../components/ui/avatar'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Checkbox } from '../components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog'
import { Empty } from '../components/ui/empty'
import { Input } from '../components/ui/input'
import { Label } from '../components/ui/label'
import { Select, SelectItem } from '../components/ui/select'
import { Skeleton } from '../components/ui/skeleton'
import { Spinner } from '../components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs'
import { Tooltip, TooltipProvider } from '../components/ui/tooltip'
import { cn } from '../lib/utils'
import { WorkspacePanel } from './workspace-panel'

const noneValue = '__none__'
type AccessTab = 'users' | 'workspaces' | 'audit'

export function AccessPage() {
  const sessionQuery = useQuery({ queryKey: ['session'], queryFn: getCurrentUser })
  const [tab, setTab] = useState<AccessTab>('users')

  if (sessionQuery.isPending) return <AccessSkeleton />
  if (sessionQuery.isError) return <ErrorState error={sessionQuery.error} retry={() => void sessionQuery.refetch()} />

  const admin = sessionQuery.data.platformAdmin
  if (!admin) {
    return (
      <div className="page-enter space-y-5">
        <header>
          <h2 className="text-2xl font-semibold tracking-[-0.03em] sm:text-3xl">Access</h2>
        </header>
        <WorkspacePanel userId={sessionQuery.data.id} admin={false} />
      </div>
    )
  }

  return (
    <Tabs value={tab} onValueChange={(value) => setTab(value as AccessTab)} className="page-enter">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="text-2xl font-semibold tracking-[-0.03em] sm:text-3xl">Access</h2>
        <TabsList>
          <TabsTrigger value="users">Users</TabsTrigger>
          <TabsTrigger value="workspaces">Workspaces</TabsTrigger>
          <TabsTrigger value="audit">Audit &amp; roles</TabsTrigger>
        </TabsList>
      </header>
      <TabsContent value="users">
        <UsersTab onOpenWorkspaces={() => setTab('workspaces')} sessionUserID={sessionQuery.data.id} />
      </TabsContent>
      <TabsContent value="workspaces">
        <WorkspacePanel userId={sessionQuery.data.id} admin />
      </TabsContent>
      <TabsContent value="audit">
        <AuditAndRolesTab sessionUserID={sessionQuery.data.id} />
      </TabsContent>
    </Tabs>
  )
}

function UsersTab({ onOpenWorkspaces, sessionUserID }: { onOpenWorkspaces: () => void; sessionUserID: string }) {
  const queryClient = useQueryClient()
  const accessQuery = useQuery({
    queryKey: ['access-overview', sessionUserID],
    queryFn: getAccessOverview,
  })
  const [search, setSearch] = useState('')
  const [dialogMode, setDialogMode] = useState<'create' | string | null>(null)
  const [banner, setBanner] = useState('')

  const users = accessQuery.data?.users
  const filteredUsers = useMemo(() => {
    const rows = users ?? []
    const query = search.trim().toLowerCase()
    if (!query) return rows
    return rows.filter((user) =>
      [
        user.displayName,
        user.email,
        user.platformAdmin ? 'admin' : '',
        ...user.memberships.flatMap((m) => [m.applicationName, m.roleName]),
      ].some((value) => value.toLowerCase().includes(query)),
    )
  }, [users, search])

  if (accessQuery.isPending) return <AccessSkeleton />
  if (accessQuery.isError) return <ErrorState error={accessQuery.error} retry={() => void accessQuery.refetch()} />

  const overview = accessQuery.data
  const activeCount = overview.users.filter((user) => user.enabled).length
  const disabledCount = overview.users.length - activeCount
  const adminCount = overview.users.filter((user) => user.platformAdmin && user.enabled).length
  const editingUser = dialogMode && dialogMode !== 'create'
    ? overview.users.find((user) => user.id === dialogMode)
    : undefined

  return (
    <div className="space-y-5">
      <Card className="grid divide-y sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
        <StatCell label="Total users" value={overview.users.length} />
        <StatCell className="sm:border-l lg:border-l-0" label="Active" value={activeCount} />
        <StatCell className="sm:border-t lg:border-t-0" label="Disabled" value={disabledCount} />
        <StatCell className="sm:border-t sm:border-l lg:border-t-0 lg:border-l-0" label="Platform admins" value={adminCount} />
      </Card>

      {banner && (
        <Alert className="flex items-center justify-between gap-3" role="status" variant="success">
          <span>{banner}</span>
          <Button aria-label="Dismiss notification" onClick={() => setBanner('')} size="icon" variant="ghost">
            <X className="size-4" />
          </Button>
        </Alert>
      )}

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b px-5 py-3">
          <div className="flex min-w-44 flex-1 items-center gap-2.5 rounded-md px-1 focus-within:ring-2 focus-within:ring-accent/30">
            <Search className="size-4 shrink-0 text-muted" />
            <Input
              aria-label="Search users"
              className="h-8 flex-1 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search name, email, or workspace…"
              value={search}
            />
            {search && (
              <Button aria-label="Clear search" className="size-6 px-0" onClick={() => setSearch('')} variant="ghost">
                <X className="size-4" />
              </Button>
            )}
          </div>
          <span className="text-xs font-medium text-muted tabular-nums">
            {filteredUsers.length} {filteredUsers.length === 1 ? 'user' : 'users'}
          </span>
          <Button onClick={() => { setBanner(''); setDialogMode('create') }} size="sm" variant="primary">
            <Plus className="size-3.5" /> Add user
          </Button>
        </div>

        {filteredUsers.length === 0 ? (
          <Empty className="min-h-48 text-sm">
            <p className="text-muted">No users match your search.</p>
            <Button onClick={() => setSearch('')} size="sm">Clear search</Button>
          </Empty>
        ) : (
          <TooltipProvider delayDuration={350}>
            <Table aria-label="User directory">
              <TableHeader className="bg-background/50">
                <TableRow>
                  <TableHead className="pl-5">User</TableHead>
                  <TableHead className="hidden md:table-cell">Workspaces</TableHead>
                  <TableHead className="w-28">Status</TableHead>
                  <TableHead className="w-16 pr-5 text-right"><span className="sr-only">Edit</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredUsers.map((user) => (
                  <TableRow key={user.id}>
                    <TableCell className={`pl-5 ${user.enabled ? '' : 'opacity-65'}`}>
                      <div className="flex items-center gap-3">
                        <Avatar className="size-8">
                          <AvatarFallback>{initials(user.displayName)}</AvatarFallback>
                        </Avatar>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="truncate font-semibold">{user.displayName}</p>
                            {user.id === sessionUserID && <Badge>You</Badge>}
                            {user.platformAdmin && (
                              <Badge>
                                <Shield className="size-3" /> Admin
                              </Badge>
                            )}
                          </div>
                          <p className="truncate font-mono text-xs text-muted">{user.email}</p>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      {user.memberships.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {user.memberships.map((membership) => (
                            <Badge key={membership.applicationId}>
                              {membership.applicationName}: {membership.roleName}
                            </Badge>
                          ))}
                        </div>
                      ) : (
                        <span className="text-xs text-muted">
                          {user.platformAdmin ? 'All workspaces (platform admin)' : 'No workspace access'}
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      {user.enabled ? (
                        <span className="text-xs font-medium text-muted">Active</span>
                      ) : (
                        <Badge tone="danger">Disabled</Badge>
                      )}
                    </TableCell>
                    <TableCell className="pr-5 text-right">
                      <Tooltip content="Edit user">
                        <Button
                          aria-label={`Edit ${user.displayName}`}
                          onClick={() => { setBanner(''); setDialogMode(user.id) }}
                          size="icon"
                          variant="ghost"
                        >
                          <Pencil className="size-4" />
                        </Button>
                      </Tooltip>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TooltipProvider>
        )}
      </Card>

      {dialogMode === 'create' && (
        <UserDialog
          onClose={() => setDialogMode(null)}
          onOpenWorkspaces={() => { setDialogMode(null); onOpenWorkspaces() }}
          onSaved={async (message) => {
            await queryClient.invalidateQueries()
            setDialogMode(null)
            setBanner(message)
          }}
          overview={overview}
          sessionUserID={sessionUserID}
        />
      )}

      {editingUser && (
        <UserDialog
          key={`${editingUser.id}-${editingUser.version}`}
          onClose={() => setDialogMode(null)}
          onOpenWorkspaces={() => { setDialogMode(null); onOpenWorkspaces() }}
          onSaved={async (message) => {
            await queryClient.invalidateQueries()
            setDialogMode(null)
            setBanner(message)
          }}
          overview={overview}
          sessionUserID={sessionUserID}
          user={editingUser}
        />
      )}
    </div>
  )
}

function UserDialog({
  onClose,
  onOpenWorkspaces,
  onSaved,
  overview,
  sessionUserID,
  user,
}: {
  onClose: () => void
  onOpenWorkspaces: () => void
  onSaved: (message: string) => Promise<void>
  overview: AccessOverview
  sessionUserID: string
  user?: ManagedUser
}) {
  const [displayName, setDisplayName] = useState(user?.displayName ?? '')
  const [email, setEmail] = useState(user?.email ?? '')
  const [tempPassword, setTempPassword] = useState('')
  const [resetPassword, setResetPassword] = useState('')
  const [workspaceID, setWorkspaceID] = useState(noneValue)
  const [roleID, setRoleID] = useState(noneValue)
  const [platformAdmin, setPlatformAdmin] = useState(user?.platformAdmin ?? false)
  const [enabled, setEnabled] = useState(user?.enabled ?? true)
  const isCurrentUser = user?.id === sessionUserID

  const dirty = !user
    || displayName.trim() !== user.displayName
    || email.trim() !== user.email
    || platformAdmin !== user.platformAdmin
    || enabled !== user.enabled

  const saveMutation = useMutation({
    mutationFn: async () => {
      const input = { displayName: displayName.trim(), email: email.trim(), platformAdmin }
      if (!user) {
        const memberships = workspaceID !== noneValue && roleID !== noneValue
          ? [{ applicationId: workspaceID, roleId: roleID }]
          : []
        return createManagedUser({ ...input, password: tempPassword, memberships })
      }
      const memberships = user.memberships.map(({ applicationId, roleId }) => ({ applicationId, roleId }))
      return updateManagedUser(user.id, { ...input, enabled, memberships, version: user.version })
    },
    onSuccess: async (savedUser) => {
      await onSaved(user ? `Updated ${savedUser.displayName}.` : `Created account for ${savedUser.displayName}.`)
    },
  })

  const passwordMutation = useMutation({
    mutationFn: () => resetManagedUserPassword(user?.id ?? '', resetPassword),
    onSuccess: async () => {
      setResetPassword('')
      await onSaved(`Password reset for ${user?.displayName ?? 'user'}.`)
    },
  })

  const busy = saveMutation.isPending || passwordMutation.isPending

  function submitProfile(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    saveMutation.mutate()
  }

  function submitPassword(event: FormEvent) {
    event.preventDefault()
    if (busy || resetPassword.length < 12) return
    passwordMutation.mutate()
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent className="max-w-lg" onInteractOutside={(event) => event.preventDefault()}>
        <header className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b bg-surface px-5 py-4">
          <div className="min-w-0">
            <DialogTitle className="text-base font-semibold tracking-tight">
              {user ? `Edit ${user.displayName}` : 'Add user'}
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-xs text-muted">
              {user
                ? 'Update profile details, platform role, or reset password.'
                : 'Create a new account with a temporary password.'}
            </DialogDescription>
          </div>
          <Button aria-label="Close dialog" disabled={busy} onClick={onClose} size="icon" variant="ghost">
            <X className="size-4" />
          </Button>
        </header>

        <form onSubmit={submitProfile}>
          <div className="space-y-4 p-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Display name">
                <Input
                  disabled={busy}
                  maxLength={120}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder="Rina Pratama"
                  required
                  value={displayName}
                />
              </Field>
              <Field label="Email address">
                <Input
                  autoComplete="off"
                  disabled={busy}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="user@example.com"
                  required
                  type="email"
                  value={email}
                />
              </Field>
            </div>

            {!user && (
              <>
                <Field hint="12 to 72 characters. The user should change it after signing in." label="Temporary password">
                  <Input
                    autoComplete="new-password"
                    disabled={busy}
                    minLength={12}
                    onChange={(event) => setTempPassword(event.target.value)}
                    required
                    type="password"
                    value={tempPassword}
                  />
                </Field>

                {overview.applications.length > 0 && (
                  <div className="grid gap-4 rounded-lg border bg-background/40 p-3.5 sm:grid-cols-2">
                    <Field label="Initial workspace (optional)">
                      <Select
                        disabled={busy}
                        label="Initial workspace"
                        onValueChange={(value) => {
                          setWorkspaceID(value)
                          if (value === noneValue) setRoleID(noneValue)
                        }}
                        value={workspaceID}
                      >
                        <SelectItem value={noneValue}>None</SelectItem>
                        {overview.applications.map((app) => (
                          <SelectItem key={app.id} value={app.id}>{app.name}</SelectItem>
                        ))}
                      </Select>
                    </Field>
                    <div className={cn(workspaceID === noneValue && 'opacity-50')}>
                      <Field label="Initial role">
                        <Select
                          disabled={busy || workspaceID === noneValue}
                          label="Initial role"
                          onValueChange={setRoleID}
                          value={roleID}
                        >
                          <SelectItem value={noneValue}>No access</SelectItem>
                          {overview.roles.map((role) => (
                            <SelectItem key={role.id} value={role.id}>{role.name}</SelectItem>
                          ))}
                        </Select>
                      </Field>
                    </div>
                  </div>
                )}
              </>
            )}

            <Label
              className={cn(
                'flex items-start gap-3 rounded-lg border p-3',
                isCurrentUser ? 'border-dashed bg-background/25 opacity-55 select-none' : 'bg-background/50',
              )}
            >
              <Checkbox
                checked={platformAdmin}
                className="mt-0.5"
                disabled={busy || isCurrentUser}
                onCheckedChange={(checked) => setPlatformAdmin(checked === true)}
              />
              <span>
                <span className="block text-sm font-semibold">Platform administrator</span>
                <span className="mt-0.5 block text-xs font-normal leading-5 text-muted">
                  {isCurrentUser
                    ? 'You cannot remove your own platform administrator access.'
                    : 'Manage every workspace, user account, and gateway setting.'}
                </span>
              </span>
            </Label>

            {user && (
              <Label
                className={cn(
                  'flex items-start gap-3 rounded-lg border p-3',
                  isCurrentUser ? 'border-dashed bg-background/25 opacity-55 select-none' : 'bg-background/50',
                )}
              >
                <Checkbox
                  checked={enabled}
                  className="mt-0.5"
                  disabled={busy || isCurrentUser}
                  onCheckedChange={(checked) => setEnabled(checked === true)}
                />
                <span>
                  <span className="block text-sm font-semibold">Account enabled</span>
                  <span className="mt-0.5 block text-xs font-normal leading-5 text-muted">
                    {isCurrentUser
                      ? 'You cannot disable your own account.'
                      : 'Disabling immediately revokes every active session.'}
                  </span>
                </span>
              </Label>
            )}

            {user && (
              <div className="rounded-lg border bg-background/40 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold">Workspace memberships</p>
                  <Button className="h-auto px-0 text-xs" onClick={onOpenWorkspaces} type="button" variant="link">
                    Manage in Workspaces <ArrowRight className="size-3" />
                  </Button>
                </div>
                {user.memberships.length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {user.memberships.map((m) => (
                      <Badge key={m.applicationId}>{m.applicationName}: {m.roleName}</Badge>
                    ))}
                  </div>
                ) : (
                  <p className="mt-1.5 text-xs text-muted">
                    {user.platformAdmin ? 'Has platform-wide access across all workspaces.' : 'Not assigned to any workspace.'}
                  </p>
                )}
              </div>
            )}

            {saveMutation.error && (
              <Alert variant="destructive">
                {saveMutation.error instanceof APIError ? saveMutation.error.message : 'Unable to save account.'}
              </Alert>
            )}
          </div>

          <div className="flex justify-end gap-2 border-t bg-surface px-5 py-4">
            <Button disabled={busy} onClick={onClose} type="button">Cancel</Button>
            <Button disabled={busy || !dirty} type="submit" variant="primary">
              {saveMutation.isPending && <Spinner aria-hidden="true" />}
              {saveMutation.isPending ? 'Saving…' : user ? 'Save changes' : 'Create user'}
            </Button>
          </div>
        </form>

        {user && (
          <form className="border-t bg-background/35 p-5" onSubmit={submitPassword}>
            <div className="flex items-center gap-2 text-sm font-semibold">
              <KeyRound className="size-4 text-muted" />
              <span>Reset password</span>
            </div>
            <p className="mt-1 text-xs text-muted">
              Set a new temporary password (minimum 12 characters). Existing profile changes above are not saved by this action.
            </p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <Input
                aria-label="New password"
                autoComplete="new-password"
                className="flex-1"
                disabled={busy}
                minLength={12}
                onChange={(event) => setResetPassword(event.target.value)}
                placeholder="New password (12+ characters)"
                type="password"
                value={resetPassword}
              />
              <Button disabled={busy || resetPassword.length < 12} type="submit">
                {passwordMutation.isPending && <Spinner aria-hidden="true" />}
                {passwordMutation.isPending ? 'Resetting…' : 'Reset password'}
              </Button>
            </div>
            {passwordMutation.error && (
              <Alert className="mt-3" variant="destructive">
                {passwordMutation.error instanceof APIError ? passwordMutation.error.message : 'Unable to reset password.'}
              </Alert>
            )}
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

function AuditAndRolesTab({ sessionUserID }: { sessionUserID: string }) {
  const accessQuery = useQuery({
    queryKey: ['access-overview', sessionUserID],
    queryFn: getAccessOverview,
  })

  if (accessQuery.isPending) return <AccessSkeleton />
  if (accessQuery.isError) return <ErrorState error={accessQuery.error} retry={() => void accessQuery.refetch()} />

  return (
    <div className="space-y-5">
      <AuditTrail logs={accessQuery.data.auditLogs} />
      <RolePolicy roles={accessQuery.data.roles} />
    </div>
  )
}

function AuditTrail({ logs }: { logs: AccessOverview['auditLogs'] }) {
  return (
    <Card className="overflow-hidden">
      <div className="border-b px-5 py-4">
        <h3 className="text-sm font-semibold">Recent audit trail</h3>
        <p className="mt-0.5 text-xs text-muted">Latest changes across user accounts, workspaces, and gateway configuration.</p>
      </div>
      {logs.length === 0 ? (
        <Empty className="min-h-40 text-sm text-muted">No audited changes yet.</Empty>
      ) : (
        <Table className="min-w-[680px]">
          <TableHeader className="bg-background/50">
            <TableRow>
              <TableHead className="pl-5">Time</TableHead>
              <TableHead>Actor</TableHead>
              <TableHead>Action</TableHead>
              <TableHead className="pr-5">Source</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {logs.map((log) => (
              <TableRow key={log.id}>
                <TableCell className="pl-5 font-mono text-xs whitespace-nowrap text-muted tabular-nums">
                  {formatDate(log.createdAt)}
                </TableCell>
                <TableCell className="font-medium">{log.actorEmail}</TableCell>
                <TableCell><Badge>{log.action.replaceAll('.', ' ')}</Badge></TableCell>
                <TableCell className="pr-5 font-mono text-xs text-muted">{log.sourceIp || 'local'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  )
}

function RolePolicy({ roles }: { roles: AccessOverview['roles'] }) {
  return (
    <Card className="overflow-hidden">
      <div className="border-b px-5 py-4">
        <h3 className="text-sm font-semibold">Workspace role permissions</h3>
        <p className="mt-0.5 text-xs text-muted">Reference of built-in permissions per workspace role.</p>
      </div>
      <div className="grid gap-px bg-border sm:grid-cols-2 xl:grid-cols-4">
        {roles.map((role) => (
          <div className="bg-surface p-5" key={role.id}>
            <p className="text-sm font-semibold">{role.name}</p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {role.permissions.map((permission) => <Badge key={permission}>{permission}</Badge>)}
            </div>
          </div>
        ))}
      </div>
    </Card>
  )
}

function StatCell({ className = '', label, value }: { className?: string; label: string; value: number }) {
  return (
    <div className={`px-5 py-4 ${className}`}>
      <p className="text-xs font-medium text-muted">{label}</p>
      <p className="mt-1.5 text-2xl font-semibold tracking-[-0.03em] tabular-nums">{value}</p>
    </div>
  )
}

function Field({ children, hint, label }: { children: ReactNode; hint?: string; label: string }) {
  return (
    <Label className="grid gap-1.5 text-sm font-semibold">
      <span>{label}</span>
      {children}
      {hint && <span className="text-xs font-normal leading-5 text-muted">{hint}</span>}
    </Label>
  )
}

function ErrorState({ error, retry }: { error: Error; retry: () => void }) {
  const message = error instanceof APIError ? error.message : 'Unable to load access control.'
  return (
    <Alert variant="destructive" className="flex flex-wrap items-center justify-between gap-3">
      <span>{message}</span>
      <Button onClick={retry} size="sm"><RefreshCw className="size-3.5" /> Retry</Button>
    </Alert>
  )
}

function AccessSkeleton() {
  return (
    <div className="space-y-5" role="status" aria-label="Loading access control">
      <span className="sr-only">Loading access control…</span>
      <Skeleton className="h-20 rounded-xl" />
      <Skeleton className="h-80 rounded-xl" />
    </div>
  )
}

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}
