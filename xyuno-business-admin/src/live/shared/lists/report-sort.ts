import type { TableSort } from "@xinyuzhou/admin-ui";
import { useState } from "react";
import type { Row } from "../../infra/api";

const textOrder = new Intl.Collator("zh-CN", { numeric:true });
function compare(a: string, b:string, numeric:boolean) {
  if (!numeric) return textOrder.compare(a,b);
  if (/^-?\d+$/.test(a) && /^-?\d+$/.test(b)) {
    const x = BigInt(a), y = BigInt(b);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return Number(a) - Number(b);
}
export function sortReport<T extends Row>(items:T[], sort:TableSort, numericFields:readonly string[]):T[] {
  if (!sort) return items;
  const {columnId,direction} = sort;
  return [...items].sort((a,b) => {
    const x = a[columnId], y = b[columnId];
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    return compare(String(x),String(y),numericFields.includes(columnId)) * (direction === "asc" ? 1 : -1);
  });
}
export function useReportSort() {
  const [value,onSort] = useState<TableSort>(null);
  return {value,onSort};
}
