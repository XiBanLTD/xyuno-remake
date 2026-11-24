import type { ReactNode, RefObject } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "../ui/button";
import { useCloseGuard } from "./use-close-guard";

export function GuardedDialog({ title, description, children, onClose, dirty = false, busy = false, wide = false, footer, completed }: {
  title: string; description?: string; children: ReactNode; onClose: () => void;
  dirty?: boolean; busy?: boolean; wide?: boolean; footer?: ReactNode; completed?: RefObject<boolean>;
}) {
  const { requestClose, contentProps, confirmation } = useCloseGuard(onClose, dirty, busy, undefined, completed);
  return <Dialog open onOpenChange={open => { if (!open) requestClose(); }}>
    <DialogContent {...contentProps} className={`admin-form max-h-[90dvh] overflow-y-auto ${wide ? "sm:max-w-2xl" : ""}`}>
      <DialogHeader className="pe-6">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className={description ? "" : "sr-only"}>{description || title}</DialogDescription>
      </DialogHeader>
      {children}
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={requestClose}>取消</Button>
        {footer}
      </DialogFooter>
      {confirmation}
    </DialogContent>
  </Dialog>;
}
