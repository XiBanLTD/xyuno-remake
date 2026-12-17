import { getActiveTarget } from "../../infra/target";
import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";
import { useState } from "react";
import { FilterField } from "@xinyuzhou/admin-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { channels, states } from "./billing-display";
import { dateRange } from "../analytics/statistics-summary";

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
  const [expanded, setExpanded] = useState(false);
  const [changes, setChanges] = useState<Query>({});
  const value = (key: Field) => changes[key] ?? query[key] ?? "";
  const change = (key: Field, text: string) => setChanges(old => ({ ...old, [key]: text }));
  const active = (Object.keys(fields) as Field[]).filter(key => query[key]);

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
      <Button type="submit" size="sm">查询</Button>
      <Button type="button" size="sm" variant="outline" aria-expanded={expanded} aria-controls="billing-request-conditions"
        onClick={event => { if (event.currentTarget.form?.reportValidity()) setExpanded(!expanded); }}>{expanded ? "收起筛选" : "更多筛选"}</Button>
      {(active.length > 0 || Object.keys(changes).length > 0) && <Button type="button" size="sm" variant="ghost" onClick={() => {
        setChanges({});
        apply({ ...Object.fromEntries(Object.keys(fields).map(key => [key, undefined])), cursor: undefined });
      }}>重置</Button>}
    </div>
    <div id="billing-request-conditions" hidden={!expanded} className="mt-2 border-t pt-2">
      <div className="flex flex-wrap items-center gap-2">
        {field("user_name")}{v1 && <>{field("user_id")}{field("tenant_id")}</>}{field("model")}
        <div role="group" aria-label="请求日期（北京时间）" className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          <DatePicker label={fields.date_from} value={value("date_from")} max={value("date_to")} onChange={v => change("date_from", v)} />
          <DatePicker label={fields.date_to} value={value("date_to")} min={value("date_from")} onChange={v => change("date_to", v)} />
          <span className="text-xs text-muted-foreground">北京时间</span>
          <div className="flex max-w-full flex-wrap gap-1">
            {[1, 7, 30].map(days => {
              const range = dateRange(days);
              return <Button key={days} type="button" size="sm" variant="outline"
                aria-pressed={value("date_from") === range.date_from && value("date_to") === range.date_to}
                onClick={() => setChanges(old => ({ ...old, ...range }))}>{days === 1 ? "今天" : "近 " + days + " 天"}</Button>;
            })}
          </div>
        </div>
      </div>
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
