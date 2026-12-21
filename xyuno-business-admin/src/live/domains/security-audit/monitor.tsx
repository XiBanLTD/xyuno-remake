import { useState, type ReactNode } from "react";
import { FilterField, SelectControl } from "@xinyuzhou/admin-ui";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAdmin } from "../../auth/session";
import { apiPath, object, rows, str, type Row } from "../../infra/api";
import { useQuery } from "../../infra/query";
import { useResourceRead } from "../../infra/resource";
import { RequestNotification } from "../../shared/lists/request-notification";
import { SectionCard } from "../../shared/section-card";
import { auditNumber, auditTime } from "./metrics";

const format = (value: unknown, unit: string) => value == null ? "—" : `${auditNumber(value)} ${unit}`;
const elapsed = (value: unknown) => format(value,"毫秒");
const requestPercentile = (value: unknown) => value===60001 ? "超过 60 秒" : elapsed(value);
const money = (value: unknown, currency: unknown) => value == null ? "—" : `${str(value)} ${str(currency)}`;
const identity = (row: Row) => [row.account_id,row.region,row.service_code].map(str);
const groupKey = (row: Row) => JSON.stringify(identity(row));

function MonitorTable({name,headers,items,rowKey,cells,empty}:{
  name:string; headers:string[]; items:Row[]; rowKey:(row:Row)=>string; cells:(row:Row)=>ReactNode[]; empty:string;
}) {
  return items.length ? <Table aria-label={name}><TableHeader><TableRow>
    {headers.map(label=><TableHead key={label}>{label}</TableHead>)}
  </TableRow></TableHeader><TableBody>{items.map(row=><TableRow key={rowKey(row)}>
    {cells(row).map((cell,index)=><TableCell key={headers[index]}>{cell}</TableCell>)}
  </TableRow>)}</TableBody></Table> : <p className="text-sm text-muted-foreground">{empty}</p>;
}

function ChargeLines({value}: {value:unknown}) {
  return <ul className="space-y-1">{rows(value).map(row=><li className="break-all whitespace-normal" key={JSON.stringify([row.statement_id,row.line_id])}>
    {[row.request_id,row.statement_id,row.line_id,row.amount].filter(value=>value!=null).map(str).join(" / ")}
  </li>)}</ul>;
}

