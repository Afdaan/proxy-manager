import * as AlertDialogPrimitive from '@radix-ui/react-alert-dialog'
import { useState, type ComponentProps } from 'react'

import { cn } from '../../lib/utils'

export const AlertDialog = AlertDialogPrimitive.Root
export const AlertDialogTitle = AlertDialogPrimitive.Title
export const AlertDialogDescription = AlertDialogPrimitive.Description
export const AlertDialogCancel = AlertDialogPrimitive.Cancel
export const AlertDialogAction = AlertDialogPrimitive.Action

export function AlertDialogContent({ className, ...props }: ComponentProps<typeof AlertDialogPrimitive.Content>) {
  const [opener] = useState(() => document.activeElement)
  return (
    <AlertDialogPrimitive.Portal>
      <AlertDialogPrimitive.Overlay data-slot="alert-dialog-overlay" className="fixed inset-0 z-50 bg-foreground/35 backdrop-blur-[2px] dark:bg-black/65" />
      <AlertDialogPrimitive.Content
        data-slot="alert-dialog-content"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (opener instanceof HTMLElement) opener.focus({ preventScroll: true })
        }}
        className={cn(
          'fixed top-1/2 left-1/2 z-50 grid max-h-[92dvh] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto rounded-xl border bg-surface p-6 shadow-[0_20px_50px_rgb(16_19_24/0.2)] outline-none dark:shadow-[0_24px_60px_rgb(0_0_0/0.55),inset_0_1px_0_rgb(255_255_255/0.06)]',
          className,
        )}
        {...props}
      />
    </AlertDialogPrimitive.Portal>
  )
}
