import type { RefObject } from "react"
import { useAdminCloseGuard } from "@xinyuzhou/admin-ui/admin"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'

export type CloseConfirmationCopy = { title: string; description: string; continueLabel: string; discardLabel: string }
const defaultCopy: CloseConfirmationCopy = {
  title: '放弃未保存的修改？', description: '有未保存的修改，关闭后将放弃这些修改。', continueLabel: '继续编辑', discardLabel: '放弃修改',
}

export function useCloseGuard(onClose: () => void, dirty: boolean, busy: boolean, themeClassName?: string, completed?: RefObject<boolean>, copy: CloseConfirmationCopy = defaultCopy) {
  return useAdminCloseGuard(onClose, { dirty, busy, completed }, ({ open, cancel, discard }) => (
    <AlertDialog open={open} onOpenChange={next => { if (!next) cancel() }}>
      <AlertDialogContent className={themeClassName}>
        <AlertDialogHeader>
          <AlertDialogTitle>{copy.title}</AlertDialogTitle>
          <AlertDialogDescription>{copy.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={cancel}>{copy.continueLabel}</AlertDialogCancel>
          <AlertDialogAction disabled={busy} onClick={event => { event.preventDefault(); discard() }}>{copy.discardLabel}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  ))
}
