import { DataTable, useColumnWidths, type DataColumn, type TableSort } from "@xinyuzhou/admin-ui";
import type { Key, ReactNode } from "react";

type Props<T> = {
  id: string;
  label: string;
  columns: DataColumn<T>[];
  rows: T[];
  rowKey: (row: T, index: number) => Key;
  sort?: { value: TableSort; onSort: (value: TableSort) => void };
  numbered?: boolean;
  offset?: number;
  empty?: ReactNode;
};

export function ReportTable<T>({ id, label, columns, rows, rowKey, sort, numbered, offset, empty }: Props<T>) {
  const sizing = useColumnWidths("xyuno:business:table-widths:v1:" + id);
  return <DataTable tableLabel={label} scrollWithinCard showRowNumber={!!numbered} sizing={sizing}
    sorting={sort && { value: sort.value, onChange: sort.onSort }}
    columns={columns} rows={rows} rowKey={rowKey} rowOffset={offset} empty={empty} />;
}
