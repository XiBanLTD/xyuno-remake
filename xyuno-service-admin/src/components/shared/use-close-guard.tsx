import type { RefObject } from "react"
import { useAdminCloseGuard } from "@xinyuzhou/admin-ui/admin"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'

export function useCloseGuard(onClose: () => void, dirty: boolean, busy: boolean, themeClassName?: string, completed?: RefObject<boolean>) {
  return useAdminCloseGuard(onClose, { dirty, busy, completed }, ({ open, cancel, discard }) => (
    <AlertDialog open={open} onOpenChange={next => { if (!next) cancel() }}>
      <AlertDialogContent className={themeClassName}>
        <AlertDialogHeader>
          <AlertDialogTitle>放弃未保存的修改？</AlertDialogTitle>
          <AlertDialogDescription>有未保存的修改，关闭后将放弃这些修改。</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={cancel}>继续编辑</AlertDialogCancel>
          <AlertDialogAction disabled={busy} onClick={event => { event.preventDefault(); discard() }}>放弃修改</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  ))
}
