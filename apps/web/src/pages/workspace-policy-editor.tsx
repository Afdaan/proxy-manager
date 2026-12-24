import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { APIError, getProtectedNetworks, saveProtectedNetworks, getWorkspacePolicy, updateWorkspacePolicy, type WorkspacePolicy } from '../api/client'
import { Alert } from '../components/ui/alert'
import { Button } from '../components/ui/button'
import { Checkbox } from '../components/ui/checkbox'
import { Label } from '../components/ui/label'
import { Select, SelectItem } from '../components/ui/select'
import { Skeleton } from '../components/ui/skeleton'
import { Spinner } from '../components/ui/spinner'
import { Textarea } from '../components/ui/textarea'
import { splitEntries } from '../lib/proxy-host-form'

export function PublishingMode({ unrestricted, onChange, disabled }: {
  unrestricted: boolean
  onChange: (value: boolean) => void
  disabled: boolean
}) {
  return (
    <div className="space-y-2">
      <Label className="grid gap-2">Publishing mode
        <Select label="Publishing mode" disabled={disabled} value={unrestricted ? 'open' : 'restricted'} onValueChange={(value) => onChange(value === 'open')} className="sm:max-w-xs">
          <SelectItem value="open">Unrestricted</SelectItem>
          <SelectItem value="restricted">Restricted</SelectItem>
        </Select>
      </Label>
      <p className="text-sm text-muted">{unrestricted
        ? 'Members with write access can expose services on any reachable IP and port using any available domain. Protected IPs and role permissions still apply.'
        : 'Only listed IPs, ports and domains are allowed. Publishing stays blocked while any list is empty.'}</p>
    </div>
  )
}

