import { ListToolbar, filterFields } from "./list-toolbar";
import { ListFooter, ListEmpty, ListIcon, ListPageHeader, ListPanel, ListSearch, listTable } from "./list-layout";
import { CustomerAccountDetails, CustomerAccountEditor, SuspensionSwitch, formatOnlineDuration } from "./customer-account";
import { AccountHeader } from "./account-layout";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { inviteMessage, inviteRuleName, inviteStatusName } from "./invite-content";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { GuardedDialog } from "@/components/shared/dialog";
import { modules } from "@/app/navigation";
import { adminRequest, download, object, rows, str, type Row } from "./api";
import { useAdmin } from "./session";
import { formSpec, type FormSpec } from "./forms";
import {
  ActionDialog,
  Choice,
  DataView,
  display,
  label,
  Panel,
  title,
} from "./components";
import { Workbench } from "./operations-board";
import { WorkPreview } from "./preview";
export function useQuery() {
  const search = useSearch({ strict: false }) as Record<string, string>;
  const navigate = useNavigate();
  return [
    search,
    (patch: Record<string, string | undefined>) =>
      void navigate({ to: ".", search: (prev) => ({ ...prev, ...patch }) }),
  ] as const;
}
const statusOptions: Record<string, [string, string][]> = {
  reviews: [
    ["pending", "待审"],
    ["approved", "通过"],
    ["rejected", "驳回"],
    ["cancelled", "撤回"],
  ],
  publications: [
    ["published", "已上架"],
    ["withdrawn", "已下架"],
  ],
  "registration-invites": [
    ["", "全部"], ["active", "可用"], ["used", "已使用"], ["paused", "已暂停"], ["deleted", "已删除"],
  ],
  accounts: [
    ["", "全部"],
    ["active", "正常"],
    ["suspended", "已停用"],
    ["deactivated", "已注销"],
  ],
  creators: [
    ["", "全部"],
    ["pending", "待审"],
    ["approved", "通过"],
    ["rejected", "驳回"],
  ],
  reports: [
    ["", "全部"],
    ["open", "待处理"],
    ["resolved", "已处理"],
  ],
  withdrawals: [
    ["", "全部"],
    ["pending", "待审"],
    ["completed", "已完成"],
    ["rejected", "驳回"],
  ],
  participations: [
    ["", "全部"],
    ["pending", "待审"],
    ["approved", "通过"],
    ["rejected", "驳回"],
  ],
  earnings: [
    ["", "全部"],
    ["pending", "待结算"],
    ["settled", "已结算"],
    ["revoked", "已撤销"],
  ],
};
const columns: Record<string, string[]> = {
  reviews: ["account_name", "status", "requested_visibility", "created_at"],
  publications: ["account_name", "status", "age_rating", "revision"],
  creators: ["account_name", "statement", "status", "created_at"],
  reports: ["target_type", "reason", "status", "created_at"],
  tickets: ["account_name", "status", "is_read", "updated_at"],
  catalog: ["kind", "price", "enabled"],
  activities: [
    "primary_reward",
    "secondary_reward",
    "starts_at",
    "ends_at",
    "enabled",
  ],
  participations: ["activity_id", "account_name", "review_status"],
  earnings: ["account_id", "amount", "available_at", "status"],
  withdrawals: ["account_id", "amount", "status"],
  prices: [
    "mode",
    "unit_price",
    "input_price",
    "output_price",
    "max_charge",
    "enabled",
  ],
  accounts: [
    "is_beta",
    "xiaohongshu_id",
    "product_status",
    "registration_source",
    "online_ms",
    "last_active_at",
  ],
  "registration-invites": ["share_text", "policy_tenant_id", "state", "used_by", "created_at", "used_at"],
};
function LinkedWorkOrder({ module, row }: { module: string; row: Row }) {
  if (!["reviews", "reports"].includes(module) || !row.work_order_id) return null;
  return <Button size="sm" variant="outline" asChild><Link to="/$module" params={{ module: "work-orders" }}
    search={{ domain: module === "reviews" ? "review" : "report", record: str(row.work_order_id) }}>打开审核工单</Link></Button>;
}
export function actions(module: string, row: Row): string[] {
  if (["reviews", "reports"].includes(module) && row.work_order_id) return [];
  const state = str(row.review_status || row.status);
  if (["catalog", "activities"].includes(module))
    return ["编辑", row.enabled ? "下架" : "上架"];
  if (module === "prices") return ["编辑"];
  if (
    ["reviews", "creators", "participations", "withdrawals"].includes(module) &&
    state === "pending"
  )
    return [module === "withdrawals" ? "沙箱通过" : "通过审核", "驳回"];
  if (module === "publications" && state === "published") return ["下架作品"];
  if (module === "reports" && state === "open") return ["处理举报"];
  if (module === "tickets" && state !== "closed") return ["回复工单"];
  if (module === "earnings" && state === "pending") return ["确认结算"];
  if (module === "registration-invites" && row.state !== "deleted")
    return [
      ...(!row.used_by
        ? ["编辑内容", row.state === "paused" ? "恢复邀请码" : "暂停邀请码"]
        : []),
      "删除邀请码",
    ];
  return [];
}
export function OperationsPage({ module, accountTabs }: { module: string; accountTabs?: ReactNode }) {
  const { token } = useAdmin();
  const [query, setQuery] = useQuery();
  const [data, setData] = useState<Row>({}),
    [items, setItems] = useState<Row[]>([]),
    [detail, setDetail] = useState<Row | undefined>(),
    [editAccount, setEditAccount] = useState<string>(),
    [stats, setStats] = useState<Row | undefined>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState<Row | undefined>(),
    [selected, setSelected] = useState<string[]>([]),
    [spec, setSpec] = useState<FormSpec | undefined>(),
    [version, refresh] = useState(0);
  const epoch = useRef(0),
    detailEpoch = useRef(0);
  const lastFocus = useRef<HTMLElement | null>(null);
  const [draft, setDraft] = useState({
    q: query.q || "",
    account_id: query.account_id || "",
    tenant_id: query.tenant_id || "",
  });
  const isInviteList = module === "registration-invites";
  useEffect(() => {
    if (isInviteList) setDraft(previous => ({ ...previous, q: query.q || "" }));
  }, [isInviteList, query.q]);
  const status =
    query.status ??
    (module === "reviews"
      ? "pending"
      : module === "publications"
        ? "published"
        : "");
  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (isInviteList && query.policy_tenant_id) params.set("policy_tenant_id", query.policy_tenant_id);
  if (query.q) params.set("q", query.q);
  if (query.cursor) params.set("cursor", query.cursor);
  if (query.beta) params.set("beta", query.beta);
  if (query.missing) params.set("missing", query.missing);
  if (query.account_id) params.set("account_id", query.account_id);
  if (query.tenant_id) params.set("tenant_id", query.tenant_id);
  if (module === "accounts") params.set("limit", "50");
  const key = params.toString();
  useEffect(() => {
    setSpec(undefined);
  }, [key, query.record]);
  const listPath =
    "product/" + (module === "cdk" ? "overview" : module) + "?" + key;
  useEffect(() => {
    const n = ++epoch.current;
    setSelected([]);
    setData({});
    setItems([]);
    setError("");
    if (module === "billing" && !query.account_id) return;
    setBusy(true);
    void adminRequest(token, listPath)
      .then((result) => {
        if (n === epoch.current) {
          setData(result);
          setItems(rows(result.items || result.prices));
        }
      })
      .catch((e) => {
        if (n !== epoch.current) return;
        setError(e.message);
        if (module === "registration-invites") toast.error(e.message);
      })
      .finally(() => {
        if (n === epoch.current) setBusy(false);
      });
    return () => {
      epoch.current++;
    };
  }, [token, listPath, module, version]);
  useEffect(() => {
    const n = ++detailEpoch.current;
    setDetail(undefined);
    setStats(undefined);
    if (!query.record) return;
    setError("");
    void adminRequest(
      token,
      "product/" + module + "/" + encodeURIComponent(query.record),
    )
      .then((result) => {
        if (n === detailEpoch.current) {
          setDetail(result);
          if (module === "tickets")
            setItems((previous) =>
              previous.map((r) =>
                r.id === result.id ? { ...r, is_read: true } : r,
              ),
            );
        }
      })
      .catch((e) => {
        if (n === detailEpoch.current) setError(e.message);
      });
    return () => {
      detailEpoch.current++;
    };
  }, [token, module, query.record, version]);
  useEffect(() => {
    const publication =
      detail?.publication_id || (module === "publications" ? detail?.id : null);
    let active = true;
    if (publication)
      void adminRequest(
        token,
        "product/publications/" +
          encodeURIComponent(str(publication)) +
          "/stats",
      )
        .then((r) => {
          if (active) setStats(r);
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    return () => {
      active = false;
    };
  }, [token, detail, module]);
  useEffect(
    () =>
      setDraft({
        q: query.q || "",
        account_id: query.account_id || "",
        tenant_id: query.tenant_id || "",
      }),
    [query.q, query.account_id, query.tenant_id],
  );
  function move(delta: number) {
    const at = items.findIndex((r) => r.id === detail?.id),
      next = items[at + delta];
    if (next) setQuery({ record: str(next.id) });
  }
  useEffect(() => {
    if (!["reviews", "publications"].includes(module) || spec) return;
    const listener = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        event.isComposing ||
        (event.target as HTMLElement)?.closest(
          "input,textarea,select,[contenteditable=true]",
        )
      )
        return;
      if (event.key === "j") {
        event.preventDefault();
        move(1);
      }
      if (event.key === "k") {
        event.preventDefault();
        move(-1);
      }
      if (event.key === "a" && !detail?.work_order_id && detail?.status === "pending")
        act("通过审核", detail);
      if (event.key === "r" && !detail?.work_order_id && detail?.status === "pending")
        act("驳回", detail);
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [module, spec, detail, items]);
  function open(row: Row) {
    lastFocus.current = document.activeElement as HTMLElement;
    if (
      ["prices", "catalog", "activities", "registration-invites"].includes(
        module,
      )
    ) {
      setDetail(row);
    } else setQuery({ record: str(row.id) });
  }
  function closeDetail() {
    setDetail(undefined);
    if (query.record) setQuery({ record: undefined });
    setTimeout(() => lastFocus.current?.focus(), 0);
  }
  function act(action: string, row: Row = {}) {
    setSpec({ ...formSpec(module, action, row, selected), statusPath: listPath });
  }
  function saved(result: Row) {
    const prior = spec;
    setSpec(undefined);
    if (module === "accounts" && prior?.method === "DELETE") {
      setNotice(undefined);
      toast.success("客户账号已删除");
      if (query.cursor && items.length === 1) setQuery({cursor: undefined, record: undefined});
    } else setNotice(result);
    if (module === "registration-invites") {
      if (!result.items) toast.success(prior?.method === "DELETE" ? "邀请码已删除" : "邀请码已更新");
      if (result.items && query.cursor) setQuery({ cursor: undefined, record: undefined });
    }
    setSelected([]);
    if (module === "reviews" && prior?.path.endsWith("/decision")) {
      const decidedId = decodeURIComponent(prior.path.split("/")[2]);
      const index = items.findIndex((r) => r.id === decidedId);
      const next = items[index + 1] || items[index - 1];
      setQuery({ record: next ? str(next.id) : undefined });
    } else if (module === "publications") closeDetail();
    refresh((v) => v + 1);
  }
  async function exportAccounts() {
    const n = epoch.current;
    setBusy(true);
    setError("");
    try {
      const p = new URLSearchParams(key);
      p.delete("cursor");
      const r = await adminRequest(token, "product/accounts/export?" + p);
      if (n === epoch.current)
        download(str(r.filename), str(r.csv), "text/csv;charset=utf-8");
    } catch (e) {
      if (n === epoch.current) setError((e as Error).message);
    } finally {
      if (n === epoch.current) setBusy(false);
    }
  }
  async function moreDetail() {
    if (!detail) return;
    const n = detailEpoch.current;
    try {
      const r = await adminRequest(
        token,
        "product/accounts/" +
          encodeURIComponent(str(detail.id)) +
          "?before=" +
          encodeURIComponent(str(detail.next_day)),
      );
      if (n === detailEpoch.current)
        setDetail({ ...r, days: [...rows(detail.days), ...rows(r.days)] });
    } catch (e) {
      if (n === detailEpoch.current) setError((e as Error).message);
    }
  }
  async function moreBilling(kind: "ledger" | "executions") {
    const n = epoch.current;
    const old = object(data[kind]);
    try {
      const r = await adminRequest(
        token,
        "product/billing?" +
          new URLSearchParams({
            account_id: str(object(data.account).id),
            [kind === "ledger" ? "cursor" : "execution_cursor"]: str(
              old.next_cursor,
            ),
          }),
      );
      if (n === epoch.current)
        setData({
          ...data,
          [kind]: {
            ...object(r[kind]),
            items: [...rows(old.items), ...rows(object(r[kind]).items)],
          },
        });
    } catch (e) {
      if (n === epoch.current) setError((e as Error).message);
    }
  }
  const refreshPage = () => refresh(v => v + 1);
  const invitePolicies = rows(data.policies);
  const policyIds = new Set(invitePolicies.map(row => str(row.tenant_id)));
  if (query.policy_tenant_id) policyIds.add(query.policy_tenant_id);
  const inviteFiltered = Boolean(query.q || status || query.policy_tenant_id);
  const inviteCreationDisabled = busy || !!error || !invitePolicies.length;
  const isList = !["overview", "billing", "cdk"].includes(module);
  const Content = isList ? ListPanel : Fragment;
  const filteredAccounts = Boolean(query.q || status || query.beta || query.missing || query.cursor);
  const pageActions = <>
    {["reports", "reviews"].includes(module) && <Button variant="outline" asChild>
      <Link to="/$module" params={{ module: "work-orders" }} search={{ domain: module === "reports" ? "report" : "review" }}>查看审核工单</Link>
    </Button>}
    {module === "accounts" && <>
      <Button variant="outline" disabled={busy || !!error} onClick={() => void exportAccounts()}>导出 CSV</Button>
      <Button disabled={busy || !!error} onClick={() => act("创建账号")}><ListIcon name="plus" />创建账号</Button>
    </>}
    {["catalog", "activities", "prices"].includes(module) && <Button onClick={() => act("新建")}>新建</Button>}
    {module === "registration-invites" && <>
      <Button variant="outline" disabled={inviteCreationDisabled} onClick={() => act("添加邀请码", data)}>添加邀请码</Button>
      <Button disabled={inviteCreationDisabled} onClick={() => act("批量生成", data)}>批量生成</Button>
    </>}
    {module === "cdk" && <Button onClick={() => act("生成兑换码")}>生成兑换码</Button>}
  </>;
  return (
    <>
      {module === "accounts" ? <AccountHeader tabs={accountTabs} actions={pageActions} /> : isList ?
        <ListPageHeader title={modules.find(m => m.id === module)!.title} actions={pageActions} /> :
        <h1 className="text-2xl font-bold tracking-tight">{modules.find(m => m.id === module)?.title}</h1>}
      <Content>
      {module !== "overview" && <ListToolbar embedded={isList} refresh={refreshPage} loading={busy} actions={isList ? undefined : pageActions}>
        {(statusOptions[module] || module === "billing") && <form
        className={module === "accounts" || isInviteList ? "flex min-w-0 flex-[1_1_36rem] flex-wrap gap-2.5" : filterFields}
        onSubmit={(e) => {
          e.preventDefault();
          if (isInviteList) setQuery({ q: draft.q.trim() || undefined, cursor: undefined, record: undefined });
          else setQuery({ ...draft, cursor: undefined, record: undefined });
        }}
      >
        {isInviteList && <ListSearch value={draft.q} onChange={q => setDraft({ ...draft, q })} placeholder="搜索邀请码、邀请文案或使用者…" />}
        {module === "accounts" && <ListSearch value={draft.q} onChange={q => setDraft({ ...draft, q })} placeholder="搜索名称或账号 ID…" />}
        {["reviews", "publications"].includes(module) && (
          <label className="grid gap-2 text-sm">
            搜索
            <Input
              value={draft.q}
              onChange={(e) => setDraft({ ...draft, q: e.target.value })}
            />
          </label>
        )}
        {statusOptions[module] && (
          <Choice
            inline={module === "accounts" || isInviteList}
            label={module === "accounts" ? "账号状态" : "状态"}
            value={status}
            options={statusOptions[module]}
            onChange={(v) =>
              setQuery({ status: isInviteList ? v || undefined : v, cursor: undefined, record: undefined })
            }
          />
        )}
        {isInviteList && <>
          <Choice inline label="邀请规则" value={query.policy_tenant_id || ""}
            options={[["", "全部"], ...Array.from(policyIds, (id): [string, string] => [id, inviteRuleName(id)])]}
            onChange={v => setQuery({ policy_tenant_id: v || undefined, cursor: undefined, record: undefined })} />
          {(draft.q || inviteFiltered) && <Button type="button" variant="ghost" onClick={() => {
            setDraft(previous => ({ ...previous, q: "" }));
            setQuery({ q: undefined, status: undefined, policy_tenant_id: undefined, cursor: undefined, record: undefined });
          }}>重置筛选</Button>}
        </>}
        {module === "accounts" && (
          <Choice inline label="内测资格" value={query.beta || ""}
            options={[[ "", "全部" ], [ "true", "内测" ], [ "false", "普通" ]]}
            onChange={(v) => setQuery({ beta: v, cursor: undefined, record: undefined })} />
        )}
        {module === "accounts" && (
          <Choice
            inline label="小红书绑定"
            value={query.missing || ""}
            options={[
              ["", "全部"],
              ["true", "未填写"],
            ]}
            onChange={(v) =>
              setQuery({ missing: v, cursor: undefined, record: undefined })
            }
          />
        )}
        {module === "billing" && (
          <label className="grid gap-2 text-sm">
            账号 ID
            <Input
              value={draft.account_id}
              onChange={(e) =>
                setDraft({ ...draft, account_id: e.target.value })
              }
            />
          </label>
        )}
        {[
          "reviews",
          "publications",
          "billing",
        ].includes(module) && <Button variant="outline">查询</Button>}
      </form>}
      </ListToolbar>}
      {module === "registration-invites" && !busy && !error && Array.isArray(data.policies) && !invitePolicies.length &&
        <p className="text-sm text-muted-foreground">暂无可选的邀请规则。请先在<Link to="/$module" params={{ module: "invite-policy" }} search={{}} className="mx-1 underline">邀请规则</Link>中启用规则。</p>}
      {busy && <p role="status">正在读取…</p>}
      {error && module !== "registration-invites" && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {notice && module === "registration-invites" && Array.isArray(notice.items) && (
        <Panel title={`已生成 ${notice.items.length} 个邀请码`}>
          <div className="max-h-72 overflow-y-auto divide-y">
            {rows(notice.items).map(row => <div key={str(row.code)} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <p className="whitespace-pre-wrap break-all text-sm">{inviteMessage(row)}</p>
              <InviteCopy row={row} />
            </div>)}
          </div>
          <Button variant="ghost" onClick={() => setNotice(undefined)}>收起结果</Button>
        </Panel>
      )}
      {notice && module !== "registration-invites" && (
        <Panel title="操作结果">
          {notice.results || notice.items || notice.code ? (
            <DataView data={notice} />
          ) : (
            <>
              <p>
                操作已保存{notice.status ? ` · ${display(notice.status)}` : ""}
              </p>
              <details>
                <summary>查看操作详情</summary>
                <DataView data={notice} />
              </details>
            </>
          )}
          {notice.code && (
            <div className="mt-3 flex gap-2">
              <Button
                onClick={() =>
                  void navigator.clipboard
                    .writeText(str(notice.code))
                    .catch(() => setError("复制失败，请手动复制"))
                }
              >
                复制兑换码
              </Button>
              <Button onClick={() => download("兑换码.txt", str(notice.code))}>
                下载
              </Button>
            </div>
          )}
          <Button variant="ghost" onClick={() => setNotice(undefined)}>
            收起结果
          </Button>
        </Panel>
      )}
      {module === "accounts" && data.total != null && selected.length > 0 &&
        <div><Button variant="outline" size="sm" onClick={() => act("批量停用")}>
          停用选中账号（{selected.length}）
        </Button></div>}
      {module === "overview" && <Workbench data={data} token={token} version={version} refresh={refreshPage} loading={busy}/>}
      {module === "billing" && (
        <>
          <Panel title="账号和钱包">
            <DataView
              data={{
                account: data.account ?? null,
                wallet: data.wallet ?? null,
              }}
            />
          </Panel>
          {(["ledger", "executions"] as const).map((kind) => (
            <Panel key={kind} title={label(kind)}>
              <DataView data={object(data[kind]).items} />
              {object(data[kind]).next_cursor && (
                <Button onClick={() => void moreBilling(kind)}>加载更多</Button>
              )}
            </Panel>
          ))}
        </>
      )}
      {isList && (
        <div className={listTable}>
          <Table>
            <TableHeader>
              <TableRow>
                {module === "accounts" && <TableHead>选择</TableHead>}
                <TableHead>{module === "registration-invites" ? "邀请码" : module === "accounts" ? "账号" : "名称"}</TableHead>
                {(columns[module] || []).map((c) => (
                  <TableHead key={c}>{module === "accounts" && c === "product_status" ? "停用账号" : c === "is_beta" ? "内测资格" : c === "online_ms" ? "累计在线" : label(c)}</TableHead>
                ))}
                <TableHead>操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((row, i) => (
                <TableRow key={str(row.id || row.model) || i}>
                  {module === "accounts" && (
                    <TableCell>
                      <input
                        type="checkbox"
                        aria-label={"选择 " + title(row)}
                        checked={selected.includes(str(row.id))}
                        disabled={
                          !selected.includes(str(row.id)) &&
                          selected.length >= 200
                        }
                        onChange={(e) =>
                          setSelected((old) =>
                            e.target.checked
                              ? [...old, str(row.id)]
                              : old.filter((id) => id !== row.id),
                          )
                        }
                      />
                    </TableCell>
                  )}
                  <TableCell>
                    {module === "reviews" && row.work_order_id ? <Button variant="link" asChild><Link to="/$module" params={{ module: "work-orders" }}
                      search={{ domain: "review", record: str(row.work_order_id) }}>{title(row) || "详情"}</Link></Button> :
                      <Button variant="link" onClick={() => open(row)}>{title(row) || "详情"}</Button>}
                  </TableCell>
                  {(columns[module] || []).map((c) => (
                    <TableCell
                      key={c}
                      className="max-w-64 whitespace-normal break-words"
                    >
                      {module === "accounts" && c === "product_status" ? <SuspensionSwitch row={row} onChange={() => act(row.product_status === "active" ? "停用账号" : "启用账号", row)} /> : isInviteList && c === "state" ? inviteStatusName(row) : c === "online_ms" && typeof row[c] === "number" ? formatOnlineDuration(row[c]) : display(row[c], c)}
                    </TableCell>
                  ))}
                  <TableCell>
                    <div className="flex flex-wrap gap-2">
                      <LinkedWorkOrder module={module} row={row} />
                      {module === "registration-invites" && row.state === "active" && !row.used_by && <InviteCopy row={row} />}
                      {module === "accounts" ? <>
                        <Button size="sm" variant="outline" disabled={row.product_status === "deactivated"} onClick={() => setEditAccount(str(row.id))}>编辑</Button>
                        <Button size="sm" variant="outline" className="text-destructive" onClick={() => act("删除客户账号", row)}>删除</Button>
                      </> : module === "registration-invites" ? <DropdownMenu>
                        <DropdownMenuTrigger asChild><Button size="sm" variant="outline" aria-label={title(row) + "的操作"}>操作</Button></DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => open(row)}>查看详情</DropdownMenuItem>
                          {actions(module, row).map(action => <DropdownMenuItem key={action}
                            variant={action === "停用账号" || action === "删除邀请码" ? "destructive" : "default"}
                            onSelect={() => act(action, row)}>{action}</DropdownMenuItem>)}
                        </DropdownMenuContent>
                      </DropdownMenu> : actions(module, row).map((action) => (
                        <Button
                          key={action}
                          size="sm"
                          variant="outline"
                          onClick={() => act(action, row)}
                        >
                          {action}
                        </Button>
                      ))}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
              {module !== "accounts" && !items.length && !busy && !error && (
                <TableRow>
                  <TableCell colSpan={10}>{isInviteList && inviteFiltered ? "没有符合条件的邀请码" : "暂无记录"}</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          {module === "accounts" && Array.isArray(data.items) && !items.length && !busy && !error && <ListEmpty
            icon={<ListIcon name={filteredAccounts ? "search" : "user"} large />}
            title={filteredAccounts ? "没有符合条件的账号" : "还没有客户账号"}
            description={filteredAccounts ? "试试其他名称或调整筛选条件。" : "创建账号后，可在这里管理状态与内测资格。"}
            action={filteredAccounts
              ? <Button variant="outline" onClick={() => {
                  setDraft({ q: "", account_id: "", tenant_id: "" });
                  setQuery({ q: undefined, status: undefined, beta: undefined, missing: undefined, cursor: undefined, account_id: undefined, tenant_id: undefined, record: undefined });
                }}>重置筛选</Button>
              : <Button variant="outline" onClick={() => act("创建账号")}><ListIcon name="plus" />创建账号</Button>} />}
        </div>
      )}
      {((module === "accounts" && data.total != null) || !!data.next_cursor || query.cursor) && <ListFooter
        summary={module === "accounts" && data.total != null && `共 ${str(data.total)} 个账号 · 在线 ${str(data.online)}`}>
      {!!data.next_cursor && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() =>
            setQuery({ cursor: str(data.next_cursor), record: undefined })
          }
        >
          下一页
        </Button>
      )}
      {query.cursor && (
        <Button
          variant="ghost"
          onClick={() => setQuery({ cursor: undefined, record: undefined })}
        >
          返回首页
        </Button>
      )}
      </ListFooter>}
      </Content>
      {(detail || query.record) && (
        <GuardedDialog
          wide
          title={module === "accounts" ? "客户账号详情" : detail ? title(detail) : "读取详情"}
          onClose={closeDetail}
          footer={
            <div className="flex flex-wrap gap-2">
              {detail && <LinkedWorkOrder module={module} row={detail} />}
              {detail && ["reviews", "publications"].includes(module) && (
                <>
                  <Button
                    variant="outline"
                    disabled={items.findIndex((r) => r.id === detail.id) <= 0}
                    onClick={() => move(-1)}
                  >
                    上一条
                  </Button>
                  <Button
                    variant="outline"
                    disabled={
                      items.findIndex((r) => r.id === detail.id) >=
                      items.length - 1
                    }
                    onClick={() => move(1)}
                  >
                    下一条
                  </Button>
                </>
              )}
              {detail &&
                actions(module, detail).map((a) => (
                  <Button key={a} onClick={() => act(a, detail)}>
                    {a}
                  </Button>
                ))}
            </div>
          }
        >
          {!detail ? (
            error ? (
              <p role="alert" className="text-destructive">
                {error}
                <Button variant="outline" onClick={() => refresh((v) => v + 1)}>
                  重试
                </Button>
              </p>
            ) : (
              <p>正在读取详情…</p>
            )
          ) : (
            <>
              {["reviews", "publications"].includes(module) ? (
                <WorkPreview row={detail} module={module} />
              ) : (
                module === "accounts" ? <CustomerAccountDetails row={detail} /> : module === "registration-invites" ? <div className="grid gap-3">
                  <p className="whitespace-pre-wrap break-all">{inviteMessage(detail)}</p>
                  {detail.state === "active" && !detail.used_by && <div><InviteCopy row={detail} /></div>}
                  <DataView data={Object.fromEntries(Object.entries(detail).filter(([key]) => key !== "code" && key !== "share_text"))} />
                </div> : <DataView data={detail} />
              )}
              {stats && (
                <Panel title="作品统计">
                  <DataView data={stats} />
                </Panel>
              )}
              {module === "tickets" && <TicketMessages row={detail} />}
              {module === "accounts" && detail.next_day && (
                <Button onClick={() => void moreDetail()}>
                  更早的活跃记录
                </Button>
              )}
            </>
          )}
        </GuardedDialog>
      )}
      {module === "accounts" && editAccount && <CustomerAccountEditor key={editAccount} accountId={editAccount}
        onClose={() => setEditAccount(undefined)} onSaved={() => {
          setEditAccount(undefined);
          toast.success("账号资料已更新");
          refresh(v => v + 1);
        }} />}
      {spec && (
        <ActionDialog
          spec={spec}
          onClose={() => setSpec(undefined)}
          onSaved={saved}
        />
      )}
    </>
  );
}
function InviteCopy({ row }: { row: Row }) {
  async function copy() {
    const message = inviteMessage(row);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(message);
      } else {
        const field = document.createElement("textarea");
        const focus = document.activeElement as HTMLElement | null;
        field.value = message;
        field.style.cssText = "position:fixed;opacity:0";
        (document.querySelector("[role=dialog]") ?? document.body).append(field);
        try {
          field.select();
          if (!document.execCommand("copy")) throw Error();
        } finally {
          field.remove();
          focus?.focus();
        }
      }
      toast.success("已复制邀请文案和邀请码");
    } catch {
      toast.error("复制失败，可在邀请码详情中手动复制。");
    }
  }
  return <Button size="sm" variant="outline" onClick={() => void copy()}>一键复制</Button>;
}

function TicketMessages({ row }: { row: Row }) {
  const { token } = useAdmin();
  const [urls, setUrls] = useState<Record<string, string>>({}),
    [error, setError] = useState("");
  async function attachment(id: string) {
    try {
      const r = await adminRequest(
        token,
        `product/tickets/${encodeURIComponent(str(row.id))}/assets/${encodeURIComponent(id)}`,
      );
      setUrls((old) => ({ ...old, [id]: str(r.url) }));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <Panel title="工单对话">
      {rows(row.messages).map((message) => (
        <article className="my-3 rounded border p-3" key={str(message.id)}>
          <p className="text-sm text-muted-foreground">
            {message.author_role === "user" ? "用户" : "客服"} ·{" "}
            {str(message.created_at)}
          </p>
          <p className="whitespace-pre-wrap">{str(message.text)}</p>
          {(Array.isArray(message.attachments) ? message.attachments : []).map(
            (asset) => {
              const id =
                typeof asset === "string" ? asset : str(object(asset).id);
              return (
                <div key={id}>
                  <Button variant="link" onClick={() => void attachment(id)}>
                    查看附件
                  </Button>
                  {urls[id] && (
                    <a href={urls[id]} target="_blank" rel="noreferrer">
                      <img
                        src={urls[id]}
                        alt="工单附件"
                        className="max-h-72"
                        onError={() => setUrls((old) => ({ ...old, [id]: "" }))}
                      />
                    </a>
                  )}
                </div>
              );
            },
          )}
        </article>
      ))}
      {error && <p role="alert">{error}</p>}
    </Panel>
  );
}
