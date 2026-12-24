import * as DialogPrimitive from '@radix-ui/react-dialog'
import type { ComponentProps } from 'react'

import { cn } from '../../lib/utils'

export const Dialog = DialogPrimitive.Root
export const DialogTitle = DialogPrimitive.Title
export const DialogDescription = DialogPrimitive.Description

export function DialogContent({ className, ...props }: ComponentProps<typeof DialogPrimitive.Content>) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay data-slot="dialog-overlay" className="fixed inset-0 z-40 bg-foreground/35 backdrop-blur-[2px] dark:bg-black/65" />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          'fixed top-1/2 left-1/2 z-50 max-h-[92dvh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto overscroll-contain rounded-xl border bg-surface shadow-[0_20px_50px_rgb(16_19_24/0.2)] outline-none dark:shadow-[0_24px_60px_rgb(0_0_0/0.55),inset_0_1px_0_rgb(255_255_255/0.06)]',
          className,
        )}
        {...props}
      />
    </DialogPrimitive.Portal>
  )
}
