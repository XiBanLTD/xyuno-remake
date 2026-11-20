import { useRef, useState } from 'react'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'

export function useCloseGuard(onClose: () => void, dirty: boolean, busy: boolean, themeClassName?: string) {
  const [confirm, setConfirm] = useState(false)
  const opener = useRef<HTMLElement | null>(null)

  function requestClose() {
    if (busy) return
    if (dirty) setConfirm(true)
    else onClose()
  }

  const contentProps = {
    onOpenAutoFocus: () => {
      opener.current = document.activeElement as HTMLElement | null
      setConfirm(false)
    },
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault()
      opener.current?.focus()
    },
    onEscapeKeyDown: (event: Event) => {
      if (busy || confirm) event.preventDefault()
    },
    onPointerDownOutside: (event: Event) => {
      if (busy || confirm) event.preventDefault()
    },
  }
  const confirmation = (
    <AlertDialog open={confirm} onOpenChange={setConfirm}>
      <AlertDialogContent className={themeClassName}>
        <AlertDialogHeader>
          <AlertDialogTitle>放弃未保存的修改？</AlertDialogTitle>
          <AlertDialogDescription>有未保存的修改，关闭后将放弃这些修改。</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>继续编辑</AlertDialogCancel>
          <AlertDialogAction disabled={busy} onClick={onClose}>放弃修改</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
  return { requestClose, contentProps, confirmation }
}
