import type * as React from 'react'
import { cn } from '../../lib/utils'
import * as LabelPrimitive from '@radix-ui/react-label'

function Label({
  className,
  ...props
}: React.ComponentProps<typeof LabelPrimitive.Root>) {
  return (
    <LabelPrimitive.Root
      data-slot="label"
      className={cn(
        "text-sm font-medium has-[[role=checkbox]]:cursor-pointer has-[:disabled]:cursor-default",
        className
      )}
      {...props}
    />
  )
}

export { Label }
