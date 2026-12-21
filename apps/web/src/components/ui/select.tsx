import * as SelectPrimitive from '@radix-ui/react-select'
import { Check, ChevronDown } from 'lucide-react'
import type { ComponentProps } from 'react'

import { cn } from '../../lib/utils'

export function Select({ children, className, placeholder, label, ...props }: ComponentProps<typeof SelectPrimitive.Root> & { className?: string; placeholder?: string; label?: string }) {
  return (
    <SelectPrimitive.Root {...props}>
      <SelectPrimitive.Trigger
        aria-label={label}
        data-slot="select-trigger"
        className={cn(
          'flex h-9 w-full min-w-0 items-center justify-between gap-2 rounded-md border px-3 text-sm font-normal shadow-xs outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/25 disabled:opacity-50 dark:bg-background/60 [&>span]:truncate',
          className,
        )}
      >
        <SelectPrimitive.Value placeholder={placeholder} />
        <SelectPrimitive.Icon asChild><ChevronDown className="size-4 shrink-0 text-muted" /></SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          data-slot="select-content"
          position="popper"
          sideOffset={4}
          className="z-50 max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) overflow-hidden rounded-md border bg-surface text-foreground shadow-md"
        >
          <SelectPrimitive.Viewport className="max-w-[90vw] p-1">{children}</SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  )
}

export function SelectItem({ children, className, ...props }: ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn('relative flex cursor-pointer items-center rounded-sm py-1.5 pr-8 pl-2 text-sm wrap-anywhere outline-none select-none focus:bg-surface-strong data-[disabled]:opacity-50', className)}
      {...props}
    >
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator className="absolute right-2"><Check className="size-4 text-accent" /></SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  )
}
