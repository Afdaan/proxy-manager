import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, KeyRound, Plus, RefreshCw, Shield, UserRound, UsersRound } from 'lucide-react'
import { useState, type FormEvent, type ReactNode } from 'react'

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
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Checkbox } from '../components/ui/checkbox'
import { Empty } from '../components/ui/empty'
import { Input } from '../components/ui/input'
import { Label } from '../components/ui/label'
import { Select, SelectItem } from '../components/ui/select'
import { Skeleton } from '../components/ui/skeleton'
import { Spinner } from '../components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs'
import { WorkspacePanel } from './workspace-panel'

const newUserID = 'new'
const noRoleValue = '__none__'

export function AccessPage() {
  const sessionQuery = useQuery({ queryKey: ['session'], queryFn: getCurrentUser })
  const [tab, setTab] = useState<'users' | 'workspaces'>('users')
  if (sessionQuery.isPending) return <AccessSkeleton />
  if (sessionQuery.isError) return <ErrorState error={sessionQuery.error} retry={() => void sessionQuery.refetch()} />

  const admin = sessionQuery.data.platformAdmin
  if (!admin) {
    return (
      <div className="page-enter space-y-5">
        <header>
          <h2 className="text-3xl font-semibold tracking-[-0.04em]">Access</h2>
          <p className="mt-1 text-sm text-muted">Manage members and roles for your workspaces.</p>
        </header>
        <WorkspacePanel userId={sessionQuery.data.id} admin={false} />
      </div>
    )
  }

  return (
    <Tabs value={tab} onValueChange={(value) => setTab(value as 'users' | 'workspaces')} className="page-enter">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-3xl font-semibold tracking-[-0.04em]">Access</h2>
          <p className="mt-1 text-sm text-muted">Manage accounts, workspace memberships, and publishing policies.</p>
        </div>
        <TabsList>
          <TabsTrigger value="users">Users</TabsTrigger>
          <TabsTrigger value="workspaces">Workspaces</TabsTrigger>
        </TabsList>
      </header>
      <TabsContent value="users">
        <UserDirectory sessionUserID={sessionQuery.data.id} />
      </TabsContent>
      <TabsContent value="workspaces">
        <WorkspacePanel userId={sessionQuery.data.id} admin />
      </TabsContent>
    </Tabs>
  )
}

