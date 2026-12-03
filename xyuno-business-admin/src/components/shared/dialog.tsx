import { useRef, type ReactNode, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "../ui/button";
import { useCloseGuard, type CloseConfirmationCopy } from "./use-close-guard";

export function GuardedDialog({ title, description, children, onClose, dirty = false, busy = false, wide = false, footer, completed, closeConfirmation, initialFocus, scrollBody = false, showCloseButton = true, className }: {
  title: string; description?: string; children: ReactNode; onClose: () => void;
  closeConfirmation?: CloseConfirmationCopy;
  dirty?: boolean; busy?: boolean; wide?: boolean; footer?: ReactNode; completed?: RefObject<boolean>;
  initialFocus?: "title"; scrollBody?: boolean; showCloseButton?: boolean; className?: string;
}) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const { requestClose, contentProps, confirmation } = useCloseGuard(onClose, dirty, busy, undefined, completed, closeConfirmation);
  return <Dialog open onOpenChange={open => { if (!open) requestClose(); }}>
    <DialogContent {...contentProps} className={cn("admin-form max-h-[90dvh]", scrollBody ? "flex flex-col overflow-hidden" : "overflow-y-auto", wide && "sm:max-w-2xl", className)}
      onOpenAutoFocus={event => {
        contentProps.onOpenAutoFocus();
        if (initialFocus === "title") {
          event.preventDefault();
          titleRef.current?.focus();
        }
      }}>
      <DialogHeader className="shrink-0 pe-6">
        <DialogTitle ref={titleRef} tabIndex={initialFocus === "title" ? -1 : undefined}>{title}</DialogTitle>
        <DialogDescription className={description ? "" : "sr-only"}>{description || title}</DialogDescription>
      </DialogHeader>
      {scrollBody ? <div className="grid min-h-0 gap-4 overflow-y-auto p-1 -m-1">{children}</div> : children}
      {(showCloseButton || footer) && <DialogFooter className="shrink-0">
        {showCloseButton && <Button variant="outline" disabled={busy} onClick={requestClose}>取消</Button>}
        {footer}
      </DialogFooter>}
      {confirmation}
    </DialogContent>
  </Dialog>;
}
