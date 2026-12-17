import { useRef, useState, type PointerEvent } from "react";

const minWidth = 48;
const maxWidth = 4096;
const clamp = (value: number) => Math.max(minWidth, Math.min(maxWidth, Math.round(value)));

function readWidths(key: string) {
  let widths = new Map<string, number>();
  let message = "";
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const data: unknown = JSON.parse(raw);
      if (typeof data !== "object" || !data || Array.isArray(data)) throw Error("invalid widths");
      const entries = Object.entries(data);
      if (!entries.every(([, width]) => typeof width === "number" && Number.isInteger(width) && clamp(width) === width))
        throw Error("invalid width");
      widths = new Map(entries);
    }
  } catch {
    message = "无法读取已保存的列宽，当前使用默认列宽。";
  }
  return { key, widths, message };
}

export function useColumnWidths(key: string) {
  const [saved, setSaved] = useState(() => readWidths(key));
  const current = saved.key === key ? saved : readWidths(key);
  if (saved.key !== key) setSaved(current);
  function save(widths: Map<string, number>) {
    let message = "";
    try {
      if (widths.size) localStorage.setItem(key, JSON.stringify(Object.fromEntries(widths)));
      else localStorage.removeItem(key);
    } catch {
      message = "浏览器未能保存列宽，本次修改仅在当前页面生效。";
    }
    setSaved({ key, widths, message });
  }
  return { ...current, reset: () => save(new Map()), change: (id: string, width?: number) => {
    const next = new Map(current.widths);
    next.delete(id);
    if (width !== undefined) next.set(id, clamp(width));
    save(next);
  } };
}

export type TableDensity = "standard" | "compact";
/** Saved widths plus the row density chosen in the same column editor. */
export type ColumnWidths = ReturnType<typeof useColumnWidths> & { density?: TableDensity };

export function ColumnResizer({ label, width, preview, commit }: {
  label: string; width: number; preview: (width?: number) => void; commit: (width?: number) => void;
}) {
  const drag = useRef<{ pointer: number; x: number; width: number } | null>(null);
  function nextWidth(event: PointerEvent) {
    const start = drag.current!;
    const direction = getComputedStyle(event.currentTarget).direction === "rtl" ? -1 : 1;
    return clamp(start.width + direction * (event.clientX - start.x));
  }
  function cancel() { drag.current = null; preview(); }
  return <span className="admin-column-resizer" role="separator" aria-orientation="vertical" tabIndex={0}
    aria-label={label + "列宽"} title="拖动或按左右方向键调整列宽，双击恢复默认"
    aria-valuemin={minWidth} aria-valuemax={maxWidth} aria-valuenow={clamp(width)}
    onClick={event => event.stopPropagation()}
    onDoubleClick={event => { event.stopPropagation(); commit(); }}
    onKeyDown={event => {
      if (!["ArrowLeft", "ArrowRight", "Home"].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      if (event.key === "Home") { commit(); return; }
      const direction = getComputedStyle(event.currentTarget).direction === "rtl" ? -1 : 1;
      const step = event.shiftKey ? 32 : 8;
      const actual = event.currentTarget.parentElement!.getBoundingClientRect().width;
      commit(clamp(actual + (event.key === "ArrowRight" ? step : -step) * direction));
    }}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return;
      event.preventDefault(); event.stopPropagation();
      event.currentTarget.focus();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { pointer: event.pointerId, x: event.clientX, width: event.currentTarget.parentElement!.getBoundingClientRect().width };
    }}
    onPointerMove={event => { if (drag.current?.pointer === event.pointerId) preview(nextWidth(event)); }}
    onPointerUp={event => {
      if (drag.current?.pointer !== event.pointerId) return;
      if (event.clientX !== drag.current.x) commit(nextWidth(event));
      cancel();
      event.currentTarget.releasePointerCapture(event.pointerId);
    }}
    onPointerCancel={event => { if (drag.current?.pointer === event.pointerId) cancel(); }}
    onLostPointerCapture={event => { if (drag.current?.pointer === event.pointerId) cancel(); }} />;
}
