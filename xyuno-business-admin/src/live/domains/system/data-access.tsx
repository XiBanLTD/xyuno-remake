import { UnitInput } from "@/components/ui/unit-input";
import { RequestNotification } from "@/live/shared/lists/request-notification";
import { DeferredLoading, ListPanel } from "@xinyuzhou/admin-ui";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { adminRequest, ApiError, apiPath, rows, str, type Row } from "../../infra/api";
import { AdminClient } from "@xinyuzhou/admin-ui/communication/client";
import { useResourceRead } from "../../infra/resource";
import { controlPlaneBase } from "../../infra/target";
import { useAdmin } from "../../auth/session";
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
    <ListPanel label="账号统计同步设置">
      <header className="grid gap-1.5 border-b pb-4">
        <h2 className="font-semibold">账号统计同步</h2>
        <p className="text-sm text-muted-foreground">Client 服务向 Admin 同步账号数据；服务的接入和启用请前往「服务间通信」。</p>
      </header>
    {!settings ? error ? <div className="space-y-2">
        <p role="alert" className="text-sm text-destructive">{error}</p>
        <Button variant="outline" size="sm" onClick={() => setReload(r => ({ n: r.n + 1, message: "" }))}>重新读取</Button>
      </div> : <DeferredLoading><p role="status" className="text-sm text-muted-foreground">正在读取数据接入设置…</p></DeferredLoading>
    : <form className="admin-form grid gap-5" onSubmit={event => {
        event.preventDefault();
        if (changed && !attempt) void save({ stats_interval_minutes: minutes, revision: Number(settings.revision) });
      }}>
        <label className="admin-form-field">
          <span className="grid gap-1"><span className="font-medium">同步间隔</span>
            <span className="text-xs text-muted-foreground">账号统计的同步周期</span></span>
          <span className="admin-form-control grid gap-1.5">
            <span className="flex items-center gap-2">
              <UnitInput unit="分钟" className="w-36" inputMode="numeric" aria-label="同步间隔（分钟）" value={value} disabled={pending || !!attempt}
                aria-describedby={valid ? "stats-interval-help" : "stats-interval-help stats-interval-error"}
                aria-invalid={!valid} onChange={e => { setValue(e.target.value.trim()); setNotice(""); }} />
            </span>
            <span id="stats-interval-help" className="text-xs leading-5 text-muted-foreground">同步在线时长、最近活跃和已用数据量，可设置为 1 至 1440 分钟。</span>
            {!valid && <span id="stats-interval-error" className="text-xs text-destructive">请输入 1 至 1440 之间的整数。</span>}
          </span>
        </label>
        <div className="admin-form-field">
          <span className="font-medium text-muted-foreground">最近修改</span>
          <span className="admin-form-control break-words py-2 text-sm">{settings.updated_by ? str(settings.updated_by) + " · " + updatedAt : "默认值，尚未修改"}</span>
        </div>
        <div className="admin-form-field border-t pt-4">
          <p className="text-xs leading-5 text-muted-foreground">保存后约 60 秒内生效</p>
          <div className="admin-form-control grid gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {attempt ? <Button type="button" disabled={pending} onClick={() => void save(attempt)}>按原版本重新提交</Button>
                : <Button type="submit" disabled={pending || !changed}>{pending ? "正在保存…" : "保存"}</Button>}
              <Button type="button" variant="outline" disabled={pending || !!attempt || !changed}
                onClick={() => { setValue(str(current)); setError(""); }}>撤销修改</Button>
            </div>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
          </div>
        </div>
      </form>}
    </ListPanel>
    <SyncStatus />
  </>;
}
const stateNames: Record<string, [string, string]> = {
  unreported: ["尚未上报", "text-muted-foreground"], healthy: ["正常", "text-success"], lagging: ["滞后", "text-warning"], blocked: ["阻塞", "text-destructive"], silent: ["无响应", "text-destructive"],
};
const when = (value: unknown) => value ? stamp.format(new Date(str(value))) : "—";
const columns: [string, (row: Row) => ReactNode][] = [
  ["数据流", row => <span className="font-mono text-xs">{str(row.stream)}</span>],
  ["状态", row => { const [name, tone] = stateNames[str(row.state)] ?? [str(row.state), ""]; return <span className={tone}>{name}</span>; }],
  ["已送达至", row => when(row.acked_through_occurred_at)],
  ["积压（其中阻塞）", row => row.state === "unreported" ? "—" : <span className="tabular-nums">{str(row.pending)}（{str(row.blocked)}）</span>],
  ["最近上报", row => when(row.received_at)],
  ["接入来源", row => <span className="grid gap-1"><span>{str(row.source_name)}</span>{row.source_description && <span className="text-xs text-muted-foreground">{str(row.source_description)}</span>}<span className="break-all font-mono text-xs text-muted-foreground">{str(row.client_node)}</span></span>],
];
type ReportingClient = { id: string; node_id: string; address: string; description: string };
/** Exact verified node identity is the only relationship between registry and reporting. */
function reportingRows(streams: Row[], clients: ReportingClient[] | undefined): Row[] {
  const named = (row: Row) => {
    const node = str(row.client_node) || "local";
    const client = node === "local" ? undefined : clients?.find(client => client.node_id === node);
    return { ...row, client_node: node, source_name: node === "local" ? "历史直连（未关联）" : client?.address ||
      (clients ? "未登记节点" : "接入信息未确认"), source_description: client?.description };
  };
  return [...streams.map(named), ...(clients ?? []).filter(client => client.node_id !== "local" && !streams.some(row => row.client_node === client.node_id))
    .map(client => named({ stream: "—", state: "unreported", client_node: client.node_id }))];
}
/** Delivery checkpoints the Client worker reports every 60 seconds. */
function SyncStatus() {
  const { token } = useAdmin();
  const { data, loading, error, refresh } = useResourceRead("product/data-access/status");
  const client = useMemo(() => new AdminClient(controlPlaneBase, token, () =>
    window.dispatchEvent(new CustomEvent("business-admin-unauthorized", { detail: token }))), [token]);
  const [registry, setRegistry] = useState<{token: string; clients?: ReportingClient[]; error?: string}>();
  const [registryLoading, setRegistryLoading] = useState(true);
  const [registryReload, setRegistryReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setRegistryLoading(true);
    setRegistry(previous => previous?.token === token ? { ...previous, error: undefined } : undefined);
    void (async () => {
      const clients: ReportingClient[] = [];
      for (let page = 1; ; page++) {
        const result = await client.request<{items: ReportingClient[]; total: number}>(
          apiPath("/service-connections/clients", { page, page_size: 100 }), undefined, controller.signal);
        if (!Array.isArray(result.items) || !Number.isSafeInteger(result.total) || result.total < 0 ||
          (!result.items.length && clients.length < result.total)) throw new Error("接入列表响应不完整，请重新读取。");
        clients.push(...result.items);
        if (clients.length >= result.total) break;
      }
      if (!controller.signal.aborted) setRegistry({token, clients});
    })().catch((failure: Error) => {
      if (!controller.signal.aborted) setRegistry(previous => ({token, clients: previous?.token === token ? previous.clients : undefined, error: failure.message}));
    }).finally(() => { if (!controller.signal.aborted) setRegistryLoading(false); });
    return () => controller.abort();
  }, [client, token, registryReload]);
  const currentRegistry = registry?.token === token ? registry : undefined;
  const entries = reportingRows(rows(data?.streams), currentRegistry?.clients);
  const refreshAll = () => { refresh(); setRegistryReload(value => value + 1); };
  return <ListPanel label="同步状态">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="grid gap-1.5">
        <h2 className="font-semibold">同步状态</h2>
        <p className="text-sm text-muted-foreground">按接入节点查看数据流的送达进度与积压；登记服务与上报状态仅按节点 ID 关联。</p>
      </div>
      <Button variant="outline" size="sm" disabled={loading || registryLoading} onClick={refreshAll}>{loading || registryLoading ? "刷新中…" : "刷新"}</Button>
    </header>
    <RequestNotification message={error} retained={!!data} onRetry={refresh} />
    <RequestNotification message={currentRegistry?.error} title="接入列表读取失败" retained={!!currentRegistry?.clients} onRetry={() => setRegistryReload(value => value + 1)} />
    {!data && !error ? <DeferredLoading><p role="status" className="text-sm text-muted-foreground">正在读取同步状态…</p></DeferredLoading>
      : data && (entries.length ? <div className="min-w-0 overflow-hidden rounded-lg border"><Table aria-label="同步状态">
        <TableHeader className="bg-muted/65"><TableRow>{columns.map(([title]) => <TableHead key={title}>{title}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{entries.map(row => <TableRow className="h-12" key={str(row.client_node) + ":" + str(row.stream)}>
          {columns.map(([title, cell]) => <TableCell key={title}>{cell(row)}</TableCell>)}</TableRow>)}</TableBody>
      </Table></div> : <p role="status" className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">Client 尚未上报同步状态。</p>)}
    <p className="text-xs leading-5 text-muted-foreground">Client 每 60 秒上报一次。积压超过 5 分钟为“滞后”，3 分钟未上报为“无响应”。</p>
  </ListPanel>;
}
