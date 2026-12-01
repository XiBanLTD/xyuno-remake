import type { DataColumn, TableSort } from "@xinyuzhou/admin-ui";
import { MetricHelp } from "../../shared/metrics/metric-help";

export function sortableColumns<T>(columns: DataColumn<T>[], fields: Record<string,string>): DataColumn<T>[] {
  return columns.map(column => {
    if (!fields[column.id] || column.kind === "selection") return column;
    if (typeof column.header === "string") return { ...column, sortable:true };
    const label = column.label!;
    return { ...column, header:label, headerAccessory:<MetricHelp label={label} />, sortable:true };
  });
}

export function apiSort(raw: string | undefined, fields: Record<string,string>): TableSort {
  if (!raw) return null;
  const [field, direction] = raw.split(":");
  const columnId = Object.keys(fields).find(id => fields[id] === field);
  return columnId && (direction === "asc" || direction === "desc") ? { columnId, direction } : null;
}
export function sortParam(sort: TableSort, fields: Record<string,string>) {
  return sort ? fields[sort.columnId] + ":" + sort.direction : undefined;
}
