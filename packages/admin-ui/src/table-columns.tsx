import { Checkbox } from './checkbox'
import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { useColumnWidths, type TableDensity } from "./column-widths";
import { Columns3 } from "./icons/columns-3";
import type { DataColumn } from "./data-table";

type Preferences = { key: string; hidden?: string[]; message?: string };

function readPreferences(key: string): Preferences {
  let saved: string | null;
  try {
    saved = window.localStorage.getItem(key);
  } catch {
    return { key, message: "无法读取浏览器中的列设置，当前使用默认列。" };
  }
  if (saved === null) return { key };
  try {
    const hidden: unknown = JSON.parse(saved);
    if (Array.isArray(hidden) && hidden.every(id => typeof id === "string")) return { key, hidden };
  } catch {
    // An invalid JSON value and an obsolete data format both use the default columns.
  }
  return { key, message: "保存的列设置格式无效，当前使用默认列。" };
}

function readDensity(key: string): TableDensity {
  try {
    return window.localStorage.getItem(key) === "compact" ? "compact" : "standard";
  } catch {
    return "standard";
  }
}

export function useTableColumns<T>(app: "business" | "service", tableId: string, columns: readonly DataColumn<T>[], defaults: { hidden?: readonly string[] } = {}) {
  // Hiding the last column moves the editor to another header and remounts its popover.
  const [editorOpen, setEditorOpen] = useState(false);
  const sizing = useColumnWidths(`xyuno:${app}:table-widths:v1:${tableId}`);
  const key = `xyuno:${app}:table-columns:v1:${tableId}`;
  const [saved, setSaved] = useState(() => readPreferences(key));
  const current = saved.key === key ? saved : readPreferences(key);
  if (saved.key !== key) setSaved(current);

  const densityKey = `xyuno:${app}:table-density:v1:${tableId}`;
  const [density, setDensity] = useState<{ key: string; value: TableDensity }>(() => ({ key: densityKey, value: readDensity(densityKey) }));
  const currentDensity = density.key === densityKey ? density.value : readDensity(densityKey);
  if (density.key !== densityKey) setDensity({ key: densityKey, value: currentDensity });
  function saveDensity(value: TableDensity) {
    try {
      if (value === "compact") window.localStorage.setItem(densityKey, value);
      else window.localStorage.removeItem(densityKey);
    } catch {
      // Unsaved density still applies to the current page.
    }
    setDensity({ key: densityKey, value });
  }

  const editable = columns.filter(column => !column.fixed);
  const hidden = new Set(editable.filter(column => (current.hidden ?? defaults.hidden ?? []).includes(column.id)).map(column => column.id));
  if (editable.length && hidden.size === editable.length) hidden.delete(editable[0].id);
  const visibleColumns = columns.filter(column => !hidden.has(column.id));

  function save(next: string[] | undefined) {
    let message: string | undefined;
    try {
      if (next !== undefined) window.localStorage.setItem(key, JSON.stringify(next));
      else window.localStorage.removeItem(key);
    } catch {
      message = "浏览器未能保存列设置，本次修改仅在当前页面生效。";
    }
    setSaved({ key, hidden: next, message });
  }

  const editor = editable.length > 0 && <Popover.Root open={editorOpen} onOpenChange={setEditorOpen}>
    <Popover.Trigger type="button" data-slot="button" aria-label="编辑列" title="编辑列"
      className="inline-flex size-9 shrink-0 items-center justify-center rounded-md border bg-background shadow-xs transition-all outline-none hover:bg-accent hover:text-accent-foreground focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] dark:border-input dark:bg-input/30 dark:hover:bg-input/50">
      <Columns3 aria-hidden="true" />
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content aria-label="编辑列" align="end" sideOffset={5}
        className="z-50 flex max-h-[var(--radix-popover-content-available-height)] w-56 max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-lg border bg-popover p-3 text-sm text-popover-foreground shadow-md">
        <div className="flex items-center justify-between gap-2">
          <p className="font-medium">行高</p>
          <div role="group" aria-label="行高" className="inline-flex rounded-md bg-muted p-0.5">
            {([["standard", "标准"], ["compact", "紧凑"]] as const).map(([value, label]) =>
              <button key={value} type="button" aria-pressed={currentDensity === value} onClick={() => saveDensity(value)}
                className="rounded px-2 py-0.5 text-xs text-muted-foreground outline-none aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm focus-visible:ring-2 focus-visible:ring-ring">{label}</button>)}
          </div>
        </div>
        <p className="border-t pt-2 font-medium">显示的列</p>
        <div className="min-h-0 max-h-[min(45vh,20rem)] overflow-y-auto">
          {columns.map(column => <label key={column.id} className="flex items-center gap-2 rounded px-1 py-1.5 has-disabled:text-muted-foreground">
            <Checkbox className="size-4 accent-primary" checked={!hidden.has(column.id)}
              disabled={column.fixed || (!hidden.has(column.id) && editable.length - hidden.size === 1)}
              onCheckedChange={checked => {
                const next = new Set(hidden);
                if (checked === true) next.delete(column.id);
                else next.add(column.id);
                save([...next]);
              }} />
            {column.label ?? column.header}
          </label>)}
        </div>
        {sizing.message && <p role="status" className="text-xs text-destructive">{sizing.message}</p>}
        <button type="button" disabled={!sizing.widths.size && !sizing.message} className="flex shrink-0 items-center rounded px-1 py-1.5 text-left text-sm text-primary outline-none enabled:hover:bg-accent enabled:hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:text-muted-foreground"
          onClick={sizing.reset}>恢复默认列宽</button>
        {current.message && <p role="status" className="text-xs text-destructive">{current.message}</p>}
        <button type="button" disabled={current.hidden === undefined && !current.message} className="flex shrink-0 items-center rounded px-1 py-1.5 text-left text-sm text-primary outline-none enabled:hover:bg-accent enabled:hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:text-muted-foreground"
          onClick={() => save(undefined)}>恢复默认</button>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
  return { visibleColumns, editor, sizing: { ...sizing, density: currentDensity } };
}
