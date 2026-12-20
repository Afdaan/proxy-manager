import type * as React from 'react'
import { cn } from '../../lib/utils'
import * as ProgressPrimitive from '@radix-ui/react-progress'

function IndeterminateProgress({
  className,
  ...props
}: Omit<React.ComponentProps<typeof ProgressPrimitive.Root>, 'value'>) {
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      className={cn(
        "relative h-[3px] w-full overflow-hidden bg-border",
        className
      )}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className="h-full w-2/5 bg-accent motion-safe:animate-[progress_1.25s_ease-in-out_infinite_alternate]"
      />
    </ProgressPrimitive.Root>
  )
}

export { IndeterminateProgress }
