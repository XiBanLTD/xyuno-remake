import type { ReactNode, RefObject } from 'react'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { cn } from '@/lib/utils'
import { useCloseGuard } from './use-close-guard'

type RightDrawerProps = {
  open?: boolean
  onClose: () => void
  title: string
  description?: string
  children: ReactNode
  footer?: ReactNode
  footerStart?: ReactNode
  themeClassName?: string
  dirty?: boolean
  completed?: RefObject<boolean>
  busy?: boolean
}

export function RightDrawer({
  open = true, onClose, title, description, children, footer, footerStart, themeClassName, dirty = false, busy = false, completed,
}: RightDrawerProps) {
  const { requestClose, contentProps, confirmation } = useCloseGuard(onClose, open && dirty, open && busy, themeClassName, completed)

  return (
    <Sheet open={open} onOpenChange={next => { if (!next) requestClose() }}>
      <SheetContent side="right" closeDisabled={busy} {...contentProps}
        className={cn(
          'w-[min(92vw,32rem)] gap-0 bg-card text-card-foreground sm:max-w-lg',
          'rtl:inset-e-auto rtl:inset-s-0 rtl:border-s-0 rtl:border-e rtl:data-[state=open]:slide-in-from-right rtl:data-[state=closed]:slide-out-to-right',
          'motion-reduce:animate-none',
          themeClassName,
        )}>
        <SheetHeader className="gap-1 border-b p-4 pe-12 [overflow-wrap:anywhere]">
          <SheetTitle className="text-lg">{title}</SheetTitle>
          <SheetDescription className={description ? undefined : 'sr-only'}>{description || title}</SheetDescription>
        </SheetHeader>
        <div className="admin-form min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">{children}</div>
        <SheetFooter className={cn("flex-row flex-wrap justify-end border-t px-4 py-3", footerStart && "max-[479px]:grid max-[479px]:grid-cols-2")}>
          {footerStart}
          <Button variant="outline" disabled={busy} onClick={requestClose}>关闭</Button>
          {footer}
        </SheetFooter>
        {confirmation}
      </SheetContent>
    </Sheet>
  )
}
