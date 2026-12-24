import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Boxes, LogIn } from 'lucide-react'
import type { FormEvent } from 'react'

import { APIError, login } from '../api/client'
import { ThemeToggle } from '../components/theme-toggle'
import { Alert } from '../components/ui/alert'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Input } from '../components/ui/input'
import { Label } from '../components/ui/label'
import { Spinner } from '../components/ui/spinner'

export function LoginPage() {
  const queryClient = useQueryClient()
  const loginMutation = useMutation({
    mutationFn: ({ email, password }: { email: string; password: string }) => login(email, password),
    onSuccess: () => { queryClient.clear(); window.location.reload() },
  })

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    loginMutation.mutate({
      email: String(form.get('email') ?? ''),
      password: String(form.get('password') ?? ''),
    })
  }

  return (
    <main className="relative grid min-h-[100dvh] place-items-center bg-[radial-gradient(ellipse_at_top,color-mix(in_oklab,var(--accent)_7%,transparent),transparent_55%)] px-4 py-10">
      <div className="fixed top-4 right-4">
        <ThemeToggle />
      </div>
      <Card className="page-enter w-full max-w-md overflow-hidden">
        <div className="border-b p-6">
          <div className="flex items-center gap-3">
            <div className="grid size-10 place-items-center rounded-lg bg-foreground text-background shadow-xs">
              <Boxes className="size-5" />
            </div>
            <div>
              <p className="text-sm font-bold leading-tight">Proxy Manager</p>
              <p className="font-mono text-[10px] tracking-[0.14em] text-muted uppercase">Edge control</p>
            </div>
          </div>
          <h1 className="mt-6 text-2xl font-semibold tracking-[-0.03em] sm:text-3xl">Sign in to the gateway</h1>
          <p className="mt-2 max-w-[44ch] text-sm leading-6 text-muted">Use the administrator account configured during first startup.</p>
        </div>
        <form className="space-y-4 p-6" onSubmit={submit}>
          <Label className="grid gap-2 text-sm font-semibold">
            Email
            <Input
              autoComplete="username"
              disabled={loginMutation.isPending}
              name="email"
              placeholder="admin@example.com"
              required
              type="email"
            />
          </Label>
          <Label className="grid gap-2 text-sm font-semibold">
            Password
            <Input
              autoComplete="current-password"
              disabled={loginMutation.isPending}
              minLength={12}
              name="password"
              required
              type="password"
            />
          </Label>
          {loginMutation.isError && (
            <Alert variant="destructive">
              {loginMutation.error instanceof APIError ? loginMutation.error.message : 'Sign in failed'}
            </Alert>
          )}
          <Button className="w-full" disabled={loginMutation.isPending} type="submit" variant="primary">
            {loginMutation.isPending ? <Spinner aria-hidden="true" /> : <LogIn className="size-4" />}
            {loginMutation.isPending ? 'Signing in…' : 'Sign in'}
          </Button>
        </form>
      </Card>
    </main>
  )
}
