import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { APIError, getWorkspacePolicy, updateWorkspacePolicy, type WorkspacePolicy } from '../api/client'
import { Alert } from '../components/ui/alert'
import { Button } from '../components/ui/button'
import { Checkbox } from '../components/ui/checkbox'
import { Label } from '../components/ui/label'
import { Textarea } from '../components/ui/textarea'
import { splitEntries } from '../lib/proxy-host-form'

export function WorkspacePolicyEditor({ id, onClose }: { id: string; onClose: () => void }) {
  const client = useQueryClient()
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
      {query.isPending ? <p role="status">Loading restrictions…</p> : <Alert>Could not load restrictions.</Alert>}
      <Button onClick={onClose}>Close</Button>
    </div>
  )

  const { policy, version, protectedNetworks } = query.data
  const busy = preview.isPending || save.isPending
  const error = save.error ?? preview.error
  const conflicts = (preview.data ?? query.data).conflicts ?? []
  const canSave = preview.isSuccess && !conflicts.length && preview.variables.version === version && !save.isError
  return (
    <form className="space-y-4 p-5" onChange={() => { preview.reset(); save.reset() }} onSubmit={(event) => {
      event.preventDefault()
      if (busy) return
      const data = new FormData(event.currentTarget)
      save.reset()
      preview.mutate({
        version,
        policy: {
          allowedNetworks: splitEntries(String(data.get('networks') ?? '')),
          allowedPorts: splitEntries(String(data.get('ports') ?? '')),
          allowedDomains: splitEntries(String(data.get('domains') ?? '')),
          allowSSL: data.has('ssl'),
        },
      })
    }}>
      <div>
        <h3 className="font-semibold">Publishing restrictions</h3>
        <p className="mt-1 text-sm text-muted">Separate entries with commas or new lines. Leaving any list empty blocks publishing.</p>
      </div>
      {!policy && <Alert>Only platform administrators can publish until restrictions are saved. Existing hosts will keep running.</Alert>}
      {query.data.hostnameBackends?.length > 0 && (
        <Alert>
          Replace hostname backends with allowed IPs or disable these hosts before publishing.
          <ul className="mt-2 max-h-40 list-disc overflow-auto pl-5">{query.data.hostnameBackends.map((item) => <li key={item}>{item}</li>)}</ul>
        </Alert>
      )}
      {protectedNetworks?.length
        ? <p className="text-xs text-muted wrap-anywhere">The server always blocks {protectedNetworks.join(', ')}.</p>
        : <Alert>Configure protected networks on the server before restricted workspaces can publish.</Alert>}
      <fieldset disabled={busy} className="grid min-w-0 gap-4 md:grid-cols-3">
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
          <Checkbox name="ssl" defaultChecked={policy?.allowSSL ?? false} disabled={busy} /> Allow HTTPS certificates
        </Label>
      </fieldset>
      {conflicts.length > 0 && (
        <Alert className="border-danger/40">
          Fix or disable these hosts before saving.
          <ul className="mt-2 max-h-40 list-disc overflow-auto pl-5">{conflicts.map((item) => <li key={item}>{item}</li>)}</ul>
        </Alert>
      )}
      {canSave && !error && <p role="status" className="text-sm">No active hosts conflict with these restrictions.</p>}
      {error && <Alert className="text-danger">{error instanceof APIError ? error.message : 'Could not check or save restrictions.'}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy} variant={canSave ? 'secondary' : 'primary'}>
          {preview.isPending ? 'Checking…' : 'Preview impact'}
        </Button>
        {canSave && <Button type="button" disabled={busy} variant="primary" onClick={() => save.mutate(preview.variables)}>
          {save.isPending ? 'Saving…' : 'Save restrictions'}
        </Button>}
      </div>
    </form>
  )
}
