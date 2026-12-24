import type * as React from 'react'
import { cn } from '../../lib/utils'
import * as ProgressPrimitive from '@radix-ui/react-progress'

function Progress({
  className,
  value,
  ...props
}: React.ComponentProps<typeof ProgressPrimitive.Root>) {
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      value={value}
      className={cn(
        'relative h-1.5 w-full overflow-hidden rounded-full bg-surface-strong',
        className,
      )}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className="h-full w-full flex-1 rounded-full bg-accent transition-transform duration-300"
        style={{ transform: `translateX(-${100 - (value || 0)}%)` }}
      />
    </ProgressPrimitive.Root>
  )
}

function IndeterminateProgress({
  className,
  ...props
}: Omit<React.ComponentProps<typeof ProgressPrimitive.Root>, 'value'>) {
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      className={cn(
        'relative h-[3px] w-full overflow-hidden bg-border',
        className,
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

export { Progress, IndeterminateProgress }
