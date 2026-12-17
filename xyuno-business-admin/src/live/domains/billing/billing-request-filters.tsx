import { getActiveTarget } from "../../infra/target";
import { DateRangePicker } from "@xinyuzhou/admin-ui/date-picker";
import { useState, type ReactNode } from "react";
import { FilterFields, type FilterItem } from "../../shared/lists/filter-fields";
import { FilterField } from "@xinyuzhou/admin-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { channels, states } from "./billing-display";

const fields = {
  request_id: "请求编号", user_name: "用户显示名", user_id: "用户 UID", tenant_id: "租户 ID", model: "公开模型",
  date_from: "开始日期", date_to: "结束日期", channel: "接入渠道", status: "结算状态",
  pricing_ref: "价格引用", price_revision: "价格版本",
} as const;

type Query = Record<string, string>;
type Field = keyof typeof fields;
type Apply = (patch: Record<string, string | undefined>) => void;
const editableFields = ["request_id", "user_name", "user_id", "tenant_id", "model", "date_from", "date_to"] as const;

export function BillingRequestFilters({ query, apply }: { query: Query; apply: Apply }) {
  const v1 = getActiveTarget().version === "v1";
  const editable = editableFields.filter(key => v1 || !["user_id", "tenant_id"].includes(key));
  const [changes, setChanges] = useState<Query>({});
  const value = (key: Field) => changes[key] ?? query[key] ?? "";
  const change = (key: Field, text: string) => setChanges(old => ({ ...old, [key]: text }));
  const active = (Object.keys(fields) as Field[]).filter(key => query[key]);

  // Removing a condition drops the draft and, when applied, the query value as well.
  function clear(keys: Field[]) {
    setChanges(old => { const next = { ...old }; for (const key of keys) delete next[key]; return next; });
    if (keys.some(key => query[key])) apply({ ...Object.fromEntries(keys.map(key => [key, undefined])), cursor: undefined });
  }
  const condition = (key: Field, node: ReactNode): FilterItem => ({ id: key, label: fields[key], node, active: !!value(key), onClear: () => clear([key]) });

  function field(key: "user_name" | "user_id" | "tenant_id" | "model") {
    return <FilterField label={fields[key]}>
      <Input value={value(key)} onChange={e => change(key, e.target.value)}
        className="text-foreground" />
    </FilterField>;
  }

  return <form className="min-w-0 flex-[1_1_30rem]" aria-label="账单搜索和筛选" onSubmit={event => {
    event.preventDefault();
    apply({ ...Object.fromEntries(editable.map(key => [key, value(key).trim() || undefined])), cursor: undefined });
    setChanges({});
  }}>
    <div className="flex flex-wrap items-center gap-2">
      <Input type="search" aria-label="请求编号" placeholder="输入完整请求编号"
        className="h-8 w-64 min-w-0 max-w-full" value={value("request_id")} onChange={e => change("request_id", e.target.value)} />
      <FilterFields pinnedCount={0} items={[
        ...(["user_name", ...(v1 ? ["user_id", "tenant_id"] as const : []), "model"] as const).map(key => condition(key, field(key))),
        { id: "dates", label: "请求日期", active: !!(value("date_from") || value("date_to")), onClear: () => clear(["date_from", "date_to"]),
          node: <DateRangePicker label="请求日期（北京时间）" fromLabel={fields.date_from} toLabel={fields.date_to} note="北京时间"
            value={{ from: value("date_from"), to: value("date_to") }}
            onChange={range => setChanges(old => ({ ...old, date_from: range.from, date_to: range.to }))} /> },
      ]} />
      <Button type="submit" size="sm">查询</Button>
      {(active.length > 0 || Object.keys(changes).length > 0) && <Button type="button" size="sm" variant="ghost" onClick={() => {
        setChanges({});
        apply({ ...Object.fromEntries(Object.keys(fields).map(key => [key, undefined])), cursor: undefined });
      }}>重置</Button>}
    </div>
    {active.length > 0 && <ul aria-label="已应用的筛选" className="mt-2 flex flex-wrap gap-1.5">
      {active.map(key => {
        const options = key === "channel" ? channels : key === "status" ? states : undefined;
        const label = fields[key] + " · " + (options ? query[key].split(",").map(v => options[v] || v).join("、") : query[key]);
        return <li key={key} className="min-w-0 max-w-full"><button type="button" aria-label={"移除" + label}
          className="max-w-full truncate rounded-md bg-muted px-2 py-1 text-xs hover:bg-accent" title={label}
          onClick={() => {
            setChanges(old => { const next = { ...old }; delete next[key]; return next; });
            apply({ [key]: undefined, cursor: undefined });
          }}>{label} ×</button></li>;
      })}
    </ul>}
  </form>;
}
