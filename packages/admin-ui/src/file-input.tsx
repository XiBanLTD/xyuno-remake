import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react'

type Props = Omit<ComponentProps<'input'>, 'type'> & {
  renderButton: (props: ComponentProps<'button'>) => ReactNode
}

/** The native picker retains form validation; the visible trigger uses the app's Button. */
export function FileInput({ renderButton, className, ref, id, onChange, ...props }: Props) {
  const generatedId = useId()
  const inputId = id || generatedId
  const statusId = generatedId + '-status'
  const picker = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [name, setName] = useState('')
  useEffect(() => {
    const form = picker.current?.form
    const reset = () => setName('')
    form?.addEventListener('reset', reset)
    return () => form?.removeEventListener('reset', reset)
  }, [])
  return <div className={['flex min-w-0 flex-wrap items-center gap-2', className].filter(Boolean).join(' ')}>
    {renderButton({ type: 'button', ref: trigger, id: inputId, disabled: props.disabled,
      'aria-label': props['aria-label'], 'aria-labelledby': props['aria-labelledby'],
      'aria-required': props.required,
      'aria-describedby': [props['aria-describedby'], statusId].filter(Boolean).join(' '),
      'aria-invalid': props['aria-invalid'],
      onClick: () => picker.current?.click(),
      children: name ? '重新选择文件' : '选择文件',
    })}
    <input {...props} id={inputId + '-native'} type="file" tabIndex={-1} aria-hidden="true" className="sr-only"
      onFocus={() => trigger.current?.focus()}
      ref={element => {
        picker.current = element
        if (typeof ref === 'function') return ref(element)
        if (ref) ref.current = element
      }}
      onChange={event => {
        const input = event.currentTarget
        onChange?.(event)
        setName(Array.from(input.files || []).map(file => file.name).join('、'))
      }} />
    <span id={statusId} role="status" className="min-w-0 break-all text-sm text-muted-foreground">
      {name || '未选择文件'}
    </span>
  </div>
}
