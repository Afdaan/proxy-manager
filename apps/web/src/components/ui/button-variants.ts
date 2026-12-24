import { cva } from 'class-variance-authority'

export const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-semibold whitespace-nowrap transition-[color,background-color,border-color,box-shadow,transform] duration-150 [&_svg]:pointer-events-none [&_svg]:shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        destructive: 'bg-red-600 text-white shadow-xs hover:bg-red-700 active:scale-[0.98] focus-visible:ring-red-500',
        link: 'h-auto p-0 text-accent underline-offset-4 hover:underline',
        primary: 'bg-accent text-accent-foreground shadow-xs hover:bg-accent/90 active:scale-[0.98]',
        secondary: 'border bg-surface text-foreground shadow-xs hover:bg-surface-strong active:scale-[0.98]',
        ghost: 'text-muted hover:bg-surface-strong hover:text-foreground active:scale-[0.98]',
      },
      size: {
        default: 'h-9 px-3',
        sm: 'h-8 px-2.5 text-xs',
        lg: 'h-10 px-4',
        icon: 'size-9 px-0',
      },
    },
    defaultVariants: { variant: 'secondary', size: 'default' },
  },
)
