import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, RefreshCw, ShieldBan, SlidersHorizontal, Trash2, UserPlus, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'

import {
  APIError,
  createWorkspace,
  getApplications,
  getWorkspaceMembers,
  renameWorkspace,
  setWorkspaceMember,
  type WorkspaceMember,
} from '../api/client'
import { Alert } from '../components/ui/alert'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '../components/ui/alert-dialog'
import { Avatar, AvatarFallback } from '../components/ui/avatar'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog'
import { Empty } from '../components/ui/empty'
import { Input } from '../components/ui/input'
import { Label } from '../components/ui/label'
import { Select, SelectItem } from '../components/ui/select'
import { Skeleton } from '../components/ui/skeleton'
import { Spinner } from '../components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table'
import { Tooltip, TooltipProvider } from '../components/ui/tooltip'
import { ProtectedNetworksEditor, PublishingMode, WorkspacePolicyEditor } from './workspace-policy-editor'

type WorkspaceDialogMode = 'create' | 'rename' | 'policy' | 'networks' | null

export function WorkspacePanel({ admin, userId }: { admin: boolean; userId: string }) {
  const client = useQueryClient()
  const apps = useQuery({ queryKey: ['applications', userId, admin], queryFn: getApplications })
  const [unrestricted, setUnrestricted] = useState(true)
  const [selected, setSelected] = useState('')
  const [dialog, setDialog] = useState<WorkspaceDialogMode>(null)
  const workspaces = apps.data?.filter((app) => admin || app.canManageMembers) ?? []
  const current = workspaces.find((app) => app.id === selected) ?? workspaces[0]

  const save = useMutation({
    mutationFn: async (data: FormData) => {
      const name = String(data.get('name')).trim()
      if (dialog === 'create') {
        return createWorkspace({
          name,
          unrestricted,
          slug: String(data.get('slug')),
          ownerEmail: String(data.get('ownerEmail')).trim(),
        })
      }
      await renameWorkspace(current.id, name)
      return { id: current.id }
    },
    onSuccess: async ({ id }) => {
      await client.invalidateQueries()
      setSelected(id)
      setDialog(null)
    },
  })

  if (apps.isPending) {
    return (
      <Card className="space-y-4 p-5" role="status" aria-label="Loading workspaces">
        <span className="sr-only">Loading workspaces…</span>
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </Card>
    )
  }

  if (apps.isError) {
    return (
      <Alert variant="destructive" className="flex flex-wrap items-center justify-between gap-3">
        <span>Could not load workspaces.</span>
        <Button onClick={() => void apps.refetch()} size="sm">
          <RefreshCw className="size-3.5" /> Retry
        </Button>
      </Alert>
    )
  }

  return (
    <div className="space-y-5">
      <Card className="p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          {current ? (
            <div className="flex flex-wrap items-end gap-3">
              <Label className="grid min-w-0 gap-2 text-sm font-semibold sm:w-72">
                Workspace
                <Select onValueChange={setSelected} value={current.id}>
                  {workspaces.map((app) => (
                    <SelectItem key={app.id} value={app.id}>{app.name}</SelectItem>
                  ))}
                </Select>
              </Label>
              <span className="inline-flex h-9 items-center font-mono text-xs text-muted">
                {current.slug}
              </span>
            </div>
          ) : (
            <p className="text-sm text-muted">No workspaces to manage.</p>
          )}

          {admin && (
            <div className="flex flex-wrap items-center gap-2">
              {current && (
                <>
                  <Button onClick={() => setDialog('policy')} size="sm">
                    <SlidersHorizontal className="size-3.5" /> Restrictions
                  </Button>
                  <Button onClick={() => { save.reset(); setDialog('rename') }} size="sm">
                    Rename
                  </Button>
                </>
              )}
              <Button onClick={() => setDialog('networks')} size="sm">
                <ShieldBan className="size-3.5" /> Protected IPs
              </Button>
              <Button
                onClick={() => { save.reset(); setUnrestricted(true); setDialog('create') }}
                size="sm"
                variant="primary"
              >
                <Plus className="size-3.5" /> New workspace
              </Button>
            </div>
          )}
        </div>
      </Card>

      {current ? (
        <Members key={current.id} id={current.id} workspaceName={current.name} />
      ) : (
        <Card>
          <Empty className="min-h-48 text-sm text-muted">
            Create a workspace to assign members and publish proxy hosts.
          </Empty>
        </Card>
      )}

      {admin && dialog === 'networks' && (
        <PanelDialog
          description="Global IP blocks that override every workspace."
          onClose={() => setDialog(null)}
          title="Protected IPs (all workspaces)"
        >
          <ProtectedNetworksEditor onClose={() => setDialog(null)} />
        </PanelDialog>
      )}

      {admin && dialog === 'policy' && current && (
        <PanelDialog
          description={`Control allowed backend IPs, ports, domains, and SSL for ${current.name}.`}
          maxWidth="max-w-2xl"
          onClose={() => setDialog(null)}
          title={`Restrictions: ${current.name}`}
        >
          <WorkspacePolicyEditor key={current.id} id={current.id} onClose={() => setDialog(null)} />
        </PanelDialog>
      )}

      {admin && (dialog === 'create' || (dialog === 'rename' && current)) && (
        <PanelDialog
          busy={save.isPending}
          description={dialog === 'create'
            ? 'Create a workspace and assign its initial owner.'
            : `Update the display name for ${current.slug}.`}
          onClose={() => setDialog(null)}
          title={dialog === 'create' ? 'New workspace' : 'Rename workspace'}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault()
              save.mutate(new FormData(event.currentTarget))
            }}
          >
            <div className="space-y-4 p-5">
              <Label className="grid gap-2 text-sm font-semibold">
                Workspace name
                <Input
                  defaultValue={dialog === 'rename' ? current.name : ''}
                  disabled={save.isPending}
                  maxLength={120}
                  name="name"
                  placeholder="Production"
                  required
                />
              </Label>
              {dialog === 'create' && (
                <>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Label className="grid gap-2 text-sm font-semibold">
                      Slug
                      <Input
                        disabled={save.isPending}
                        maxLength={63}
                        name="slug"
                        pattern="[a-z0-9]+(-+[a-z0-9]+)*"
                        placeholder="production"
                        required
                        title="Lowercase letters and numbers separated by hyphens"
                      />
                    </Label>
                    <Label className="grid gap-2 text-sm font-semibold">
                      Owner email
                      <Input
                        disabled={save.isPending}
                        name="ownerEmail"
                        placeholder="owner@example.com"
                        required
                        type="email"
                      />
                    </Label>
                  </div>
                  <PublishingMode disabled={save.isPending} onChange={setUnrestricted} unrestricted={unrestricted} />
                </>
              )}
              {save.error && (
                <Alert variant="destructive">
                  {save.error instanceof APIError ? save.error.message : 'Could not save workspace.'}
                </Alert>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t bg-surface px-5 py-4">
              <Button disabled={save.isPending} onClick={() => setDialog(null)} type="button">Cancel</Button>
              <Button disabled={save.isPending} type="submit" variant="primary">
                {save.isPending && <Spinner aria-hidden="true" />}
                {save.isPending ? 'Saving…' : dialog === 'create' ? 'Create workspace' : 'Save name'}
              </Button>
            </div>
          </form>
        </PanelDialog>
      )}
    </div>
  )
}

