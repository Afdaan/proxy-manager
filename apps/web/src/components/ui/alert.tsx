import { cva, type VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'

import { cn } from '../../lib/utils'

const alertVariants = cva(
  'relative w-full rounded-lg border px-4 py-3 text-sm wrap-anywhere',
  {
    variants: {
      variant: {
        default: 'bg-surface text-foreground',
        destructive: 'border-danger/30 bg-danger/10 text-danger',
        success: 'border-emerald-500/30 bg-emerald-500/5 text-foreground',
        warning: 'border-amber-500/40 bg-amber-500/5 text-foreground',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

export function Alert({
  className,
  variant,
  ...props
}: ComponentProps<'div'> & VariantProps<typeof alertVariants>) {
  return (
    <div
      role="alert"
      data-slot="alert"
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  )
}

export function AlertTitle({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="alert-title" className={cn('font-semibold tracking-tight', className)} {...props} />
}

export function AlertDescription({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="alert-description" className={cn('mt-1 text-sm leading-relaxed text-muted', className)} {...props} />
}