export function WorkspacePolicyEditor({ id, onClose }: { id: string; onClose: () => void }) {
  const client = useQueryClient()
  const [mode, setMode] = useState<boolean>()
  const query = useQuery({
    queryKey: ['workspace-policy', id],
    queryFn: () => getWorkspacePolicy(id),
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  })
  const preview = useMutation({
    mutationFn: (input: { policy: WorkspacePolicy; version: number }) => updateWorkspacePolicy(id, input, true),
  })
  const save = useMutation({
    mutationFn: (input: { policy: WorkspacePolicy; version: number }) => updateWorkspacePolicy(id, input, false),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['applications'] })
      onClose()
    },
  })

  if (!query.data) return (
    <div className="space-y-3 p-5">
      {query.isPending ? (
        <div className="space-y-3" role="status" aria-label="Loading restrictions">
          <span className="sr-only">Loading restrictions…</span>
          <Skeleton className="h-9 w-56" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : (
        <Alert variant="destructive">Could not load restrictions.</Alert>
      )}
      <Button onClick={onClose}>Close</Button>
    </div>
  )

  const { policy, version, protectedNetworks } = query.data
  const unrestricted = mode ?? policy?.unrestricted ?? false
  const busy = preview.isPending || save.isPending
  const error = save.error ?? preview.error
  const conflicts = (preview.data ?? query.data).conflicts ?? []
  function resetPreview() {
    preview.reset()
    save.reset()
  }
  const canSave = preview.isSuccess && !conflicts.length && preview.variables.version === version && !save.isError
  return (
    <form className="space-y-4 p-5" onChange={resetPreview} onSubmit={(event) => {
      event.preventDefault()
      if (busy) return
      if (unrestricted) {
        save.mutate({ version, policy: {
          unrestricted: true,
          allowedNetworks: policy?.allowedNetworks ?? [],
          allowedPorts: policy?.allowedPorts ?? [],
          allowedDomains: policy?.allowedDomains ?? [],
          allowSSL: policy?.allowSSL ?? false,
        } })
        return
      }
      const data = new FormData(event.currentTarget)
      save.reset()
      preview.mutate({
        version,
        policy: {
          unrestricted: false,
          allowedNetworks: splitEntries(String(data.get('networks') ?? '')),
          allowedPorts: splitEntries(String(data.get('ports') ?? '')),
          allowedDomains: splitEntries(String(data.get('domains') ?? '')),
          allowSSL: data.has('ssl'),
        },
      })
    }}>
      <PublishingMode unrestricted={unrestricted} disabled={busy} onChange={(value) => {
        setMode(value)
        resetPreview()
      }} />
      {!policy && <Alert>Only platform administrators can publish in this legacy workspace until you save a mode.</Alert>}
      <p className="text-xs text-muted">Use backend IP addresses. Loopback and link-local addresses are always blocked.</p>
      {unrestricted && policy && <p className="text-xs text-muted">Saved restrictions are kept for later. HTTPS certificates still require security permissions.</p>}
      {query.data.hostnameBackends?.length > 0 && (
        <Alert>
          Replace hostname backends with allowed IPs or disable these hosts before publishing.
          <ul className="mt-2 max-h-40 list-disc overflow-auto pl-5">{query.data.hostnameBackends.map((item) => <li key={item}>{item}</li>)}</ul>
        </Alert>
      )}
      {protectedNetworks?.length > 0 && <p className="text-xs text-muted wrap-anywhere">The server always blocks {protectedNetworks.join(', ')}.</p>}
      <fieldset disabled={busy || unrestricted} className={unrestricted ? 'hidden' : 'grid min-w-0 gap-4 md:grid-cols-3'}>
        <p className="text-xs text-muted md:col-span-3">Separate entries with commas or new lines.</p>
        <Label className="grid min-w-0 gap-2">Backend IPs or CIDRs
          <Textarea name="networks" spellCheck={false} defaultValue={policy?.allowedNetworks?.join('\n')} placeholder="192.168.255.10" />
        </Label>
        <Label className="grid min-w-0 gap-2">Ports or ranges
          <Textarea name="ports" spellCheck={false} defaultValue={policy?.allowedPorts?.join('\n')} placeholder="80, 443, 3000-9000" />
        </Label>
        <Label className="grid min-w-0 gap-2">Domains and aliases
          <Textarea name="domains" spellCheck={false} defaultValue={policy?.allowedDomains?.join('\n')} placeholder="*.school.example.com" />
        </Label>
        <Label className="flex items-center gap-2 md:col-span-3">
          <Checkbox name="ssl" onCheckedChange={resetPreview} defaultChecked={policy?.allowSSL ?? false} disabled={busy} /> Allow HTTPS certificates
        </Label>
      </fieldset>
      {conflicts.length > 0 && (
        <Alert className="border-danger/40">
          Fix or disable these hosts before saving.
          <ul className="mt-2 max-h-40 list-disc overflow-auto pl-5">{conflicts.map((item) => <li key={item}>{item}</li>)}</ul>
        </Alert>
      )}
      {!unrestricted && canSave && !error && <p role="status" className="text-sm">No active hosts conflict with these restrictions.</p>}
      {error && <Alert className="text-danger">{error instanceof APIError ? error.message : 'Could not check or save restrictions.'}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" disabled={busy} onClick={onClose}>Cancel</Button>
        {unrestricted ? (
          <Button type="submit" disabled={busy} variant="primary">
            {save.isPending && <Spinner aria-hidden="true" />}
            {save.isPending ? 'Saving…' : 'Save mode'}
          </Button>
        ) : (
          <Button type="submit" disabled={busy} variant={canSave ? 'secondary' : 'primary'}>
            {preview.isPending && <Spinner aria-hidden="true" />}
            {preview.isPending ? 'Checking…' : 'Preview impact'}
          </Button>
        )}
        {!unrestricted && canSave && (
          <Button type="button" disabled={busy} variant="primary" onClick={() => save.mutate(preview.variables)}>
            {save.isPending && <Spinner aria-hidden="true" />}
            {save.isPending ? 'Saving…' : 'Save restrictions'}
          </Button>
        )}
      </div>
    </form>
  )
}

export function ProtectedNetworksEditor({ onClose }: { onClose: () => void }) {
  const query = useQuery({
    queryKey: ['protected-networks'],
    queryFn: getProtectedNetworks,
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  })
  const save = useMutation({ mutationFn: saveProtectedNetworks, onSuccess: onClose })
  const current = query.data

  return (
    <form className="space-y-4 p-5" onSubmit={(event) => {
      event.preventDefault()
      if (!current || save.isPending) return
      const networks = splitEntries(String(new FormData(event.currentTarget).get('networks') ?? ''))
      save.mutate({ networks, version: current.version })
    }}>
      <div>
        <h3 className="font-semibold">Protected IPs across all workspaces</h3>
        <p className="mt-1 text-sm text-muted">Block direct connections to router or management IPs. These blocks override workspace permissions. Legacy hostnames are not checked.</p>
      </div>
      {query.isPending && (
        <div className="space-y-2" role="status" aria-label="Loading protected IPs">
          <span className="sr-only">Loading protected IPs…</span>
          <Skeleton className="h-24 w-full" />
        </div>
      )}
      {query.isError && <Alert variant="destructive">Could not load protected IPs.</Alert>}
      {current && (
        <Label className="grid gap-2">IPs or CIDRs (optional)
          <Textarea name="networks" spellCheck={false} defaultValue={current.networks.join('\n')} placeholder="192.168.1.1, 10.0.0.0/24" disabled={save.isPending} />
          <span className="text-xs text-muted">Separate entries with commas or new lines. Leave empty to remove all custom blocks.</span>
        </Label>
      )}
      {save.error && <Alert variant="destructive">{save.error instanceof APIError ? save.error.message : 'Could not save protected IPs.'}</Alert>}
      <div className="flex justify-end gap-2">
        <Button type="button" disabled={save.isPending} onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={!current || save.isPending}>
          {save.isPending && <Spinner aria-hidden="true" />}
          {save.isPending ? 'Saving…' : 'Save protected IPs'}
        </Button>
      </div>
    </form>
  )
}
