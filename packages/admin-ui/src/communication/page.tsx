import { useCommunicationNotices } from "./request-notices";
import { DataTable, DeferredLoading, ListPage, useTableColumns } from "@xinyuzhou/admin-ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, type AdminClient } from "./client";
import { Button } from "@/components/ui/button";
import { GuardedDialog as Dialog } from "@/components/shared/dialog";
import { Connection } from "./connection";
import { Editor, type Form } from "./editor";
import {
  directions,
  label,
  root,
  time,
  version,
  useRead,
  type Catalog,
  type Detail,
  type Mutation,
  type Operation,
  type Page,
  type Pending,
  type Summary,
} from "./model";
import { Pager } from "./views";

export function LegacyManager({
  client,
  actor,
  app = "service",
  renderToolbar,
}: {
  client: AdminClient;
  actor: string;
  app?: "business" | "service";
  renderToolbar?: (props: { columnEditor: ReactNode; refresh: () => void; loading: boolean; children: ReactNode }) => ReactNode;
}) {
  const storageKey = "service-connections:request:" + actor;
  const [pending, setPending] = useState<Pending | null>(() =>
    JSON.parse(sessionStorage.getItem(storageKey) ?? "null"),
  );
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState("");
  const [formCatalog, setFormCatalog] = useState<Catalog>();
  const [form, setForm] = useState<Form | null>(null);
  const [selected, setSelected] = useState<string>();
  const [draftFocus, setDraftFocus] = useState<number>();
  const [focus, setFocus] = useState<string>();
  const [tick, setTick] = useState(0);
  const [env, setEnv] = useState("");
  const [direction, setDirection] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const query = new URLSearchParams({
    page: String(page),
    page_size: String(pageSize),
    environment: env,
    direction,
    status,
  });
  const list = useRead<Page<Summary>>(client, root + "?" + query, tick, true);
  const catalog = useRead<Catalog>(client, root + "/catalog", tick);
  const detail = useRead<Detail>(
    client,
    selected ? root + "/" + encodeURIComponent(selected) : null,
    tick,
  );
  const { notify, recovered } = useCommunicationNotices();
  useEffect(() => {
    if (list.busy || catalog.busy) { recovered('list'); return; }
    const message = [...new Set([list.error, catalog.error].filter(Boolean))].join('；');
    if (message) notify('读取通信连接', message, 'list'); else recovered('list');
  }, [list.busy, catalog.busy, list.error, catalog.error, notify, recovered]);
  useEffect(() => {
    if (detail.busy || !detail.error) recovered('detail');
    else notify('读取通信连接详情', detail.error, 'detail');
  }, [detail.busy, detail.error, notify, recovered]);
  useEffect(() => {
    if (!error || busy) recovered('operation'); else notify('通信操作', error, 'operation');
  }, [error, busy, notify, recovered]);
  const watching = Boolean(selected);
  useEffect(() => {
    if (!watching || form || pending) return;
    const timer = window.setInterval(() => setTick((t) => t + 1), 10000);
    return () => clearInterval(timer);
  }, [watching, form, pending]);
  function clearRequest() {
    sessionStorage.removeItem(storageKey);
    setPending(null);
    setNotFound(false);
  }
  async function perform(
    request: Pending,
    lookup: boolean,
    recovering = false,
  ) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotFound(false);
    try {
      const result = lookup
        ? await client.request<Detail | Operation>(
            root +
              "/requests/lookup?" +
              new URLSearchParams({
                environment: request.environment,
                kind: request.kind,
              }),
            undefined,
            undefined,
            { idempotency: request.key },
          )
        : await client.request<Detail | Operation>(
            request.path,
            request.body,
            undefined,
            { idempotency: request.key },
          );
      clearRequest();
      setForm(null);
      setSelected("id" in result ? result.id : request.connection);
      setDraftFocus(
        "revisions" in result ? result.revisions.at(-1)?.revision : undefined,
      );
      setFocus("operation_id" in result ? result.operation_id : undefined);
      setTick((t) => t + 1);
    } catch (err) {
      if (lookup && err instanceof ApiError && err.status === 404) {
        setError("尚未查到原请求记录。可以使用原参数和原请求标识再次提交。");
        setNotFound(true);
      } else {
        setError(err instanceof Error ? err.message : "请求失败");
        if (err instanceof ApiError && err.status === 409) setTick(t => t + 1);
        if (
          !recovering &&
          !lookup &&
          err instanceof ApiError &&
          !err.uncertain &&
          err.status !== 401
        )
          clearRequest();
      }
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  function send(mutation: Mutation) {
    if (pending || lock.current) return;
    const request = { ...mutation, key: crypto.randomUUID() };
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(request));
    } catch {
      setError("浏览器无法保存待核实请求，请允许本页使用会话存储后再提交。");
      return;
    }
    setPending(request);
    void perform(request, false);
  }
  function open(f: Form) {
    if (pending || lock.current) return;
    setError("");
    setFormCatalog(catalog.data ?? { environments: [], profiles: [] });
    setForm(f);
  }
  const feedback = (
    <>
      {pending && (
        <div className="space-y-2 text-sm">
          <p>
            {pending.environment} · {label(pending.kind)} · 请求标识{" "}
            <code>{pending.key}</code>
          </p>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void perform(pending, true)}
          >
            查询原请求
          </Button>{" "}
          {notFound && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void perform(pending, false, true)}
            >
              同键重送原请求
            </Button>
          )}
        </div>
      )}
    </>
  );
  const refresh = () => { recovered('list'); recovered('detail'); setTick((t) => t + 1); };
  const loading = list.busy || catalog.busy;
  const hasFilters = Boolean(env || direction || status);
  // The current API accepts one value per filter; changing selection replaces it.
  const filter = (value: string, change: (value: string) => void, options: readonly (readonly [string, string])[]) => ({
    values: value ? [value] : [],
    options,
    onChange: (values: string[]) => { change(values.at(-1) ?? ""); setPage(1); },
  });
  const columns = useTableColumns<Summary>(app, "service-connections", [
    { id: "name", header: "Client 连接", fixed: true, cell: c => <button type="button" className="font-medium hover:underline" onClick={() => {
      setSelected(c.id); setFocus(undefined); setDraftFocus(undefined);
    }}>{c.name}</button> },
    { id: "environment", header: "环境", filter: filter(env, setEnv, (catalog.data?.environments ?? []).map(e => [e, e])), cell: c => c.environment },
    { id: "direction", header: "通信方向", filter: filter(direction, setDirection, Object.entries(directions)), cell: c => directions[c.direction] },
    { id: "client_nodes", header: "Client 节点", cell: c => c.client_nodes?.map(node => node.name ? `${node.name}（${node.node_id}）` : node.node_id).join("、") || "—" },
    { id: "target", header: "传输目标", cell: c => c.direction === "business-to-client" ? "Client 资源服务" : "当前 Admin" },
    { id: "desired_revision", header: "期望版本", cell: c => version(c.desired_revision) },
    { id: "status", header: "实际状态", filter: filter(status, setStatus, ["draft", "converged", "preparing", "discarding", "activating", "verifying", "verification_failed", "partial", "unknown", "failed"].map(v => [v, label(v)])), cell: c => label(c.status) },
    { id: "last_converged_revision", header: "最近一致版本", cell: c => version(c.last_converged_revision) },
    { id: "node_count", header: "参与节点", align: "end", cell: c => c.node_count ?? "—" },
    { id: "nearest_expiry", header: "证书最近到期", cell: c => time(c.nearest_expiry) },
    { id: "last_actor", header: "最后操作人", cell: c => c.last_actor ?? "—" },
    { id: "last_changed_at", header: "最后操作时间", cell: c => time(c.last_changed_at) },
  ]);
  const clearFilters = <>{hasFilters && <Button variant="ghost" size="sm" onClick={() => {
    setEnv(""); setDirection(""); setStatus(""); setPage(1);
  }}>清除筛选</Button>}</>;
  const toolbarProps = { columnEditor: columns.editor, refresh, loading, children: clearFilters };
  const readError = list.error || catalog.error;
  const catalogMissing = !catalog.busy && (!catalog.data || !catalog.data.profiles.length);
  const empty = <div className="grid justify-items-center gap-2 px-4 py-12 text-center text-sm" role="status">
    <p className="font-medium">{hasFilters ? "没有匹配的通信连接" : "尚未创建 Client 连接"}</p>
    <p className="max-w-xl text-muted-foreground">{catalogMissing
      ? "尚无可用环境或节点，请先完成节点接入。"
      : hasFilters ? "调整列标题中的筛选条件，或清除筛选后查看全部连接。" : "新建 Client 连接开始配置。"}</p>
  </div>;
  return (
    <>
      <ListPage title="服务间通信"
        label="通信连接列表"
        actions={<Button disabled={Boolean(pending)} onClick={() => open({ kind: "create" })}>新建 Client 连接</Button>}
        filters={renderToolbar ? renderToolbar(toolbarProps) : <div className="flex items-center gap-2">{clearFilters}<div className="ms-auto flex gap-2"><Button variant="outline" disabled={loading} onClick={refresh}>刷新</Button>{columns.editor}</div></div>}
        pagination={list.data && <Pager page={page} size={pageSize} total={list.data.total} loading={list.busy} onSize={size => {setPageSize(size);setPage(1);}} onPage={setPage} />}>
        <DataTable tableLabel="通信连接" columns={columns.visibleColumns} sizing={columns.sizing}
          rows={list.data?.items ?? []} rowKey={c => c.id} rowOffset={(page - 1) * pageSize}
          loading={!list.data && list.busy ? <div className="p-12 text-center text-sm text-muted-foreground"><DeferredLoading>正在读取通信连接…</DeferredLoading></div> : undefined}
          empty={!readError && empty} />
      </ListPage>
      {detail.data && (
        <Connection
          key={detail.data.id + ":" + String(focus) + ":" + String(draftFocus)}
          initialRevision={draftFocus}
          initialOperation={focus}
          detail={detail.data}
          client={client}
          catalog={catalog.data ?? { environments: [], profiles: [] }}
          tick={tick}
          onOpen={open}
        />
      )}
      {form && formCatalog ? (
        <Editor
          form={form}
          catalog={formCatalog}
          catalogIssue={!formCatalog.profiles.length ? (catalog.error || "尚无已登记节点与材料") : undefined}
          busy={Boolean(pending) || busy}
          feedback={feedback}
          onClose={() => setForm(null)}
          onSend={send}
        />
      ) : (
        pending && (
          <Dialog title="核实原通信请求" busy onClose={() => {}}>
            {feedback}
          </Dialog>
        )
      )}
    </>
  );
}

export { Editor } from "./editor";
export type { Catalog, Profile } from "./model";
export { ClientEditor } from "./client-editor";
export { ClientCertificate } from "./client-certificate";

export { ClientsManager as Manager } from "./clients";

export type { ManagedClient } from "./clients";

export { clientStepCompletion } from "./clients";
export { OnboardingSteps } from "./onboarding-steps";
export { ClientDiagnostics, type Diagnostic } from "./client-diagnostics";
export { AuthorizationDialog, triState } from "./authorization";

export { ModelConnections, ModelEditor, CallerReadInstructions } from "./model-connections";
