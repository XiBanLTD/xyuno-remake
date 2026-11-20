import { useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type Key, type ReactNode } from "react";
import { ColumnResizer, type ColumnWidths } from "./column-widths";
import { Table, TableActions, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./table";

export const listTable = "min-w-0 overflow-hidden rounded-lg border-y [&_thead]:bg-muted/65 [&_th]:h-10 [&_th]:text-muted-foreground [&_td]:h-12";

export type DataColumn<T> = {
  id: string;
  cell: (row: T, index: number) => ReactNode;
  headerClassName?: string;
  cellClassName?: string;
} & ({ kind: "selection"; fixed: true } | { kind?: undefined; fixed?: boolean })
  & ({ header: string; label?: string } | { header: ReactNode; label: string });

export function DataTable<T>({ columns, rows, rowKey, rowOffset, rowProps, className, loading, empty, sizing }: {
  columns: readonly DataColumn<T>[];
  sizing: ColumnWidths;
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
    headerClassName: "w-14 text-end",
    cellClassName: "text-end tabular-nums text-muted-foreground",
    cell: (_, index) => (rowOffset ?? 0) + index + 1,
  };
  const selection = columns.find(column => column.kind === "selection");
  const ordered = selection
    ? [selection, rowNumber, ...columns.filter(column => column !== selection)]
    : [rowNumber, ...columns];
  const table = useRef<HTMLTableElement>(null);
  const layoutKey = JSON.stringify([sizing.key, rows.length > 0, ordered.map(column => column === rowNumber ? null : column.id)]);
  const [natural, setNatural] = useState<{ key: string; widths: number[] }>();
  const [drag, setDrag] = useState<{ key: string; id: string; width: number }>();
  const dragging = drag?.key === layoutKey ? drag : undefined;
  const overrides = ordered.map(column => {
    if (column === rowNumber || column.kind === "selection") return undefined;
    return dragging?.id === column.id ? dragging.width : sizing.widths.get(column.id);
  });
  const manual = overrides.some(width => width !== undefined);
  const measured = natural?.key === layoutKey ? natural.widths : undefined;
  const widths = manual && measured ? overrides.map((width, i) => width ?? measured[i]) : undefined;

  const tableWidth = widths?.reduce((sum, width) => sum + width, 0);
  const adjusted = dragging?.id ?? Array.from(sizing.widths.keys()).at(-1);
  const resizable = ordered.filter(column => column !== rowNumber && column.kind !== "selection").reverse();
  // One real column stays automatic so the browser immediately absorbs leftover viewport space.
  const fillColumn = resizable.find(column => column.id !== adjusted && !sizing.widths.has(column.id))
    ?? resizable.find(column => column.id !== adjusted) ?? resizable[0];

  // Measure the browser's automatic layout before freezing sibling widths during a resize.
  useLayoutEffect(() => {
    const element = table.current!;
    if (manual && measured) return;
    function measure() {
      const cells = Array.from(element.tHead!.rows[0].cells, cell => cell.getBoundingClientRect().width);
      if (!cells.some(width => width > 0)) return;
      setNatural(old => old?.key === layoutKey && old.widths.every((width, i) => width === cells[i])
        ? old : { key: layoutKey, widths: cells });
    }
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const cell of Array.from(element.tHead!.rows[0].cells)) observer.observe(cell);
    return () => observer.disconnect();
  }, [layoutKey, manual, measured]);

  return <div className={listTable}>
    <Table ref={table} className={className} data-sized={widths ? true : undefined}
      style={widths ? { tableLayout: "fixed", minWidth: "100%", width: tableWidth } : undefined}>
      {widths && <colgroup>{widths.map((width, index) =>
        <col key={index} style={{ width: ordered[index] === fillColumn ? undefined : width }} />
      )}</colgroup>}
      <TableHeader>
        <TableRow>{ordered.map((column, i) =>
          <TableHead scope="col" key={column === rowNumber ? "row-number" : "column:" + column.id} className={"relative " + (column.headerClassName ?? "")}
            style={widths && column === fillColumn ? { width: "auto" } : undefined}>
            {column.header}
            {column !== rowNumber && column.kind !== "selection" &&
              <ColumnResizer key={layoutKey} label={typeof column.header === "string" ? column.label ?? column.header : column.label!}
                width={widths?.[i] ?? measured?.[i] ?? 48}
                preview={width => setDrag(width === undefined ? undefined : { key: layoutKey, id: column.id, width })}
                commit={width => sizing.change(column.id, width)} />}
          </TableHead>
        )}</TableRow>
      </TableHeader>
      <TableBody>
        {!loading && rows.map((row, index) =>
          <TableRow key={rowKey(row, index)} {...rowProps?.(row, index)}>
            {ordered.map(column =>
              <TableCell key={column === rowNumber ? "row-number" : "column:" + column.id} className={column.cellClassName}>{column.fixed && ["actions", "action", "row-actions"].includes(column.id)
                ? <TableActions>{column.cell(row, index)}</TableActions> : column.cell(row, index)}</TableCell>
            )}
          </TableRow>
        )}
      </TableBody>
    </Table>
    {loading || (rows.length === 0 && empty)}
  </div>;
}
