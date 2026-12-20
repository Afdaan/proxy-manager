import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import type { ReactElement } from 'react'

export const TooltipProvider = TooltipPrimitive.Provider

export function Tooltip({ children, content }: { children: ReactElement; content: string }) {
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          data-slot="tooltip-content"
          sideOffset={5}
          collisionPadding={12}
          className="z-50 max-w-xs rounded-md bg-foreground px-3 py-1.5 text-xs wrap-anywhere text-background shadow-md"
        >
          {content}
          <TooltipPrimitive.Arrow className="fill-foreground" />
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  )
}
