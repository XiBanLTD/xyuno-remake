import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

const addCondition = "__add-condition";

export type FilterItem = {
  id: string;
  label: string;
  node: ReactNode;
  /** True while the draft or the applied query holds a value, so the field never hides a condition. */
  active: boolean;
  /** Pinned fields are always shown; defaults to the first `pinnedCount` items. */
  pinned?: boolean;
  /** Clears this field's value; the page decides whether that also re-queries. Required for fields that are not pinned. */
  onClear?: () => void;
};

/**
 * Common conditions stay in the bar; the rest wait behind "添加条件".
 * Only presentation lives here: values, submit timing and pagination stay with the page.
 */
export function FilterFields({ items, pinnedCount = 3 }: { items: readonly FilterItem[]; pinnedCount?: number }) {
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const [focusId, setFocusId] = useState<string>();
  const slots = useRef(new Map<string, HTMLElement>());
  const addButton = useRef<HTMLButtonElement>(null);
  const pinned = (item: FilterItem, index: number) => item.pinned ?? index < pinnedCount;
  const shown = items.filter((item, index) => pinned(item, index) || item.active || revealed.has(item.id));
  const hidden = items.filter(item => !shown.includes(item));

  useEffect(() => {
    if (!focusId) return;
    if (focusId === addCondition) addButton.current?.focus();
    else slots.current.get(focusId)?.querySelector<HTMLElement>("input, button:not([aria-hidden]), [tabindex]:not([tabindex='-1'])")?.focus();
    setFocusId(undefined);
  }, [focusId]);

  return <>
    {shown.map(item => {
      const removable = !pinned(item, items.indexOf(item)) && !!item.onClear;
      return <div key={item.id} data-filter-slot={item.id} className="inline-flex min-w-0 max-w-full items-center gap-0.5"
        ref={element => { if (element) slots.current.set(item.id, element); else slots.current.delete(item.id); }}>
        {item.node}
        {removable && <Button type="button" variant="ghost" size="sm" className="size-7 p-0 text-muted-foreground" aria-label={"移除条件：" + item.label}
          onClick={() => {
            item.onClear!();
            setRevealed(previous => { const next = new Set(previous); next.delete(item.id); return next; });
            setFocusId(addCondition);
          }}>×</Button>}
      </div>;
    })}
    {hidden.length > 0 && <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={addButton} type="button" variant="outline" size="sm">添加条件</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" onCloseAutoFocus={event => { if (focusId) event.preventDefault(); }}>
        {hidden.map(item => <DropdownMenuItem key={item.id} onSelect={() => {
          setRevealed(previous => new Set(previous).add(item.id));
          setFocusId(item.id);
        }}>{item.label}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>}
  </>;
}