function MonitorContent({data}:{data:Row}) {
  const queue = object(data.queue);
  const providers = rows(data.providers), billing = rows(data.billing);
  return <>
    <h3 className="font-medium">节点与作品审核队列</h3>
    <p className="text-sm text-muted-foreground">全平台 · 请求与重试按节点最近 15 个自然分钟统计。耗时分位数取区间上界，锁等待为查询时的快照。</p>
    <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
      <span>作品队列深度 {auditNumber(queue.depth)}</span>
      <span>最老任务年龄 {format(queue.oldest_seconds,"秒")}</span>
      <span>队列快照 {auditTime(data.sampled_at)}</span>
    </div>
    <MonitorTable name="节点与作品审核队列" headers={["节点","最近采样","审核请求","HTTP 失败","P95","P99","连接获取 P95","池等待数","锁等待数","最长锁等待","租约重试","Worker 失败","丢弃调用记录"]}
      items={rows(data.nodes)} rowKey={row=>str(row.node_id)} empty="等待节点首次上报。"
      cells={row=>{
        const m=object(row.metrics);
        return [str(row.node_id),`${auditTime(row.sampled_at)}${row.stale ? " · 上报已延迟" : ""}`,
          auditNumber(m.requests),auditNumber(m.request_failures),requestPercentile(m.request_p95_ms),requestPercentile(m.request_p99_ms),
          elapsed(m.pool_wait_p95_ms),auditNumber(m.pool_waiting),auditNumber(row.lock_waiting),elapsed(row.lock_wait_max_ms),
          auditNumber(m.retries),auditNumber(m.worker_failures),auditNumber(m.dropped_provider_events)];
      }} />
    <h3 className="font-medium">供应商调用与账单</h3>
    <p className="text-sm text-muted-foreground">{auditTime(data.provider_from)} 至 {auditTime(data.sampled_at)}。检测数按关联到的检测记录去重，上游请求错误率按出站请求计算，成本按账单币种列示。</p>
    <MonitorTable name="供应商调用" headers={["供应商账号","地域","服务","检测","提交","查询","上游请求错误率","P95"]}
      items={providers} rowKey={groupKey} empty="暂无供应商调用记录。"
      cells={row=>[...identity(row),auditNumber(row.linked_detections),auditNumber(row.submissions),auditNumber(row.polls),
        row.calls ? `${(Number(row.errors)/Number(row.calls)*100).toFixed(1)}%（${str(row.errors)} / ${str(row.calls)}）` : "—",elapsed(row.p95_ms)]} />
    <MonitorTable name="供应商账单" headers={["供应商账号","地域","服务","已对账计费调用","关联出站调用","账单行","总成本","每次计费调用成本"]}
      items={billing} rowKey={row=>JSON.stringify([...identity(row),row.currency])} empty="该时段账单待导入，计费和成本未知。"
      cells={row=>[...identity(row),auditNumber(row.billed_calls),auditNumber(row.linked_calls),auditNumber(row.charge_lines),
        money(row.total_cost,row.currency),money(row.unit_cost,row.currency)]} />
    <details className="grid gap-2 border-t pt-3">
      <summary className="cursor-pointer text-sm font-medium">查看重复调用和计费疑点</summary>
      <div className="mt-3 grid gap-3">
        <p className="text-sm text-muted-foreground">按检测标识、供应商请求号和账单行核查。各类显示至多 50 组，每组最多 20 个关联标识。</p>
        <MonitorTable name="重复提交" headers={["供应商账号","地域","服务","检测标识","提交次数","供应商请求号"]}
          items={rows(data.duplicates)} rowKey={row=>JSON.stringify([...identity(row),row.action,row.data_id])} empty="当前时段暂无重复提交记录。"
          cells={row=>[...identity(row),str(row.data_id),auditNumber(row.calls),Array.isArray(row.provider_request_ids) ? row.provider_request_ids.map(str).join("、") : "—"]} />
        <MonitorTable name="同一请求多笔账单" headers={["供应商账号","地域","服务","供应商请求号","累计金额","账单 / 行 / 金额"]}
          items={rows(data.charge_anomalies)} rowKey={row=>JSON.stringify([...identity(row),row.request_id,row.currency])} empty="当前账单未发现同一请求多笔费用。"
          cells={row=>[...identity(row),str(row.request_id),money(row.total_cost,row.currency),<ChargeLines value={row.lines} />]} />
        <MonitorTable name="重复提交均有计费" headers={["供应商账号","地域","服务","检测标识","累计金额","供应商请求号 / 账单 / 行 / 金额"]}
          items={rows(data.repeat_charges)} rowKey={row=>JSON.stringify([...identity(row),row.data_id,row.currency])} empty="当前账单未发现重复提交均有计费。"
          cells={row=>[...identity(row),str(row.data_id),money(row.total_cost,row.currency),<ChargeLines value={row.lines} />]} />
        {data.more_anomalies===true && <p className="text-sm text-muted-foreground">部分疑点已达到该列表的显示上限。</p>}
      </div>
    </details>
  </>;
}

export function AuditRuntimeMonitor() {
  const {profile} = useAdmin();
  return profile?.role === "superadmin" ? <MonitorPanel /> : null;
}

function MonitorPanel() {
  const [expanded,setExpanded] = useState(false);
  const [route, patchRoute] = useQuery();
  const period = ["7", "30"].includes(route.provider_days) ? route.provider_days : "1";
  const setPeriod = (value: string) => patchRoute({ provider_days: value === "1" ? undefined : value });
  const read = useResourceRead(expanded ? apiPath("product/security-audit/monitor", { provider_days: period === "1" ? undefined : period }) : "",false);
  return <SectionCard title="审核运行监控" actions={<>
    {expanded && <Button size="sm" variant="outline" disabled={read.loading} onClick={read.refresh}>刷新监控</Button>}
    <Button size="sm" variant="outline" aria-expanded={expanded} onClick={()=>setExpanded(value=>!value)}>
      {expanded ? "收起监控" : "展开监控"}
    </Button>
  </>}>
    {expanded && <>
      <FilterField label="供应商统计时段"><SelectControl aria-label="供应商统计时段" value={period} onValueChange={setPeriod}>
        <option value="1">近 24 小时</option><option value="7">近 7 天</option><option value="30">近 30 天</option>
      </SelectControl></FilterField>
      <RequestNotification message={read.error} retained={!!read.data} onRetry={read.refresh} />
      {read.loading && !read.data && <p role="status" className="text-sm text-muted-foreground">正在读取监控…</p>}
      {read.data && <MonitorContent data={read.data} />}
    </>}
  </SectionCard>;
}
