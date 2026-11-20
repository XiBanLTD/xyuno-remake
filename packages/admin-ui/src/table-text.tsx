import * as React from 'react'
import * as Popover from '@radix-ui/react-popover'
import { twMerge } from 'tailwind-merge'

function updateTextTabStop(element: HTMLElement) {
  if (element.scrollWidth > element.clientWidth) element.tabIndex = 0
  else element.removeAttribute('tabindex')
}

let textSizes: ResizeObserver | undefined

export function TableText({ children, className, interactive = false }: {
  children: React.ReactNode
  className?: string
  interactive?: boolean
}) {
  const anchor = React.useRef<HTMLSpanElement>(null!)
  const [fullText, setFullText] = React.useState('')
  React.useLayoutEffect(() => {
    const element = anchor.current!
    const control = interactive ? element.closest<HTMLElement>('button, a[href], [tabindex]') : element
    const show = () => setFullText(element.scrollWidth > element.clientWidth ? element.textContent || '' : '')
    const hide = () => setFullText('')
    control?.addEventListener('focus', show)
    control?.addEventListener('blur', hide)
    if (!interactive) {
      updateTextTabStop(element)
      if (typeof ResizeObserver !== 'undefined') {
        textSizes ??= new ResizeObserver(entries => entries.forEach(entry => updateTextTabStop(entry.target as HTMLElement)))
        textSizes.observe(element)
      }
    }
    return () => {
      control?.removeEventListener('focus', show)
      control?.removeEventListener('blur', hide)
      if (!interactive) textSizes?.unobserve(element)
    }
  }, [children, interactive])
  return <>
    <span ref={anchor} className={twMerge('inline-block max-w-48 min-w-0 truncate align-middle', className)}
      onPointerEnter={event => {
        const element = event.currentTarget
        if (event.pointerType !== 'touch' && element.scrollWidth > element.clientWidth) setFullText(element.textContent || '')
      }} onPointerLeave={() => setFullText('')}>{children}</span>
    {fullText && <Popover.Root open onOpenChange={open => { if (!open) setFullText('') }}>
      <Popover.Anchor virtualRef={anchor} />
      <Popover.Portal><Popover.Content role="tooltip" side="top" sideOffset={4} collisionPadding={8}
        onOpenAutoFocus={event => event.preventDefault()} onCloseAutoFocus={event => event.preventDefault()}
        className="pointer-events-none z-50 max-w-[min(28rem,90vw)] rounded-md bg-foreground px-3 py-1.5 text-sm font-normal whitespace-pre-wrap text-background shadow-md [overflow-wrap:anywhere]">
        {fullText}
      </Popover.Content></Popover.Portal>
    </Popover.Root>}
  </>
}
