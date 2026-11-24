import type { ComponentProps } from "react";
import { TableHead } from "./table";
import { ChevronUpDown } from "./icons/chevron-up-down";
import type { TableSort } from "./data-table";

export function SortHead({field, label, value, onSort, children, ...props}: ComponentProps<"th"> & {
  field: string; label: string; value: TableSort; onSort: (sort: TableSort) => void;
}) {
  const direction = value?.columnId === field ? value.direction : undefined;
  const next = direction === "asc" ? "desc" : direction === "desc" ? null : "asc";
  const action = next === "asc" ? "升序排列" : next === "desc" ? "降序排列" : "恢复默认顺序";
  return <TableHead {...props} scope="col" aria-sort={direction === "asc" ? "ascending" : direction === "desc" ? "descending" : undefined}>
    <button type="button" className="admin-table-sort" aria-label={label + "：" + action} title={label + "：" + action}
      onClick={() => onSort(next ? {columnId:field,direction:next} : null)}>{label}<ChevronUpDown aria-hidden="true" /></button>
    {children}
  </TableHead>;
}
