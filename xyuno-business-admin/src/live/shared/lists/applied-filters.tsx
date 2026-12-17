import { useEffect, useLayoutEffect, useRef } from "react";
import { Button } from "@/components/ui/button";

export type AppliedFilterItem = { key: string; label: string; value: string; onRemove: () => void };

export function AppliedFilters({ items, onClear, focusOnEmpty }: { items: AppliedFilterItem[]; onClear?: () => void; focusOnEmpty?: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<{ keys: string[]; index: number; trigger: HTMLButtonElement } | null>(null);
  useEffect(() => {
    const cancelMovedFocus = (event: FocusEvent) => {
      if (pendingFocus.current && event.target !== pendingFocus.current.trigger) pendingFocus.current = null;
    };
    document.addEventListener("focusin", cancelMovedFocus);
    return () => document.removeEventListener("focusin", cancelMovedFocus);
  }, []);
  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (!pending || pending.keys.some(key => items.some(item => item.key === key))) return;
    pendingFocus.current = null;
    const active = document.activeElement;
    if (active !== pending.trigger && active !== document.body) return;
    const buttons = root.current?.querySelectorAll<HTMLButtonElement>("[data-applied-filter-remove]");
    if (buttons?.length) buttons[Math.min(pending.index, buttons.length - 1)].focus();
    else focusOnEmpty?.();
  }, [items, focusOnEmpty]);
  if (!items.length) return null;
  return <div ref={root} role="group" aria-label="已生效筛选" className="flex min-w-0 flex-wrap items-center gap-2">
    <span className="text-xs text-muted-foreground">已生效筛选</span>
    {items.map((item, index) => <Button type="button" data-applied-filter-remove key={item.key} variant="outline" size="sm" className="h-auto max-w-full gap-2 py-1 text-xs font-normal whitespace-normal text-start" title={`${item.label}：${item.value}`} aria-label={`移除筛选：${item.label}：${item.value}`} onClick={event => { pendingFocus.current = event.detail === 0 ? { keys: [item.key], index, trigger: event.currentTarget } : null; item.onRemove(); }}>
      <span className="min-w-0 [overflow-wrap:anywhere]"><span className="text-muted-foreground">{item.label}：</span>{item.value}</span><span aria-hidden="true">×</span>
    </Button>)}
    {items.length > 1 && onClear && <Button type="button" variant="ghost" size="sm" className="h-auto py-1 text-xs text-muted-foreground" onClick={event => { pendingFocus.current = event.detail === 0 ? { keys: items.map(item => item.key), index: 0, trigger: event.currentTarget } : null; onClear(); }}>清空筛选</Button>}
  </div>;
}