function UserDirectory({ sessionUserID }: { sessionUserID: string }) {
  const queryClient = useQueryClient()
  const accessQuery = useQuery({
    queryKey: ['access-overview', sessionUserID],
    queryFn: getAccessOverview,
  })
  const [selectedUserID, setSelectedUserID] = useState<string>(newUserID)
  const [selectedApplicationID, setSelectedApplicationID] = useState('')

  const selectedUser = accessQuery.data?.users.find((user) => user.id === selectedUserID)

  if (accessQuery.isPending) {
    return <AccessSkeleton />
  }
  if (accessQuery.isError) {
    return <ErrorState error={accessQuery.error} retry={() => void accessQuery.refetch()} />
  }

  const overview = accessQuery.data
  const activeApplicationID = selectedApplicationID || overview.applications[0]?.id || ''
  const activeUsers = overview.users.filter((user) => user.enabled).length
  const administrators = overview.users.filter((user) => user.platformAdmin && user.enabled).length

  return (
    <div className="page-enter space-y-6">
      <section className="grid gap-3 sm:grid-cols-3">
        <Metric icon={UsersRound} label="Total users" value={overview.users.length} />
        <Metric icon={Check} label="Enabled" value={activeUsers} />
        <Metric icon={Shield} label="Platform admins" value={administrators} />
      </section>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(360px,0.65fr)]">
        <Card className="overflow-hidden">
          <div className="flex flex-col justify-between gap-3 border-b p-5 sm:flex-row sm:items-center">
            <div>
              <h3 className="font-bold">Directory</h3>
              <p className="mt-1 text-xs text-muted">Select an account to edit details. Change workspace roles in Workspaces.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {overview.applications.length > 0 && (
                <Select
                  className="min-w-44 sm:w-52"
                  label="Preview role in workspace"
                  onValueChange={setSelectedApplicationID}
                  value={activeApplicationID}
                >
                  {overview.applications.map((application) => (
                    <SelectItem key={application.id} value={application.id}>{application.name}</SelectItem>
                  ))}
                </Select>
              )}
              <Button onClick={() => setSelectedUserID(newUserID)} variant="primary">
                <Plus className="size-4" /> Add user
              </Button>
            </div>
          </div>
          <Table aria-label="User directory">
            <TableHeader className="bg-background/60">
              <TableRow>
                <TableHead className="pl-5">Account</TableHead>
                <TableHead>Role</TableHead>
                <TableHead className="pr-5 text-right">Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.users.map((user) => {
                const membership = user.memberships.find((item) => item.applicationId === activeApplicationID)
                const selected = user.id === selectedUserID
                return (
                  <TableRow
                    className={`cursor-pointer border-l-2 ${selected ? 'border-l-accent bg-accent/5 hover:bg-accent/10' : 'border-l-transparent'}`}
                    data-state={selected ? 'selected' : undefined}
                    key={user.id}
                    onClick={() => setSelectedUserID(user.id)}
                  >
                    <TableCell className="pl-5">
                      <Button
                        className="h-auto w-full flex-col items-start gap-0.5 p-0 text-left font-normal text-foreground hover:bg-transparent"
                        onClick={() => setSelectedUserID(user.id)}
                        type="button"
                        variant="ghost"
                      >
                        <span className="flex items-center gap-2">
                          <span className="truncate font-semibold">{user.displayName}</span>
                          {user.platformAdmin && <Shield className="size-3.5 shrink-0 text-emerald-700 dark:text-emerald-300" aria-label="Platform administrator" />}
                        </span>
                        <span className="block truncate font-mono text-[11px] text-muted">{user.email}</span>
                      </Button>
                    </TableCell>
                    <TableCell className="text-xs font-semibold text-muted">
                      {membership?.roleName ?? (user.platformAdmin ? 'Platform admin' : 'No access')}
                    </TableCell>
                    <TableCell className="pr-5 text-right">
                      <Badge tone={user.enabled ? 'success' : 'danger'}>{user.enabled ? 'Enabled' : 'Disabled'}</Badge>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </Card>

        <UserEditor
          applicationID={activeApplicationID}
          key={`${selectedUser?.id ?? newUserID}-${selectedUser?.version ?? 0}-${activeApplicationID}`}
          onSaved={async (userID) => {
            await queryClient.invalidateQueries()
            setSelectedUserID(userID)
          }}
          overview={overview}
          sessionUserID={sessionUserID}
          user={selectedUser}
        />
      </div>

      <RolePolicy roles={overview.roles} />
      <AuditTrail logs={overview.auditLogs} />
    </div>
  )
}

function UserEditor({ applicationID, onSaved, overview, sessionUserID, user }: {
  applicationID: string
  onSaved: (userID: string) => Promise<void>
  overview: AccessOverview
  sessionUserID: string
  user?: ManagedUser
}) {
  const [displayName, setDisplayName] = useState(user?.displayName ?? '')
  const [email, setEmail] = useState(user?.email ?? '')
  const [password, setPassword] = useState('')
  const [roleID, setRoleID] = useState(noRoleValue)
  const [platformAdmin, setPlatformAdmin] = useState(user?.platformAdmin ?? false)
  const [enabled, setEnabled] = useState(user?.enabled ?? true)
  const [notice, setNotice] = useState('')
  const isCurrentUser = user?.id === sessionUserID

  const saveMutation = useMutation({
    mutationFn: async () => {
      const input = { displayName, email, platformAdmin }
      if (!user) {
        const memberships = applicationID && roleID !== noRoleValue ? [{ applicationId: applicationID, roleId: roleID }] : []
        return createManagedUser({ ...input, password, memberships })
      }
      const memberships = user.memberships.map(({ applicationId, roleId }) => ({ applicationId, roleId }))
      return updateManagedUser(user.id, { ...input, enabled, memberships, version: user.version })
    },
    onSuccess: async (savedUser) => {
      setNotice(user ? 'Account updated.' : 'Account created.')
      await onSaved(savedUser.id)
    },
  })
  const passwordMutation = useMutation({
    mutationFn: () => resetManagedUserPassword(user?.id ?? '', password),
    onSuccess: async () => {
      setPassword('')
      setNotice('Password reset.')
      if (user) await onSaved(user.id)
    },
  })

  const busy = saveMutation.isPending || passwordMutation.isPending

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setNotice('')
    saveMutation.mutate()
  }

  return (
    <Card className="xl:sticky xl:top-20">
      <form onSubmit={submit}>
        <div className="border-b p-5">
          <div className="flex items-center gap-3">
            <div className="grid size-10 shrink-0 place-items-center rounded-lg border bg-background text-muted">
              <UserRound className="size-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold">{user ? 'Edit account' : 'Provision account'}</h3>
              <p className="mt-0.5 text-xs text-muted">{user ? `Version ${user.version}` : 'Temporary password required'}</p>
            </div>
          </div>
        </div>
        <div className="space-y-4 p-5">
          <Field label="Display name">
            <Input disabled={busy} maxLength={120} onChange={(event) => setDisplayName(event.target.value)} required value={displayName} />
          </Field>
          <Field label="Email address">
            <Input autoComplete="off" disabled={busy} onChange={(event) => setEmail(event.target.value)} required type="email" value={email} />
          </Field>
          <Field
            hint={user ? 'Leave empty unless resetting the password.' : '12 to 72 characters. User should rotate it after sign-in.'}
            label={user ? 'New password' : 'Temporary password'}
          >
            <Input
              autoComplete="new-password"
              disabled={busy}
              minLength={12}
              onChange={(event) => setPassword(event.target.value)}
              required={!user}
              type="password"
              value={password}
            />
          </Field>
          {!user && applicationID && (
            <Field label={`Initial role in ${overview.applications.find((app) => app.id === applicationID)?.name}`}>
              <Select disabled={busy} onValueChange={setRoleID} value={roleID}>
                <SelectItem value={noRoleValue}>No access</SelectItem>
                {overview.roles.map((role) => <SelectItem key={role.id} value={role.id}>{role.name}</SelectItem>)}
              </Select>
            </Field>
          )}
          <Label className="flex items-start gap-3 rounded-lg border bg-background/60 p-3">
            <Checkbox
              checked={platformAdmin}
              className="mt-0.5"
              disabled={busy || isCurrentUser}
              onCheckedChange={(checked) => setPlatformAdmin(checked === true)}
            />
            <span>
              <span className="block text-sm font-semibold">Platform administrator</span>
              <span className="mt-0.5 block text-xs font-normal leading-5 text-muted">Manage every workspace, user, and platform setting.</span>
            </span>
          </Label>
          {user && (
            <Label className="flex items-start gap-3 rounded-lg border bg-background/60 p-3">
              <Checkbox
                checked={enabled}
                className="mt-0.5"
                disabled={busy || isCurrentUser}
                onCheckedChange={(checked) => setEnabled(checked === true)}
              />
              <span>
                <span className="block text-sm font-semibold">Account enabled</span>
                <span className="mt-0.5 block text-xs font-normal leading-5 text-muted">Disabling immediately revokes every active session.</span>
              </span>
            </Label>
          )}
          {notice && <Alert variant="success" role="status">{notice}</Alert>}
          <MutationError error={saveMutation.error ?? passwordMutation.error} />
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t p-4">
          {user && (
            <Button disabled={busy || password.length < 12} onClick={() => { setNotice(''); passwordMutation.mutate() }} type="button">
              {passwordMutation.isPending ? <Spinner aria-hidden="true" /> : <KeyRound className="size-4" />}
              {passwordMutation.isPending ? 'Resetting…' : 'Reset password'}
            </Button>
          )}
          <Button disabled={busy} type="submit" variant="primary">
            {saveMutation.isPending && <Spinner aria-hidden="true" />}
            {saveMutation.isPending ? 'Saving…' : user ? 'Save changes' : 'Create user'}
          </Button>
        </div>
      </form>
    </Card>
  )
}

function AuditTrail({ logs }: { logs: AccessOverview['auditLogs'] }) {
  return (
    <Card className="overflow-hidden">
      <div className="border-b p-5">
        <h3 className="font-bold">Recent audit trail</h3>
        <p className="mt-1 text-xs text-muted">Latest control-plane changes across users and gateway configuration.</p>
      </div>
      {logs.length === 0 ? (
        <Empty className="min-h-40 text-sm text-muted">No audited changes yet.</Empty>
      ) : (
        <Table className="min-w-[720px]">
          <TableHeader className="bg-background/60">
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
                <TableCell className="pl-5 font-mono text-[11px] whitespace-nowrap text-muted tabular-nums">{formatDate(log.createdAt)}</TableCell>
                <TableCell className="font-medium">{log.actorEmail}</TableCell>
                <TableCell><Badge>{log.action.replaceAll('.', ' ')}</Badge></TableCell>
                <TableCell className="pr-5 font-mono text-[11px] text-muted">{log.sourceIp || 'local'}</TableCell>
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
      <div className="border-b p-5">
        <h3 className="font-bold">Workspace role policy</h3>
        <p className="mt-1 text-xs text-muted">Role permissions come directly from the database policy.</p>
      </div>
      <div className="grid gap-px bg-border sm:grid-cols-2 xl:grid-cols-4">
        {roles.map((role) => (
          <div className="bg-surface p-5" key={role.id}>
            <p className="font-semibold">{role.name}</p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {role.permissions.map((permission) => <Badge key={permission}>{permission}</Badge>)}
            </div>
          </div>
        ))}
      </div>
    </Card>
  )
}

function Metric({ icon: Icon, label, value }: { icon: typeof UsersRound; label: string; value: number }) {
  return (
    <Card className="flex items-center justify-between p-5">
      <div>
        <p className="text-xs font-bold tracking-wide text-muted uppercase">{label}</p>
        <p className="mt-3 text-3xl font-semibold tracking-[-0.04em] tabular-nums">{value}</p>
      </div>
      <div className="grid size-11 shrink-0 place-items-center rounded-lg border bg-background text-muted">
        <Icon className="size-5" />
      </div>
    </Card>
  )
}

function Field({ children, hint, label }: { children: ReactNode; hint?: string; label: string }) {
  return (
    <Label className="grid gap-2 text-sm font-semibold">
      <span>{label}</span>
      {children}
      {hint && <span className="text-xs font-normal leading-5 text-muted">{hint}</span>}
    </Label>
  )
}

function MutationError({ error }: { error: Error | null }) {
  if (!error) return null
  return (
    <Alert variant="destructive">
      {error instanceof APIError ? error.message : 'Unable to save account.'}
    </Alert>
  )
}

function ErrorState({ error, retry }: { error: Error; retry: () => void }) {
  const message = error instanceof APIError ? error.message : 'Unable to load access control.'
  return (
    <Card className="page-enter p-8">
      <h2 className="text-xl font-semibold">Access control unavailable</h2>
      <p className="mt-2 text-sm text-danger">{message}</p>
      <Button className="mt-5" onClick={retry}><RefreshCw className="size-4" /> Retry</Button>
    </Card>
  )
}

function AccessSkeleton() {
  return (
    <div className="space-y-5" role="status" aria-label="Loading access control">
      <span className="sr-only">Loading access control…</span>
      <div className="grid gap-3 sm:grid-cols-3">
        <Skeleton className="h-24 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
      </div>
      <div className="grid gap-5 xl:grid-cols-[1.35fr_0.65fr]">
        <Skeleton className="h-96 rounded-xl" />
        <Skeleton className="h-96 rounded-xl" />
      </div>
    </div>
  )
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}
