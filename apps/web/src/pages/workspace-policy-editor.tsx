import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import {
  APIError,
  getProtectedNetworks,
  getWorkspacePolicy,
  saveProtectedNetworks,
  updateWorkspacePolicy,
  type WorkspacePolicy,
} from '../api/client'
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
      <Label className="grid gap-2 text-sm font-semibold">
        Publishing mode
        <Select
          className="sm:max-w-xs"
          disabled={disabled}
          label="Publishing mode"
          onValueChange={(value) => onChange(value === 'open')}
          value={unrestricted ? 'open' : 'restricted'}
        >
          <SelectItem value="open">Unrestricted</SelectItem>
          <SelectItem value="restricted">Restricted</SelectItem>
        </Select>
      </Label>
      <p className="text-xs leading-5 text-muted">
        {unrestricted
          ? 'Members with write access can publish on any reachable IP, port, and domain. Protected IPs and role permissions still apply.'
          : 'Only listed backend IPs, ports, and domains are allowed. Publishing stays blocked if any list is empty.'}
      </p>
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

  if (!query.data) {
    return (
      <div className="space-y-4 p-5">
        {query.isPending ? (
          <div className="space-y-3" role="status" aria-label="Loading restrictions">
            <span className="sr-only">Loading restrictions…</span>
            <Skeleton className="h-9 w-56" />
            <Skeleton className="h-28 w-full" />
          </div>
        ) : (
          <Alert variant="destructive">Could not load restrictions.</Alert>
        )}
        <div className="flex justify-end">
          <Button onClick={onClose}>Close</Button>
        </div>
      </div>
    )
  }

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
    <form
      onChange={resetPreview}
      onSubmit={(event) => {
        event.preventDefault()
        if (busy) return
        if (unrestricted) {
          save.mutate({
            version,
            policy: {
              unrestricted: true,
              allowedNetworks: policy?.allowedNetworks ?? [],
              allowedPorts: policy?.allowedPorts ?? [],
              allowedDomains: policy?.allowedDomains ?? [],
              allowSSL: policy?.allowSSL ?? false,
            },
          })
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
      }}
    >
      <div className="space-y-4 p-5">
        <PublishingMode
          disabled={busy}
          onChange={(value) => {
            setMode(value)
            resetPreview()
          }}
          unrestricted={unrestricted}
        />

        {!policy && (
          <Alert variant="warning">
            Only platform administrators can publish in this legacy workspace until you save a mode.
          </Alert>
        )}

        <div className="space-y-1 text-xs leading-5 text-muted">
          <p>Use backend IP addresses. Loopback and link-local addresses are always blocked.</p>
          {unrestricted && policy && (
            <p>Previously saved allowlists are preserved if you switch back to Restricted later.</p>
          )}
          {protectedNetworks?.length > 0 && (
            <p className="wrap-anywhere">Always blocked globally: {protectedNetworks.join(', ')}.</p>
          )}
        </div>

        {query.data.hostnameBackends?.length > 0 && (
          <Alert variant="warning">
            Replace hostname backends with allowed IPs or disable these hosts before publishing:
            <ul className="mt-2 max-h-36 list-disc overflow-auto pl-5 font-mono text-xs">
              {query.data.hostnameBackends.map((item) => <li key={item}>{item}</li>)}
            </ul>
          </Alert>
        )}

        {!unrestricted && (
          <fieldset className="space-y-4 rounded-lg border bg-background/40 p-4" disabled={busy}>
            <p className="text-xs text-muted">Separate entries with commas or new lines.</p>
            <div className="grid min-w-0 gap-4 md:grid-cols-3">
              <Label className="grid min-w-0 gap-2 text-xs font-semibold">
                Backend IPs or CIDRs
                <Textarea
                  className="min-h-24 font-mono text-xs"
                  defaultValue={policy?.allowedNetworks?.join('\n')}
                  name="networks"
                  placeholder="192.168.255.10"
                  spellCheck={false}
                />
              </Label>
              <Label className="grid min-w-0 gap-2 text-xs font-semibold">
                Ports or ranges
                <Textarea
                  className="min-h-24 font-mono text-xs"
                  defaultValue={policy?.allowedPorts?.join('\n')}
                  name="ports"
                  placeholder="80, 443, 3000-9000"
                  spellCheck={false}
                />
              </Label>
              <Label className="grid min-w-0 gap-2 text-xs font-semibold">
                Domains and aliases
                <Textarea
                  className="min-h-24 font-mono text-xs"
                  defaultValue={policy?.allowedDomains?.join('\n')}
                  name="domains"
                  placeholder="*.example.com"
                  spellCheck={false}
                />
              </Label>
            </div>
            <Label className="flex items-center gap-2 text-sm font-medium">
              <Checkbox
                defaultChecked={policy?.allowSSL ?? false}
                disabled={busy}
                name="ssl"
                onCheckedChange={resetPreview}
              />
              Allow HTTPS certificates in this workspace
            </Label>
          </fieldset>
        )}

        {conflicts.length > 0 && (
          <Alert variant="destructive">
            Fix or disable these conflicting hosts before saving:
            <ul className="mt-2 max-h-36 list-disc overflow-auto pl-5 font-mono text-xs">
              {conflicts.map((item) => <li key={item}>{item}</li>)}
            </ul>
          </Alert>
        )}

        {!unrestricted && canSave && !error && (
          <Alert role="status" variant="success">
            No active hosts conflict with these restrictions. Ready to save.
          </Alert>
        )}

        {error && (
          <Alert variant="destructive">
            {error instanceof APIError ? error.message : 'Could not check or save restrictions.'}
          </Alert>
        )}
      </div>

      <div className="flex flex-wrap justify-end gap-2 border-t bg-surface px-5 py-4">
        <Button disabled={busy} onClick={onClose} type="button">Cancel</Button>
        {unrestricted ? (
          <Button disabled={busy} type="submit" variant="primary">
            {save.isPending && <Spinner aria-hidden="true" />}
            {save.isPending ? 'Saving…' : 'Save mode'}
          </Button>
        ) : (
          <Button disabled={busy} type="submit" variant={canSave ? 'secondary' : 'primary'}>
            {preview.isPending && <Spinner aria-hidden="true" />}
            {preview.isPending ? 'Checking…' : 'Check conflicts'}
          </Button>
        )}
        {!unrestricted && canSave && (
          <Button disabled={busy} onClick={() => save.mutate(preview.variables)} type="button" variant="primary">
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
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (!current || save.isPending) return
        const networks = splitEntries(String(new FormData(event.currentTarget).get('networks') ?? ''))
        save.mutate({ networks, version: current.version })
      }}
    >
      <div className="space-y-4 p-5">
        <p className="text-xs leading-5 text-muted">
          Block direct connections to router or management IPs across every workspace. These blocks override workspace permissions. Legacy hostname backends are not checked.
        </p>

        {query.isPending && (
          <div className="space-y-2" role="status" aria-label="Loading protected IPs">
            <span className="sr-only">Loading protected IPs…</span>
            <Skeleton className="h-28 w-full" />
          </div>
        )}

        {query.isError && <Alert variant="destructive">Could not load protected IPs.</Alert>}

        {current && (
          <Label className="grid gap-2 text-sm font-semibold">
            IPs or CIDRs (optional)
            <Textarea
              className="min-h-28 font-mono text-xs"
              defaultValue={current.networks.join('\n')}
              disabled={save.isPending}
              name="networks"
              placeholder="192.168.1.1, 10.0.0.0/24"
              spellCheck={false}
            />
            <span className="text-xs font-normal text-muted">
              Separate entries with commas or new lines. Leave empty to remove all custom blocks.
            </span>
          </Label>
        )}

        {save.error && (
          <Alert variant="destructive">
            {save.error instanceof APIError ? save.error.message : 'Could not save protected IPs.'}
          </Alert>
        )}
      </div>

      <div className="flex justify-end gap-2 border-t bg-surface px-5 py-4">
        <Button disabled={save.isPending} onClick={onClose} type="button">Cancel</Button>
        <Button disabled={!current || save.isPending} type="submit" variant="primary">
          {save.isPending && <Spinner aria-hidden="true" />}
          {save.isPending ? 'Saving…' : 'Save protected IPs'}
        </Button>
      </div>
    </form>
  )
}
