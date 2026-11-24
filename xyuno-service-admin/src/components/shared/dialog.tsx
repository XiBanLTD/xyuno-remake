import type { ReactNode } from 'react'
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
  closeLabel?: string
  themeClassName?: string
  wide?: boolean
  dirty?: boolean
  busy?: boolean
}

export function Dialog({
  open = true, onClose, title, description, children, footer, closeLabel = '取消',
  themeClassName, wide = false, dirty = false, busy = false,
}: DialogProps) {
  const { requestClose, contentProps, confirmation } = useCloseGuard(onClose, open && dirty, open && busy, themeClassName)

  return (
    <DialogRoot open={open} onOpenChange={nextOpen => { if (!nextOpen) requestClose() }}>
      <DialogContent
        {...contentProps}
        closeDisabled={busy}
        className={cn('admin-form max-h-[90dvh] overflow-y-auto text-card-foreground', wide && 'sm:max-w-2xl', themeClassName)}
      >
        <DialogHeader className="pe-6 text-start">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className={description ? undefined : 'sr-only'}>{description || title}</DialogDescription>
        </DialogHeader>
        {children}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={requestClose}>{closeLabel}</Button>
          {footer}
        </DialogFooter>
        {confirmation}
      </DialogContent>
    </DialogRoot>
  )
}

export { Dialog as GuardedDialog }
