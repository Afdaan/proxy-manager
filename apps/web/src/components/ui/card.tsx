import type { HTMLAttributes } from 'react'

import { cn } from '../../lib/utils'

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <section
      data-slot="card"
      className={cn(
        'rounded-xl border bg-surface shadow-[0_1px_2px_rgb(25_35_50/0.04),0_1px_0_rgb(25_35_50/0.03)] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.04)]',
        className,
      )}
      {...props}
    />
  )
}
