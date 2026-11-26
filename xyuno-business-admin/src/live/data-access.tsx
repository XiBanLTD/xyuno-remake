import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { adminRequest, ApiError, rows, str, type Row } from "./api";
import { useBillingRead } from "./billing-display";
import { Panel } from "./components";
import { useAdmin } from "./session";
const path = "product/data-access/settings";
const stamp = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
});
/** 系统配置 → 数据接入：Client worker 按这里的间隔同步账号统计，约 60 秒内读到新值。 */
export function DataAccessPage() {
  const { token, profile } = useAdmin();
  const allowed = profile.role === "superadmin";
  const [settings, setSettings] = useState<Row>();
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  // A save whose result is unknown is retried with the same body, never silently replaced.
  const [attempt, setAttempt] = useState<{ stats_interval_minutes: number; revision: number }>();
  // Each reload may carry the message to show once the latest settings arrive (e.g. after a conflict).
  const [reload, setReload] = useState<{ n: number; message: string }>({ n: 0, message: "" });
  useEffect(() => {
    if (!allowed) return;
    let active = true;
    adminRequest(token, path).then(
      next => { if (active) { setSettings(next); setValue(str(next.stats_interval_minutes)); setError(reload.message); } },
      (e: Error) => { if (active) setError(e.message); },
    );
    return () => { active = false; };
  }, [token, reload, allowed]);
  if (!allowed) return <>
    <h1 className="text-2xl font-bold">数据接入</h1>
    <p role="alert" className="text-sm text-muted-foreground">只有超级管理员可以查看和修改数据接入设置。</p>
  </>;
  const current = Number(settings?.stats_interval_minutes);
  const minutes = Number(value);
  const valid = /^\d+$/.test(value) && minutes >= 1 && minutes <= 1440;
  const changed = !!settings && valid && minutes !== current;
  async function save(body: { stats_interval_minutes: number; revision: number }) {
    setPending(true); setError(""); setNotice("");
    try {
      const result = await adminRequest(token, path, "PATCH", body);
      setSettings(result); setValue(str(result.stats_interval_minutes)); setAttempt(undefined);
      setNotice("已保存，Client 约 60 秒内按新间隔同步。");
    } catch (e) {
      const failure = e as ApiError;
      if (failure instanceof ApiError && failure.code === "revision_conflict") {
        setAttempt(undefined);
        setReload(r => ({ n: r.n + 1, message: "设置已被其他管理员修改，已重新读取最新值，请确认后再保存。" }));
        return;
      }
      setAttempt(failure instanceof ApiError && failure.uncertain ? body : undefined);
      setError(failure.message);
    } finally { setPending(false); }
  }
  const updatedAt = settings?.updated_at ? stamp.format(new Date(str(settings.updated_at))) : "";
  return <>
    <h1 className="text-2xl font-bold">数据接入</h1>
    <p className="text-sm text-muted-foreground">Client 服务按这里的设置向 Admin 同步数据。Client 服务本身在「服务间通信」中接入和启用。</p>
    {!settings ? error ? <div className="space-y-2">
        <p role="alert" className="text-sm text-destructive">{error}</p>
        <Button variant="outline" size="sm" onClick={() => setReload(r => ({ n: r.n + 1, message: "" }))}>重新读取</Button>
      </div> : <DeferredLoading><p role="status" className="text-sm text-muted-foreground">正在读取数据接入设置…</p></DeferredLoading>
    : <Panel title="账号统计同步">
      <form className="grid max-w-2xl gap-4" onSubmit={event => {
        event.preventDefault();
        if (changed && !attempt) void save({ stats_interval_minutes: minutes, revision: Number(settings.revision) });
      }}>
        <label className="admin-form-field">
          <span className="grid gap-1"><span className="font-medium">同步间隔</span>
            <span className="text-xs text-muted-foreground">在线时长、最近活跃和已用数据量的同步周期，1 至 1440 分钟。</span></span>
          <span className="admin-form-control grid gap-1.5">
            <span className="flex items-center gap-2">
              <Input className="w-32" inputMode="numeric" aria-label="同步间隔（分钟）" value={value} disabled={pending || !!attempt}
                aria-invalid={!valid} onChange={e => { setValue(e.target.value.trim()); setNotice(""); }} />
              <span className="text-sm text-muted-foreground">分钟</span>
            </span>
            {!valid && <span className="text-xs text-destructive">请输入 1 至 1440 之间的整数。</span>}
          </span>
        </label>
        <div className="admin-form-field">
          <span className="font-medium text-muted-foreground">最近修改</span>
          <span className="admin-form-control text-sm">{settings.updated_by ? str(settings.updated_by) + " · " + updatedAt : "默认值，尚未修改"}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {attempt ? <Button type="button" disabled={pending} onClick={() => void save(attempt)}>确认上次保存结果</Button>
            : <Button type="submit" disabled={pending || !changed}>{pending ? "正在保存…" : "保存"}</Button>}
          <Button type="button" variant="outline" disabled={pending || !!attempt || !changed}
            onClick={() => { setValue(str(current)); setError(""); }}>撤销修改</Button>
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
      </form>
    </Panel>}
    <SyncStatus />
  </>;
}
const stateNames: Record<string, [string, string]> = {
  healthy: ["正常", "text-success"], lagging: ["滞后", "text-warning"], blocked: ["阻塞", "text-destructive"], silent: ["无响应", "text-destructive"],
};
const when = (value: unknown) => value ? stamp.format(new Date(str(value))) : "—";
const columns: [string, (row: Row) => ReactNode][] = [
  ["数据流", row => <span className="font-mono text-xs">{str(row.stream)}</span>],
  ["状态", row => { const [name, tone] = stateNames[str(row.state)] ?? [str(row.state), ""]; return <span className={tone}>{name}</span>; }],
  ["已送达至", row => when(row.acked_through_occurred_at)],
  ["积压（其中阻塞）", row => <span className="tabular-nums">{str(row.pending)}（{str(row.blocked)}）</span>],
  ["最近上报", row => when(row.received_at)],
  ["上报节点", row => str(row.client_node) || "—"],
];
/** Delivery checkpoints the Client worker reports every 60 seconds. */
function SyncStatus() {
  const { data, loading, error, refresh } = useBillingRead("product/data-access/status");
  return <Panel title="同步状态">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <p className="text-xs text-muted-foreground">Client 每 60 秒上报一次。积压超过 5 分钟为“滞后”，3 分钟未上报为“无响应”。</p>
      <Button variant="outline" size="sm" disabled={loading} onClick={refresh}>刷新</Button>
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!data && !error ? <DeferredLoading><p role="status" className="text-sm text-muted-foreground">正在读取同步状态…</p></DeferredLoading>
      : data && (rows(data.streams).length ? <Table aria-label="同步状态">
        <TableHeader><TableRow>{columns.map(([title]) => <TableHead key={title}>{title}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{rows(data.streams).map(row => <TableRow key={str(row.stream)}>
          {columns.map(([title, cell]) => <TableCell key={title}>{cell(row)}</TableCell>)}</TableRow>)}</TableBody>
      </Table> : <p className="py-4 text-sm text-muted-foreground">Client 尚未上报同步状态。</p>)}
  </Panel>;
}
