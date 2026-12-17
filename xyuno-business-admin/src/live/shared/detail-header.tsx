import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

/** Copies the current address, which already carries the open record and its filters. */
export function CopyLinkButton({ label = "复制链接" }: { label?: string }) {
  const [busy, setBusy] = useState(false);
  return <Button type="button" variant="outline" disabled={busy} onClick={async () => {
    setBusy(true);
    try {
      await navigator.clipboard.writeText(window.location.href);
      toast.success("已复制详情链接");
    } catch {
      toast.error("复制失败，请手动复制地址栏链接");
    } finally {
      setBusy(false);
    }
  }}>{label}</Button>;
}

const editable = (element: Element | null) => !!element?.closest("input, textarea, select, [contenteditable=''], [contenteditable=true], [role=textbox]");
// Dialogs, sheets, menus and popovers own Escape while they are open.
const overlayOpen = () => !!document.querySelector('[role=dialog], [role=alertdialog], [role=menu], [data-radix-popper-content-wrapper]');

/** Page-level shortcuts for a full-page detail; ignored while typing or while an overlay is open. */
export function useDetailShortcuts(handlers: { close?: () => void; previous?: () => void; next?: () => void }) {
  const latest = useRef(handlers);
  latest.current = handlers;
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      if (editable(document.activeElement) || overlayOpen()) return;
      const action = event.key === "Escape" ? latest.current.close
        : event.key === "j" || event.key === "J" ? latest.current.next
        : event.key === "k" || event.key === "K" ? latest.current.previous : undefined;
      if (!action) return;
      event.preventDefault();
      action();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
}
