import { columnDragPreview } from "./column-drag-preview";
import { ColumnFilterButton, type ColumnFilter } from "./column-filter";
import { useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type DragEvent, type Key, type ReactNode } from "react";
import { ChevronUpDown } from "./icons/chevron-up-down";
import { ColumnResizer, type ColumnWidths } from "./column-widths";
import { Table, TableActions, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./table";

export const listTable = "min-w-0 overflow-hidden rounded-lg border-y [&_thead]:bg-muted/65 [&_th]:h-10 [&_th]:text-muted-foreground [&_td]:h-12";

export type TableSort = { columnId: string; direction: "asc" | "desc" } | null;
type TableSorting = { value: TableSort; onChange: (sort: TableSort) => void; scope?: "page" };

export type DataColumn<T> = {
  id: string;
  cell: (row: T, index: number) => ReactNode;
  align?: "start" | "end" | "center";
  defaultWidth?: number;
  widthPreferenceKey?: string;
  headerClassName?: string;
  headerAccessory?: ReactNode;
  filter?: ColumnFilter;
  cellClassName?: string;
} & ({ kind: "selection"; fixed: true; sortable?: never } | { kind?: undefined; fixed?: boolean; sortable?: boolean })
  & ({ header: string; label?: string } | { header: ReactNode; label: string });

const alignClasses = { start: "text-start", end: "text-end tabular-nums", center: "text-center" };

type NaturalLayout = { key: string; widths: number[] };
// Some lists unmount while the sorted page loads. Keep the last layout for each
// table in memory; only user-chosen widths belong in saved preferences.
const naturalLayouts = new Map<string, NaturalLayout>();

// Changing a column's prescribed width starts a new preference for that column only.
function widthKey<T>(column: DataColumn<T>) {
  return column.widthPreferenceKey ?? (column.defaultWidth === undefined ? column.id : column.id + "@" + column.defaultWidth);
}

function columnAlignment<T>(column: DataColumn<T>) {
  return alignClasses[column.align ?? (column.kind === "selection" ? "center" : "start")];
}

export function DataTable<T>({ columns, rows, rowKey, rowOffset, rowProps, className, loading, empty, sizing, sorting, showRowNumber = true, scrollWithinCard, tableLabel, columnEditor }: {
  columnEditor?: ReactNode;
  columns: readonly DataColumn<T>[];
  sizing: ColumnWidths;
  showRowNumber?: boolean;
  scrollWithinCard?: boolean;
  tableLabel?: string;
  sorting?: TableSorting;
  rows: readonly T[];
  rowKey: (row: T, index: number) => Key;
  rowOffset: number | undefined;
  rowProps?: (row: T, index: number) => ComponentPropsWithoutRef<"tr">;
  className?: string;
  loading?: ReactNode;
  empty?: ReactNode;
}) {
  const rowNumber: DataColumn<T> = {
    id: "__row-number",
    header: rowOffset === undefined ? "本页序号" : "序号",
    align: "end",
    headerClassName: "w-14",
    cellClassName: "text-muted-foreground",
    cell: (_, index) => (rowOffset ?? 0) + index + 1,
  };
  // Order is a page-local presentation preference, never saved with column widths.
  const [columnOrder, setColumnOrder] = useState<{ key: string; ids: string[] }>({ key: sizing.key, ids: [] });
  if (columnOrder.key !== sizing.key) setColumnOrder({ key: sizing.key, ids: [] });
  const [movingColumn, setMovingColumn] = useState<string>();
  const [dropColumn, setDropColumn] = useState<string>();
  const dragPreview = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => () => dragPreview.current?.remove(), []);
  const [orderMessage, setOrderMessage] = useState("");
  const ids = columnOrder.key === sizing.key ? columnOrder.ids : [];
  const movable = columns.filter(column => !column.fixed);
  const sorted = [...movable].sort((a, b) => {
    const left = ids.indexOf(a.id), right = ids.indexOf(b.id);
    return (left < 0 ? ids.length + movable.indexOf(a) : left) - (right < 0 ? ids.length + movable.indexOf(b) : right);
  });
  let position = 0;
  const arranged = columns.map(column => column.fixed ? column : sorted[position++]);
  function moveColumn(source: string, target: string) {
    if (source === target) return;
    const next = ids.length ? [...ids] : movable.map(column => column.id);
    // Include columns first seen after an asynchronous schema update.
    for (const column of movable) if (!next.includes(column.id)) next.push(column.id);
    const from = next.indexOf(source), to = next.indexOf(target);
    if (from < 0 || to < 0) return;
    next.splice(from, 1);
    next.splice(to, 0, source);
    setColumnOrder({ key: sizing.key, ids: next });
    const label = columns.find(column => column.id === source)!;
    setOrderMessage(`${label.label ?? label.header}列顺序已调整，仅在当前页面生效。`);
  }
  function finishColumnDrag() {
    dragPreview.current?.remove();
    dragPreview.current = null;
    setMovingColumn(undefined);
    setDropColumn(undefined);
  }
  function dropSide(id: string) {
    if (!movingColumn || movingColumn === id || dropColumn !== id) return undefined;
    return sorted.findIndex(column => column.id === movingColumn) < sorted.findIndex(column => column.id === id) ? "after" : "before";
  }
  function columnDropHandlers(column: DataColumn<T>) {
    return {
      onDragOver(event: DragEvent<HTMLElement>) {
        if (!movingColumn) return;
        if (column.fixed || column === rowNumber) { setDropColumn(undefined); return; }
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDropColumn(column.id);
      },
      onDrop(event: DragEvent<HTMLElement>) {
        if (!movingColumn || column.fixed || column === rowNumber) return;
        event.preventDefault();
        moveColumn(movingColumn, column.id);
        finishColumnDrag();
      },
    };
  }
  const selection = columns.find(column => column.kind === "selection");
  const numberColumn = showRowNumber ? [rowNumber] : [];
  const ordered = selection
    ? [selection, ...numberColumn, ...arranged.filter(column => column !== selection)]
    : [...numberColumn, ...arranged];
  const actionsIndex = ordered.findIndex(column => ["actions", "action", "row-actions"].includes(column.id));
  const editorIndex = actionsIndex < 0 ? ordered.length - 1 : actionsIndex;
  // A trailing row-action column stays in view while wide tables scroll sideways.
  const pinnedIndex = actionsIndex >= 0 && actionsIndex === ordered.length - 1 ? actionsIndex : -1;
  const [overflowing, setOverflowing] = useState(false);
  const table = useRef<HTMLTableElement>(null);
  const hasData = !loading && rows.length > 0;
  const [containerWidth, setContainerWidth] = useState<number>();
  useLayoutEffect(() => {
    const container = table.current!.parentElement!;
    const measure = () => {
      setContainerWidth(container.clientWidth);
      setOverflowing(table.current!.scrollWidth > container.clientWidth + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    observer.observe(table.current!);
    return () => observer.disconnect();
  }, []);
  const layoutKey = JSON.stringify([sizing.key, containerWidth,
    ordered.map(column => column === rowNumber ? null : [column.id, column.defaultWidth])]);
  const [natural, setNatural] = useState<NaturalLayout>();
  const [drag, setDrag] = useState<{ key: string; id: string; width: number }>();
  const dragging = drag?.key === layoutKey ? drag : undefined;
  const overrides = ordered.map(column => {
    if (column === rowNumber || column.kind === "selection") return undefined;
    return dragging?.id === column.id ? dragging.width : sizing.widths.get(widthKey(column));
  });
  const measured = natural?.key === layoutKey ? natural.widths : undefined;
  const widths = measured ? overrides.map((width, i) => width ?? ordered[i].defaultWidth ?? measured[i]) : undefined;

  const initialWidths = ordered.map(column => column.defaultWidth);
  const colWidths = widths ?? (initialWidths.some(width => width !== undefined) ? initialWidths : undefined);
  const tableWidth = widths?.reduce((sum, width) => sum + width, 0);
  const lastPreference = Array.from(sizing.widths.keys()).at(-1);
  const adjusted = dragging?.id ?? ordered.find(column => widthKey(column) === lastPreference)?.id;
  const resizable = ordered.filter(column => column !== rowNumber && column.kind !== "selection").reverse();
  // One real column stays automatic so the browser immediately absorbs leftover viewport space.
  const fillColumn = resizable.find(column => column.id !== adjusted && column.defaultWidth === undefined && !sizing.widths.has(widthKey(column)))
    ?? (initialWidths.every(width => width === undefined) ? resizable.find(column => column.id !== adjusted) : undefined);

  // Use the first populated page's automatic layout for this set of columns and viewport.
  useLayoutEffect(() => {
    const element = table.current!;
    if (measured || containerWidth === undefined) return;

    const previous = naturalLayouts.get(sizing.key);
    if (previous?.key === layoutKey) {
      setNatural(previous);
      return;
    }
    if (!hasData) return;
    function measure() {
      const cells = Array.from(element.tHead!.rows[0].cells, cell => cell.getBoundingClientRect().width);
      if (!cells.some(width => width > 0)) return;
      const layout = { key: layoutKey, widths: cells };
      naturalLayouts.set(sizing.key, layout);
      setNatural(old => old?.key === layoutKey && old.widths.every((width, i) => width === cells[i])
        ? old : layout);
    }
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const cell of Array.from(element.tHead!.rows[0].cells)) observer.observe(cell);
    return () => observer.disconnect();
  }, [layoutKey, measured, containerWidth, sizing.key, hasData]);

  return <div className={listTable}>
    {orderMessage && <span className="sr-only" role="status" aria-live="polite">{orderMessage}</span>}
    <Table ref={table} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropColumn(undefined); }} scrollWithinCard={scrollWithinCard} aria-label={tableLabel} className={className} data-sized={widths ? true : undefined}
      data-density={sizing.density === "compact" ? "compact" : undefined} data-overflowing={overflowing || undefined}
      style={widths ? { tableLayout: "fixed", minWidth: fillColumn ? "100%" : undefined, width: tableWidth } : undefined}>
      {colWidths && <colgroup>{colWidths.map((width, index) =>
        <col key={index} style={{ width: widths && ordered[index] === fillColumn ? undefined : width }} />
      )}</colgroup>}
      <TableHeader>
        <TableRow>{ordered.map((column, i) => {
          const label = typeof column.header === "string" ? column.label ?? column.header : column.label!;
          const sortable = !column.filter && sorting && column.sortable;
          const direction = sortable && sorting.value?.columnId === column.id ? sorting.value.direction : undefined;
          const next = direction === "asc" ? "desc" : direction === "desc" ? null : "asc";
          const action = next === "asc" ? "升序排列" : next === "desc" ? "降序排列" : "恢复默认顺序";
          const sortLabel = (sorting?.scope === "page" ? "本页 · " : "") + label + "：" + action;
          const reorderable = column !== rowNumber && !column.fixed && movable.length > 1;
          return <TableHead
            draggable={reorderable}
            tabIndex={reorderable ? 0 : undefined}
            title={reorderable ? "拖动调整列顺序；也可聚焦表头后按 Alt + 左右方向键。刷新后恢复。" : undefined}
            aria-keyshortcuts={reorderable ? "Alt+ArrowLeft Alt+ArrowRight" : undefined}
            data-column-movable={reorderable || undefined}
            data-column-moving={movingColumn === column.id || undefined}
            data-column-drop={dropSide(column.id)}
            {...columnDropHandlers(column)}
            onDragStart={event => {
              if (!reorderable || (event.target as HTMLElement).closest('[role="separator"], [data-column-editor]')) { event.preventDefault(); return; }
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", column.id);
              dragPreview.current?.remove();
              const preview = columnDragPreview(table.current!, event.currentTarget);
              dragPreview.current = preview;
              const bounds = event.currentTarget.getBoundingClientRect();
              event.dataTransfer.setDragImage(preview, event.clientX - bounds.left, event.clientY - bounds.top);
              setMovingColumn(column.id);
            }}
            onDragEnd={finishColumnDrag}
            onKeyDown={event => {
              if (!reorderable || event.target !== event.currentTarget || !event.altKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
              event.preventDefault();
              const at = sorted.findIndex(item => item.id === column.id);
              const target = sorted[at + (event.key === "ArrowLeft" ? -1 : 1)];
              if (target) moveColumn(column.id, target.id);
            }}
            scope="col" key={column === rowNumber ? "row-number" : "column:" + column.id} className={["relative", column.headerClassName, columnAlignment(column), i === pinnedIndex ? "admin-pinned-end" : ""].join(" ")}
            aria-sort={direction === "asc" ? "ascending" : direction === "desc" ? "descending" : undefined}
            style={widths && column === fillColumn ? { width: "auto" } : undefined}>
            <div className={i === editorIndex && columnEditor ? "flex min-w-0 items-center justify-between gap-2" : undefined}>
            <div className="min-w-0">{column.filter ? <ColumnFilterButton label={label} filter={column.filter}>{column.header}</ColumnFilterButton> : sortable ? <button type="button" className="admin-table-sort" title={sortLabel} aria-label={sortLabel}
              onClick={() => sorting.onChange(next ? { columnId: column.id, direction: next } : null)}>
              {column.header}<ChevronUpDown aria-hidden="true" />
            </button> : column.header}{column.headerAccessory}</div>
            {i === editorIndex && columnEditor && <div data-column-editor draggable={false} onDragStart={event => { event.preventDefault(); event.stopPropagation(); }}>{columnEditor}</div>}
            </div>
            {column !== rowNumber && column.kind !== "selection" &&
              <ColumnResizer key={layoutKey} label={label}
                width={colWidths?.[i] ?? 48}
                preview={width => setDrag(width === undefined ? undefined : { key: layoutKey, id: column.id, width })}
                commit={width => sizing.change(widthKey(column), width)} />}
          </TableHead>;
        })}</TableRow>
      </TableHeader>
      <TableBody>
        {!loading && rows.map((row, index) =>
          <TableRow key={rowKey(row, index)} {...rowProps?.(row, index)}>
            {ordered.map((column, columnIndex) =>
              <TableCell data-column-moving={movingColumn === column.id || undefined} data-column-drop={dropSide(column.id)} {...columnDropHandlers(column)} key={column === rowNumber ? "row-number" : "column:" + column.id} className={[column.cellClassName, columnAlignment(column), columnIndex === pinnedIndex ? "admin-pinned-end" : ""].join(" ")}>{column.fixed && ["actions", "action", "row-actions"].includes(column.id)
                ? <TableActions>{column.cell(row, index)}</TableActions> : column.cell(row, index)}</TableCell>
            )}
          </TableRow>
        )}
      </TableBody>
    </Table>
    {loading || (rows.length === 0 && empty)}
  </div>;
}
