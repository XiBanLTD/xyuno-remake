import { Children, isValidElement, useRef, type ComponentProps, type ReactNode } from 'react'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from './select'

type Props = Omit<ComponentProps<'select'>, 'onChange' | 'multiple' | 'size' | 'ref'> & {
  onValueChange: (value: string) => void
}
type Option = { value: string; label: ReactNode; disabled?: boolean }
const emptyOption = '__xyuno_empty_option__'

function optionsFrom(children: ReactNode): Option[] {
  return Children.toArray(children).flatMap(child => {
    if (!isValidElement<ComponentProps<'option'>>(child)) return []
    if (child.type === 'option') return [{
      value: String(child.props.value ?? child.props.children ?? ''),
      label: child.props.children,
      disabled: child.props.disabled,
    }]
    return optionsFrom(child.props.children)
  })
}

/** Reuse the shared shadcn Select for simple single-choice controls, including empty options. */
export function SelectControl({ value, defaultValue, onValueChange, children, disabled, required, name,
  className, id, ...triggerProps }: Props) {
  const options = optionsFrom(children)
  const trigger = useRef<HTMLButtonElement>(null)
  const placeholder = options.find(option => option.value === '')?.label
  const encode = (value: unknown) => String(value ?? '') || (required ? '' : emptyOption)
  return <>
    <Select value={value === undefined ? undefined : encode(value)}
    defaultValue={defaultValue === undefined ? undefined : encode(defaultValue)}
    onValueChange={next => onValueChange(next === emptyOption ? '' : next)}
    disabled={disabled}>
    <SelectTrigger {...triggerProps as ComponentProps<typeof SelectTrigger>} id={id} ref={trigger}
      aria-required={required}
      className={className || 'w-full min-w-0'}>
      <SelectValue placeholder={placeholder} />
    </SelectTrigger>
    <SelectContent>{options.filter(option => !required || option.value !== '').map(option =>
      <SelectItem key={option.value} value={option.value || emptyOption} data-value={option.value} disabled={option.disabled}>
        {option.label}
      </SelectItem>)}
    </SelectContent>
  </Select>
    {/* Radix omits its empty native option for a controlled empty string. Keep the
        actual values for HTML required validation, form data and form reset. */}
    <select data-slot="select-native" value={value} defaultValue={defaultValue} name={name} required={required} disabled={disabled}
      aria-label={triggerProps['aria-label']} aria-hidden="true" tabIndex={-1} className="sr-only"
      onFocus={() => trigger.current?.focus()} onChange={event => onValueChange(event.target.value)}>
      {children}
    </select>
  </>
}
