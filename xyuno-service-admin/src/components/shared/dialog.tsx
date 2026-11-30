import { useRef, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog as DialogRoot, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { useCloseGuard } from './use-close-guard'

export type DialogProps = {
  open?: boolean
  onClose: () => void
  title: string
  description?: string
  children: ReactNode
  footer?: ReactNode
  showCloseButton?: boolean
  closeLabel?: string
  themeClassName?: string
  wide?: boolean
  dirty?: boolean
  busy?: boolean
  initialFocus?: "title"
  scrollBody?: boolean
}

export function Dialog({
  open = true, onClose, title, description, children, footer, closeLabel = '取消', showCloseButton = true,
  themeClassName, wide = false, dirty = false, busy = false, initialFocus, scrollBody = false,
}: DialogProps) {
  const titleRef = useRef<HTMLHeadingElement>(null)
  const { requestClose, contentProps, confirmation } = useCloseGuard(onClose, open && dirty, open && busy, themeClassName)

  return (
    <DialogRoot open={open} onOpenChange={nextOpen => { if (!nextOpen) requestClose() }}>
      <DialogContent
        {...contentProps}
        closeDisabled={busy}
        onOpenAutoFocus={event => {
          contentProps.onOpenAutoFocus()
          if (initialFocus === "title") {
            event.preventDefault()
            titleRef.current?.focus()
          }
        }}
        className={cn('admin-form max-h-[90dvh] text-card-foreground', scrollBody ? 'flex flex-col overflow-hidden' : 'overflow-y-auto', wide && 'sm:max-w-2xl', themeClassName)}
      >
        <DialogHeader className="shrink-0 pe-6 text-start">
          <DialogTitle ref={titleRef} tabIndex={initialFocus === "title" ? -1 : undefined}>{title}</DialogTitle>
          <DialogDescription className={description ? undefined : 'sr-only'}>{description || title}</DialogDescription>
        </DialogHeader>
        {scrollBody ? <div className="grid min-h-0 gap-4 overflow-y-auto p-1 -m-1">{children}</div> : children}
        {(showCloseButton || footer) && <DialogFooter className="shrink-0">
          {showCloseButton && <Button type="button" variant="outline" disabled={busy} onClick={requestClose}>{closeLabel}</Button>}
          {footer}
        </DialogFooter>}
        {confirmation}
      </DialogContent>
    </DialogRoot>
  )
}

export { Dialog as GuardedDialog }
