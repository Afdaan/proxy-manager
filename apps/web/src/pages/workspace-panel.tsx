import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus } from 'lucide-react'
import { useState } from 'react'

import {
  APIError, createWorkspace, getApplications, getWorkspaceMembers, renameWorkspace, setWorkspaceMember,
  type WorkspaceMember,
} from '../api/client'
import { Alert } from '../components/ui/alert'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Empty } from '../components/ui/empty'
import { Input } from '../components/ui/input'
import { Label } from '../components/ui/label'
import { Select, SelectItem } from '../components/ui/select'
import { Skeleton } from '../components/ui/skeleton'
import { Spinner } from '../components/ui/spinner'
import { ProtectedNetworksEditor, PublishingMode, WorkspacePolicyEditor } from './workspace-policy-editor'

export function WorkspacePanel({ admin, userId }: { admin: boolean; userId: string }) {
  const client = useQueryClient()
  const apps = useQuery({ queryKey: ['applications', userId, admin], queryFn: getApplications })
  const [unrestricted, setUnrestricted] = useState(true)
  const [selected, setSelected] = useState('')
  const [mode, setMode] = useState<'create' | 'rename' | 'policy' | 'networks' | null>(null)
  const workspaces = apps.data?.filter((app) => admin || app.canManageMembers) ?? []
  const current = workspaces.find((app) => app.id === selected) ?? workspaces[0]
  const save = useMutation({
    mutationFn: async (data: FormData) => {
      const name = String(data.get('name')).trim()
      if (mode === 'create') {
        return createWorkspace({ name, unrestricted, slug: String(data.get('slug')), ownerEmail: String(data.get('ownerEmail')).trim() })
      }
      await renameWorkspace(current.id, name)
      return { id: current.id }
    },
    onSuccess: async ({ id }) => {
      await client.invalidateQueries()
      setSelected(id)
      setMode(null)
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
  if (apps.isError) return <Alert variant="destructive">Could not load workspaces. <Button variant="link" onClick={() => void apps.refetch()}>Retry</Button></Alert>

  return (
    <Card className="divide-y">
      <div className="flex flex-wrap items-center justify-between gap-3 p-5">
        {current ? (
          <Label className="grid min-w-0 flex-1 gap-2 sm:max-w-sm">
            Workspace
            <Select value={current.id} disabled={!!mode} onValueChange={setSelected}>
              {workspaces.map((app) => <SelectItem key={app.id} value={app.id}>{app.name} ({app.slug})</SelectItem>)}
            </Select>
          </Label>
        ) : <p className="text-sm text-muted">No workspaces to manage.</p>}
        {admin && !mode && (
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setMode('networks')}>Protected IPs</Button>
            {current && <Button onClick={() => setMode('policy')}>Restrictions</Button>}
            {current && <Button onClick={() => { save.reset(); setMode('rename') }}>Rename</Button>}
            <Button variant="primary" onClick={() => { save.reset(); setUnrestricted(true); setMode('create') }}>
              <Plus className="size-4" /> New workspace
            </Button>
          </div>
        )}
      </div>
      {admin && mode === 'networks' ? (
        <ProtectedNetworksEditor onClose={() => setMode(null)} />
      ) : admin && mode === 'policy' && current ? (
        <WorkspacePolicyEditor key={current.id} id={current.id} onClose={() => setMode(null)} />
      ) : admin && mode && (mode === 'create' || current) ? (
        <form className="space-y-4 p-5" onSubmit={(event) => {
          event.preventDefault()
          save.mutate(new FormData(event.currentTarget))
        }}>
          <Label className="grid gap-2">Workspace name
            <Input name="name" maxLength={120} required defaultValue={mode === 'rename' ? current.name : ''} />
          </Label>
          {mode === 'create' && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Label className="grid gap-2">Slug
                <Input name="slug" required maxLength={63} pattern="[a-z0-9]+(-+[a-z0-9]+)*" placeholder="school-lab" title="Lowercase letters and numbers separated by hyphens" />
              </Label>
              <Label className="grid gap-2">Owner email (existing account)
                <Input name="ownerEmail" type="email" required />
              </Label>
            </div>
          )}
          {mode === 'create' && <PublishingMode unrestricted={unrestricted} onChange={setUnrestricted} disabled={save.isPending} />}
          {save.error && <Alert className="text-danger">{save.error instanceof APIError ? save.error.message : 'Could not save workspace.'}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" disabled={save.isPending} onClick={() => setMode(null)}>Cancel</Button>
            <Button type="submit" disabled={save.isPending} variant="primary">
              {save.isPending && <Spinner aria-hidden="true" />}
              {save.isPending ? 'Saving…' : mode === 'create' ? 'Create workspace' : 'Save name'}
            </Button>
          </div>
        </form>
      ) : current && <Members key={current.id} id={current.id} />}
    </Card>
  )
}

function Members({ id }: { id: string }) {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ['workspace-members', id],
    queryFn: () => getWorkspaceMembers(id),
    retry: false,
    gcTime: 0,
  })
  const [editing, setEditing] = useState<WorkspaceMember>()
  const [role, setRole] = useState('')
  const save = useMutation({
    mutationFn: (email: string) => setWorkspaceMember(id, {
      email, roleId: role === 'remove' ? '' : role, version: editing?.version ?? 0,
    }),
    onSuccess: async () => {
      setEditing(undefined)
      setRole('')
      await client.invalidateQueries()
    },
    onError: (error) => {
      if (error instanceof APIError && [403, 409].includes(error.status)) {
        setEditing(undefined)
        setRole('')
        void client.invalidateQueries()
      }
    },
  })

  if (query.isPending) {
    return (
      <div className="space-y-3 p-5" role="status" aria-label="Loading members">
        <span className="sr-only">Loading members…</span>
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    )
  }
  if (query.isError) return <Alert className="rounded-none border-0 text-danger">Could not load members. <Button variant="link" onClick={() => void query.refetch()}>Retry</Button></Alert>
  const { roles, members } = query.data
  function edit(member?: WorkspaceMember) {
    save.reset()
    setEditing(member)
    setRole(member?.roleId ?? '')
  }

  return (
    <section className="space-y-4 p-5">
      <h3 className="font-bold">Workspace members</h3>
      <form key={editing?.email ?? 'new'} className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
        event.preventDefault()
        const form = event.currentTarget
        save.mutate(String(new FormData(form).get('email')).trim(), { onSuccess: () => form.reset() })
      }}>
        <Label className="grid min-w-0 flex-auto gap-2">Account email
          <Input name="email" type="email" required readOnly={!!editing || save.isPending} defaultValue={editing?.email} placeholder="teacher@example.com" />
        </Label>
        <Label className="grid min-w-44 flex-auto gap-2">Role
          <Select value={role || 'choose'} onValueChange={setRole} disabled={save.isPending}>
            <SelectItem disabled value="choose">Choose a role</SelectItem>
            {roles.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
            {editing && <SelectItem className="text-danger" value="remove">Remove access</SelectItem>}
          </Select>
        </Label>
        {editing && <Button type="button" disabled={save.isPending} onClick={() => edit()}>Cancel</Button>}
        <Button type="submit" variant={role === 'remove' ? 'destructive' : 'primary'}
          disabled={save.isPending || !role || role === editing?.roleId}>
          {save.isPending && <Spinner aria-hidden="true" />}
          {save.isPending ? 'Saving…' : role === 'remove' ? 'Remove member' : editing ? 'Save role' : 'Add member'}
        </Button>
      </form>
      {save.error && <Alert variant="destructive">{save.error instanceof APIError ? save.error.message : 'Could not save membership.'}</Alert>}
      {members.length === 0 ? (
        <Empty className="min-h-32 text-sm text-muted">No members assigned to this workspace yet.</Empty>
      ) : (
        <ul className="divide-y">
          {members.map((member) => (
            <li className="flex flex-wrap items-center gap-3 py-3 text-sm" key={member.email}>
              <div className="mr-auto min-w-0 wrap-anywhere">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-semibold">{member.displayName}</p>
                  {!member.enabled && <Badge tone="danger">Disabled</Badge>}
                </div>
                <p className="font-mono text-xs text-muted">{member.email}</p>
              </div>
              <Badge>{roles.find((item) => item.id === member.roleId)?.name ?? 'Member'}</Badge>
              <Button aria-label={`Edit role for ${member.email}`} size="icon" variant="ghost" disabled={save.isPending} onClick={() => edit(member)}>
                <Pencil className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
