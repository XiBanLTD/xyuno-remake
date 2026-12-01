import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";

export function BillingUser({ name, uid, tenant }: { name: string; uid: string; tenant: string }) {
  const [open, setOpen] = useState(false);
  const pinned = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const firstAction = useRef<HTMLButtonElement>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelLeave = () => clearTimeout(leaveTimer.current);
  useEffect(() => () => clearTimeout(leaveTimer.current), []);
  function close() {
    cancelLeave();
    pinned.current = false;
    setOpen(false);
  }
  function leave() {
    cancelLeave();
    if (!pinned.current) leaveTimer.current = setTimeout(() => setOpen(false), 200);
  }
  async function copy(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(label + "已复制");
    } catch {
      toast.error("复制失败，请选中 ID 手动复制");
    }
  }

  return <Popover open={open} onOpenChange={next => { if (!next) close(); }}>
    <PopoverAnchor asChild>
      <button type="button" ref={trigger} aria-label={name + "，查看用户标识"} aria-haspopup="dialog" aria-expanded={open}
        className="block max-w-full cursor-pointer truncate text-start hover:text-primary hover:underline"
        onPointerEnter={e => { if (e.pointerType === "mouse") { cancelLeave(); setOpen(true); } }}
        onPointerLeave={leave} onFocus={() => { cancelLeave(); setOpen(true); }}
        onKeyDown={e => {
          if (e.key === "Tab" && !e.shiftKey && open && firstAction.current) {
            e.preventDefault(); pinned.current = true; firstAction.current.focus();
          }
        }}
        onClick={() => { if (pinned.current) close(); else { cancelLeave(); pinned.current = true; setOpen(true); } }}>
        {name}
      </button>
    </PopoverAnchor>
    <PopoverContent aria-label="用户标识" align="start" collisionPadding={12} className="grid w-72 max-w-[calc(100vw-2rem)] gap-3 p-3"
      onPointerEnter={cancelLeave} onPointerLeave={leave}
      onFocusCapture={() => { cancelLeave(); pinned.current = true; }}
      onOpenAutoFocus={e => e.preventDefault()} onCloseAutoFocus={e => e.preventDefault()}
      onEscapeKeyDown={() => trigger.current?.focus()}
      onInteractOutside={e => { if (e.target === trigger.current) e.preventDefault(); }}>
      <p className="break-all text-sm font-medium">{name}</p>
      {([["用户 UID", uid], ["租户 ID", tenant]] as const).map(([label, value], index) =>
        <div key={label} className="flex items-center justify-between gap-3">
          <div className="min-w-0"><span className="block text-xs text-muted-foreground">{label}</span>
            <code className="select-all break-all text-xs">{value}</code></div>
          <Button type="button" ref={index === 0 ? firstAction : undefined} size="sm" variant="outline"
            aria-label={"复制" + label} onClick={() => void copy(label, value)}>复制</Button>
        </div>)}
    </PopoverContent>
  </Popover>;
}
