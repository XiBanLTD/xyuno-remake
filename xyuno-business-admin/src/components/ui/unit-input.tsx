import * as React from 'react'
import { cn } from '@/lib/utils'

/**
 * A text box with its unit inside the same frame, so labels no longer carry "（毫秒）" or "（分钟）".
 * The unit is announced through aria-describedby together with any caller description.
 */
function UnitInput({ unit, className, 'aria-describedby': describedBy, ...props }: React.ComponentProps<'input'> & { unit: string }) {
  const unitId = React.useId()
  return (
    <span data-slot='unit-input' className={cn(
      'flex h-9 w-full min-w-0 items-center rounded-md border border-input bg-transparent shadow-xs transition-[color,box-shadow] dark:bg-input/30',
      'focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50',
      'has-[input[aria-invalid=true]]:border-destructive has-[input[aria-invalid=true]]:ring-destructive/20',
      'has-[input:disabled]:cursor-not-allowed has-[input:disabled]:opacity-50',
      className,
    )}>
      <input data-slot='input' aria-describedby={[describedBy, unitId].filter(Boolean).join(' ')}
        className='h-full min-w-0 flex-1 bg-transparent px-3 py-1 text-base tabular-nums outline-none placeholder:text-muted-foreground disabled:pointer-events-none md:text-sm [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none'
        {...props} />
      <span id={unitId} className='shrink-0 border-s px-2.5 text-sm text-muted-foreground'>{unit}</span>
    </span>
  )
}
export { UnitInput }
