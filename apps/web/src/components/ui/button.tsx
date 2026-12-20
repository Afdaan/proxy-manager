import { cva, type VariantProps } from 'class-variance-authority'
import type { ButtonHTMLAttributes } from 'react'

import { cn } from '../../lib/utils'

const buttonVariants = cva(
  'inline-flex h-9 items-center justify-center gap-2 rounded-md px-3 text-sm font-semibold transition-colors [&_svg]:pointer-events-none [&_svg]:shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        destructive: 'bg-red-600 text-white hover:bg-red-700 focus-visible:ring-red-500',
        link: 'h-auto p-0 text-accent underline-offset-4 hover:underline',
        primary: 'bg-accent text-accent-foreground hover:bg-accent/85',
        secondary: 'border bg-surface text-foreground hover:bg-surface-strong',
        ghost: 'text-muted hover:bg-surface-strong hover:text-foreground',
      },
    },
    defaultVariants: { variant: 'secondary' },
  },
)

interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export function Button({ className, variant, ...props }: ButtonProps) {
  return <button data-slot="button" className={cn(buttonVariants({ variant }), className)} {...props} />
}