function PanelDialog({
  busy = false,
  children,
  description,
  maxWidth = 'max-w-lg',
  onClose,
  title,
}: {
  busy?: boolean
  children: ReactNode
  description: string
  maxWidth?: string
  onClose: () => void
  title: string
}) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent className={maxWidth} onInteractOutside={(event) => event.preventDefault()}>
        <header className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b bg-surface px-5 py-4">
          <div className="min-w-0">
            <DialogTitle className="text-base font-semibold tracking-tight">{title}</DialogTitle>
            <DialogDescription className="mt-0.5 text-xs text-muted">{description}</DialogDescription>
          </div>
          <Button aria-label="Close dialog" disabled={busy} onClick={onClose} size="icon" variant="ghost">
            <X className="size-4" />
          </Button>
        </header>
        {children}
      </DialogContent>
    </Dialog>
  )
}

function Members({ id, workspaceName }: { id: string; workspaceName: string }) {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ['workspace-members', id],
    queryFn: () => getWorkspaceMembers(id),
    retry: false,
    gcTime: 0,
  })
  const [newEmail, setNewEmail] = useState('')
  const [newRole, setNewRole] = useState('')
  const [removeTarget, setRemoveTarget] = useState<WorkspaceMember | null>(null)
  const [updatingEmail, setUpdatingEmail] = useState('')

  const memberMutation = useMutation({
    mutationFn: (input: { email: string; roleId: string; version: number }) =>
      setWorkspaceMember(id, input),
    onMutate: (variables) => {
      setUpdatingEmail(variables.email)
    },
    onSuccess: async (_data, variables) => {
      if (variables.version === 0) {
        setNewEmail('')
        setNewRole('')
      }
      setRemoveTarget(null)
      await client.invalidateQueries()
    },
    onError: (error) => {
      if (error instanceof APIError && [403, 409].includes(error.status)) {
        setRemoveTarget(null)
        void client.invalidateQueries()
      }
    },
    onSettled: () => {
      setUpdatingEmail('')
    },
  })

  if (query.isPending) {
    return (
      <Card className="space-y-3 p-5" role="status" aria-label="Loading members">
        <span className="sr-only">Loading members…</span>
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </Card>
    )
  }

  if (query.isError) {
    return (
      <Alert variant="destructive" className="flex flex-wrap items-center justify-between gap-3">
        <span>Could not load members.</span>
        <Button onClick={() => void query.refetch()} size="sm">
          <RefreshCw className="size-3.5" /> Retry
        </Button>
      </Alert>
    )
  }

  const { roles, members } = query.data

  return (
    <Card className="overflow-hidden">
      <div className="border-b px-5 py-4">
        <h3 className="text-sm font-semibold">Members</h3>
        <p className="mt-0.5 text-xs text-muted">
          Assign existing accounts to {workspaceName} or update their role.
        </p>
      </div>

      <form
        className="flex flex-wrap items-end gap-3 border-b bg-background/40 px-5 py-4"
        onSubmit={(event) => {
          event.preventDefault()
          if (!newEmail.trim() || !newRole) return
          memberMutation.reset()
          memberMutation.mutate({ email: newEmail.trim(), roleId: newRole, version: 0 })
        }}
      >
        <Label className="grid min-w-48 flex-1 gap-1.5 text-xs font-semibold">
          Account email
          <Input
            disabled={memberMutation.isPending}
            onChange={(event) => setNewEmail(event.target.value)}
            placeholder="member@example.com"
            required
            type="email"
            value={newEmail}
          />
        </Label>
        <Label className="grid w-full gap-1.5 text-xs font-semibold sm:w-48">
          Role
          <Select
            disabled={memberMutation.isPending}
            label="Member role"
            onValueChange={setNewRole}
            placeholder="Choose role"
            value={newRole}
          >
            {roles.map((item) => (
              <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>
            ))}
          </Select>
        </Label>
        <Button
          disabled={memberMutation.isPending || !newEmail.trim() || !newRole}
          type="submit"
          variant="primary"
        >
          {memberMutation.isPending && updatingEmail === newEmail.trim()
            ? <Spinner aria-hidden="true" />
            : <UserPlus className="size-4" />}
          Add member
        </Button>
      </form>

      {memberMutation.error && !removeTarget && (
        <div className="border-b px-5 py-3">
          <Alert variant="destructive">
            {memberMutation.error instanceof APIError ? memberMutation.error.message : 'Could not update membership.'}
          </Alert>
        </div>
      )}

      {members.length === 0 ? (
        <Empty className="min-h-40 text-sm text-muted">
          No members assigned to this workspace yet.
        </Empty>
      ) : (
        <TooltipProvider delayDuration={350}>
          <Table aria-label="Workspace members">
            <TableHeader className="bg-background/50">
              <TableRow>
                <TableHead className="pl-5">Member</TableHead>
                <TableHead className="w-52">Role</TableHead>
                <TableHead className="w-16 pr-5 text-right"><span className="sr-only">Remove</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {members.map((member) => {
                const rowBusy = memberMutation.isPending && updatingEmail === member.email
                return (
                  <TableRow key={member.email}>
                    <TableCell className={`pl-5 ${member.enabled ? '' : 'opacity-65'}`}>
                      <div className="flex items-center gap-3">
                        <Avatar className="size-8">
                          <AvatarFallback>{initials(member.displayName)}</AvatarFallback>
                        </Avatar>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="truncate font-semibold">{member.displayName}</p>
                            {!member.enabled && <Badge tone="danger">Disabled</Badge>}
                          </div>
                          <p className="truncate font-mono text-xs text-muted">{member.email}</p>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Select
                        disabled={memberMutation.isPending}
                        label={`Role for ${member.displayName}`}
                        onValueChange={(nextRole) => {
                          if (nextRole === member.roleId) return
                          memberMutation.reset()
                          memberMutation.mutate({ email: member.email, roleId: nextRole, version: member.version })
                        }}
                        value={member.roleId}
                      >
                        {roles.map((item) => (
                          <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>
                        ))}
                      </Select>
                    </TableCell>
                    <TableCell className="pr-5 text-right">
                      <Tooltip content="Remove from workspace">
                        <Button
                          aria-label={`Remove ${member.email}`}
                          className="text-danger hover:bg-danger/10 hover:text-danger"
                          disabled={memberMutation.isPending}
                          onClick={() => { memberMutation.reset(); setRemoveTarget(member) }}
                          size="icon"
                          variant="ghost"
                        >
                          {rowBusy ? <Spinner aria-hidden="true" /> : <Trash2 className="size-4" />}
                        </Button>
                      </Tooltip>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </TooltipProvider>
      )}

      {removeTarget && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open && !memberMutation.isPending) {
              memberMutation.reset()
              setRemoveTarget(null)
            }
          }}
        >
          <AlertDialogContent>
            <AlertDialogTitle className="text-lg font-semibold tracking-tight">
              Remove workspace member?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-sm leading-6 text-muted wrap-anywhere">
              <strong className="text-foreground">{removeTarget.displayName}</strong> ({removeTarget.email}) will lose access to{' '}
              <strong className="text-foreground">{workspaceName}</strong>. Their user account will remain active.
            </AlertDialogDescription>
            {memberMutation.error && (
              <Alert variant="destructive">
                {memberMutation.error instanceof APIError ? memberMutation.error.message : 'Could not remove member.'}
              </Alert>
            )}
            <div className="mt-1 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <AlertDialogCancel asChild>
                <Button disabled={memberMutation.isPending}>Cancel</Button>
              </AlertDialogCancel>
              <Button
                disabled={memberMutation.isPending}
                onClick={() => memberMutation.mutate({
                  email: removeTarget.email,
                  roleId: '',
                  version: removeTarget.version,
                })}
                variant="destructive"
              >
                {memberMutation.isPending ? <Spinner aria-hidden="true" /> : <Trash2 className="size-4" />}
                {memberMutation.isPending ? 'Removing…' : 'Remove member'}
              </Button>
            </div>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </Card>
  )
}

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}
