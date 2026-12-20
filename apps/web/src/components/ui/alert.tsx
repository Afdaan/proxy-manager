import type { ComponentProps } from 'react'

import { cn } from '../../lib/utils'

export function Alert({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      role="alert"
      data-slot="alert"
      className={cn('relative w-full rounded-lg border bg-surface px-4 py-3 text-sm wrap-anywhere', className)}
      {...props}
    />
  )
}
