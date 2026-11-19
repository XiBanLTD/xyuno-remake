import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ListToolbar, filterFields } from "./list-toolbar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { adminRequest, decimal, object, rows, str, type Row } from "./api";
import { DataView, Panel, display } from "./components";
import { useQuery } from "./pages";
import { useAdmin } from "./session";

const filters = { tenant_id: "租户 ID", user_id: "用户 UID", model: "模型 ID" };
const states: Record<string, string> = {
  reserved: "已预留", settled: "已结算", released: "已释放",
  pending_usage: "待补用量", pending_reconcile: "结果待核对",
};
function tokens(row: Row, key: string) {
  return str(object(row.usage)[key] ?? "—");
}
export function ModelUsagePage({ detail }: { detail: boolean }) {
  const { token } = useAdmin();
  const [query, setQuery] = useQuery();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{ data?: Row; error?: string; path: string; token: string }>();
  const params = new URLSearchParams();
  for (const key of Object.keys(filters)) if (query[key]) params.set(key, query[key]);
  if (detail) params.set("usage_id", query.usage_id);
  else if (query.cursor) params.set("cursor", query.cursor);
  const path = "product/" + (detail ? "billing/request" : "model-usage") + "?" + params;
  useEffect(() => {
    setDraft({ tenant_id: query.tenant_id || "", user_id: query.user_id || "", model: query.model || "" });
  }, [query.tenant_id, query.user_id, query.model]);
  useEffect(() => {
    let active = true;
    setResult(undefined);
    adminRequest(token, path).then(data => {
      if (active) setResult({ path, token, data });
    }).catch(error => {
      if (active) setResult({ path, token, error: error.message });
    });
    return () => { active = false; };
  }, [token, path, refresh]);
  const current = result?.path === path && result.token === token ? result : undefined;
  const data = current?.data;
  return <>
    <h1 className="text-2xl font-bold">{detail ? "单次调用账单" : "模型用量"}</h1>
    <ListToolbar refresh={() => setRefresh(n => n + 1)} loading={!current}>
    {detail ? <Link to="/$module" params={{ module: "model-usage" }} search={{ ...query, usage_id: undefined }}>返回模型用量</Link>
      : <form className={filterFields} onSubmit={e => {
        e.preventDefault();
        setQuery({ ...draft, cursor: undefined });
      }}>
        {Object.entries(filters).map(([key, label]) => <label key={key} className="grid gap-2 text-sm">{label}
          <Input value={draft[key] || ""} onChange={e => setDraft({ ...draft, [key]: e.target.value.trim() })} />
        </label>)}
        <Button>查询</Button>
      </form>}
    </ListToolbar>
    {!current && <p role="status">正在读取…</p>}
    {current?.error && <p role="alert">{current.error}</p>}
    {data && (detail ? <>
      <Panel title={str(data.request_id)}>
        <DataView data={{ tenant_id: data.tenant_id, user_id: data.user_id, model: data.model,
          status: states[str(data.status)], purpose: data.purpose, created_at: data.created_at,
          usage: data.usage, input_characters: data.input_characters, output_characters: data.output_characters,
          reason: data.reason || data.error_code, price: data.price }} />
      </Panel>
      <Panel title="积分流水">
        <p>预留 {decimal(data.reserved)} · 实扣 {decimal(data.charged)} · 已退回可用积分 {decimal(data.released)}</p>
        <Table><TableHeader><TableRow>{["时间", "操作", "余额变动（积分）", "预留变动（积分）"].map(h => <TableHead key={h}>{h}</TableHead>)}</TableRow></TableHeader>
          <TableBody>{rows(data.ledger).map(row => <TableRow key={str(row.kind)}>
            <TableCell>{display(row.created_at, "created_at")}</TableCell>
            <TableCell>{{ reserve: "预留", settle: "结算", release: "释放" }[str(row.kind)]}</TableCell>
            <TableCell>{decimal(row.amount)}</TableCell><TableCell>{decimal(row.held_change)}</TableCell>
          </TableRow>)}</TableBody></Table>
      </Panel>
    </> : <>
      <Table><TableHeader><TableRow>{["请求编号", "时间", "租户", "用户 UID", "模型", "输入 Token", "输出 Token", "状态", "实扣（积分）"].map(h => <TableHead key={h}>{h}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{rows(data.items).map(row => <TableRow key={str(row.id)}>
          <TableCell><Link className="underline" to="/$module" params={{ module: "billing" }} search={{ ...query, usage_id: str(row.id) }}>{str(row.request_id)}</Link></TableCell>
          <TableCell>{display(row.created_at, "created_at")}</TableCell><TableCell>{str(row.tenant_id)}</TableCell>
          <TableCell>{str(row.user_id)}</TableCell><TableCell>{str(row.model)}</TableCell>
          <TableCell>{tokens(row, "prompt_tokens")}</TableCell><TableCell>{tokens(row, "completion_tokens")}</TableCell>
          <TableCell>{states[str(row.status)]}</TableCell><TableCell>{decimal(row.charged)}</TableCell>
        </TableRow>)}</TableBody></Table>
      {!rows(data.items).length && <p>暂无记录</p>}
      <div className="flex gap-2">
        {query.cursor && <Button variant="outline" onClick={() => setQuery({ cursor: undefined })}>返回首页</Button>}
        {data.next_cursor && <Button variant="outline" onClick={() => setQuery({ cursor: str(data.next_cursor) })}>下一页</Button>}
      </div>
    </>)}
  </>;
}
