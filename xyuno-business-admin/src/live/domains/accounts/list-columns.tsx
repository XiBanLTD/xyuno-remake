import { Checkbox } from '@/components/ui/checkbox';
import { TableText } from "@/components/ui/table";
import { type DataColumn } from "@xinyuzhou/admin-ui";
import { str,type Row } from "../../infra/api";
import { display,title } from "../../shared/display";
import { PageSelectionCheckbox } from "../../shared/lists/page-selection-checkbox";
import type { Dispatch, SetStateAction } from "react";
import { SuspensionSwitch,formatOnlineDuration } from "./customer-account";

export function customerSelectionColumn({ items, selected, setSelected, busy, legacy = false }: {
  items: Row[]; selected: string[]; setSelected: Dispatch<SetStateAction<string[]>>; busy: boolean; legacy?: boolean;
}): DataColumn<Row> {
  return {
    id: "select", kind: "selection", fixed: true, label: "选择", headerClassName: "w-12",
    header: <PageSelectionCheckbox label="选择本页可停用账号" selected={selected} onChange={ids => setSelected(previous => legacy
        ? ids.length ? [...new Set([...previous, ...ids])].slice(0, 200)
          : previous.filter(id => !items.some(row => str(row.id) === id))
        : ids)}
      ids={items.filter(row => row.product_status === "active").map(row => str(row.id))} disabled={busy} />,
    cell: row => <Checkbox  aria-label={"选择 " + title(row)}
      checked={selected.includes(str(row.id))}
      disabled={busy || row.product_status !== "active" || (!selected.includes(str(row.id)) && selected.length >= 200)}
      onCheckedChange={event => setSelected(ids => (event === true) ? [...ids, str(row.id)] : ids.filter(id => id !== row.id))} />,
  };
}
export function customerFieldCell(field: string, row: Row, act: (action: string, row?: Row) => void) {
  if (field === "product_status") return <SuspensionSwitch row={row}
    onChange={() => act(row.product_status === "active" ? "停用账号" : "启用账号", row)} />;
  if (field === "xiaohongshu_id" || field === "registration_source") {
    return <TableText className={field === "xiaohongshu_id" ? "max-w-28" : "max-w-20"}>{display(row[field], field)}</TableText>;
  }
  if (field === "online_ms" && typeof row[field] === "number") return formatOnlineDuration(row[field]);
  return undefined;
}
