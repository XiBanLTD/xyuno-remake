import { useAdminTarget } from "./target";
import { legacyWriteSpec } from "./v0/legacy-write-actions";
import { LegacyWriteActions } from "./v0/legacy-write-actions";
import { legacyStatusModules } from "./v0/legacy-product";
import { adaptLegacyOperationList, legacyOperationActions, legacyOperationAmounts, legacyOperationListPath, legacyOperationRow } from "./v0/shared-operations";
import { useTableColumns } from "@/lib/table-columns";
import { Checkbox } from '@/components/ui/checkbox'
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import {operationColumnFilters, operationSortFields} from '@xinyuzhou/contracts/operation-sort';
import { reportRequestError } from "@xinyuzhou/admin-ui/admin";
import { PageSelectionCheckbox } from "./page-selection-checkbox";
import { TableText } from "@/components/ui/table";
import { MetricHelp, MetricLabel } from "./metric-help";
import { metricDescriptions } from "./metric-descriptions";
import { ContentSize, formatBytes } from "./content-size";
import { OperationsToolbar, operationListName, operationPrimaryColumn, isOperationNumber } from "./operations-list";
import { ListToolbar, filterFields } from "./list-toolbar";
import { ListPagination, useUrlListPaging } from "./list-pagination";
import { ListEmpty, ListIcon, ListSearch } from "./list-layout";
import { CustomerAccountDetails, CustomerAccountEditor, SuspensionSwitch, formatOnlineDuration } from "./customer-account";
import { FilterField, DataTable, ListPage, type DataColumn, type TableSort } from "@xinyuzhou/admin-ui";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { defaultInviteText, inviteMessage, inviteRuleName, inviteStatusName } from "./invite-content";
import { Link, useBlocker, useNavigate, useSearch } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/shared/ui";
import { Input } from "@/components/ui/input";
import { GuardedDialog } from "@/components/shared/dialog";
import { RightDrawer } from "@/components/shared/right-drawer";
import { adminRequest, ApiError, download, object, rows, str, type Row } from "./api";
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
import { WorkPreview } from "./preview";
import { TicketConversation, type ConversationState } from "./ticket-conversation";
import { useTicketEvents, TicketRealtimeStatus } from "./ticket-events";
import { conclusionNames, stateNames, useCommand, WriteFeedback } from "./workflows/shared";
import { ExchangeCodeResult, OperationsDetail } from "./operations-detail";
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
  tickets: [["", "全部"], ["open", "待处理"], ["answered", "已回复"], ["closed", "已关闭"]],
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
    ["ready", "可结算"],
    ["pending", "待结算"],
    ["settled", "已结算"],
    ["cancelled", "已撤销"],
  ],
};
const accountFacets: Record<string, [string, readonly (readonly [string,string])[]]> = {
  product_status: ["status", statusOptions.accounts.filter(([value]) => value)],
  is_beta: ["beta", [["true","内测"],["false","普通"]]],
  registration_source: ["sources", [["xiaohongshu","小红书"],["invitation","邀请码"],["admin","后台创建"],["unknown","未填写"]]],
};
const columns: Record<string, string[]> = {
  reviews: ["account_name", "size_summary", "status", "requested_visibility", "created_at", "approved_at"],
  publications: ["account_name", "size_summary", "status", "age_rating", "revision"],
  creators: ["account_name", "statement", "status", "created_at", "approved_at"],
  reports: ["target_type", "reason", "status", "created_at", "approved_at"],
  tickets: ["account_name", "status", "is_read", "updated_at", "approved_at"],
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
    "used_data_bytes",
    "online_ms",
    "last_active_at",
  ],
  "registration-invites": ["share_text", "policy_tenant_id", "state", "used_by", "created_at", "used_at"],
};
const workflowSources: Record<string, string> = { reviews: "publication", creators: "creator", reports: "report", tickets: "support" };
function LinkedWorkOrder({ module, row, ensureTicket, locked }: { module: string; row: Row; ensureTicket: (id: string) => void; locked: boolean }) {
  const processing = !!workflowSources[module];
  const source = workflowSources[module] || (module === "publications" ? "publication" : "");
  if (!source || row.can_open_work_order === false || (!processing && !row.work_order_id)) return null;
  const caption = module === "tickets" ? "关联审核工单" : processing ? "处理审核工单" : "查看发布审核记录";
  if (module === "tickets" && !row.work_order_id) return row.can_create_work_order === true
    ? <Button size="sm" disabled={locked} onClick={() => ensureTicket(str(row.id))}>{caption}</Button> : null;
  if (!row.work_order_id || locked) return <Button size="sm" disabled>{caption}</Button>;
  return <Button size="sm" variant={processing ? "default" : "outline"} asChild><Link to="/$module" params={{ module: "work-orders" }}
    search={{ source, record: str(row.work_order_id) }}>{caption}</Link></Button>;
}
export function actions(module: string, row: Row): { label: string; enabled: boolean }[] {
  const state = str(row.review_status || row.status);
  switch (module) {
    case "catalog":
    case "activities":
      return [{ label: "编辑", enabled: true }, { label: "上架", enabled: !row.enabled }, { label: "下架", enabled: !!row.enabled }];
    case "prices":
      return [{ label: "编辑", enabled: true }];
    case "participations":
    case "withdrawals":
      return [{ label: module === "withdrawals" ? "沙箱通过" : "通过审核", enabled: state === "pending" }, { label: "驳回", enabled: state === "pending" }];
    case "publications":
      return [{ label: "下架作品", enabled: state === "published" }];
    case "earnings":
      return [{ label: "确认结算", enabled: state === "pending" }];
    case "registration-invites": {
      const editable = !row.used_by && (row.state === "active" || row.state === "paused");
      return [
        { label: "编辑内容", enabled: editable },
        { label: "暂停邀请码", enabled: editable && row.state === "active" },
        { label: "恢复邀请码", enabled: editable && row.state === "paused" },
        { label: "删除邀请码", enabled: row.state !== "deleted" },
      ];
    }
    default:
      return [];
  }
}
export function OperationsPage({ module, accountTabs }: { module: string; accountTabs?: ReactNode }) {
  const { token, profile } = useAdmin();
  const target = useAdminTarget();
  const legacy = target.version === "v0";
  const rowActions = (row: Row) => legacy ? legacyOperationActions(module, row) : actions(module, row);
  const [query, updateQuery] = useQuery();
  function setQuery(patch:Record<string,string | undefined>) {
    updateQuery(module === "accounts" && "cursor" in patch && !("page" in patch) ? {...patch,page:undefined} : patch);
  }
  const navigate = useNavigate();
  const [version, refresh] = useState(0);
  const realtime = useTicketEvents(module === "tickets", () => refresh(value => value + 1));
  const [ticketOrderId, setTicketOrderId] = useState("");
  const [conversationState, setConversationState] = useState<ConversationState>({ dirty: false, busy: false });
  const ticketCommand = useCommand(result => {
    if (result.can_open_work_order === false) {
      refresh(v => v + 1);
      toast.info("此客服工单已进入审核，当前账号无权查看。");
      return;
    }
    const id = result.work_order_id;
    if (result.can_open_work_order !== true || typeof id !== "string" || !id.trim()) {
      throw new ApiError("审核工单回执不完整，请核实原请求。", 0, "invalid_response", {}, true);
    }
    setTicketOrderId(id.trim());
  });
  useBlocker({ shouldBlockFn: () => ticketCommand.locked, enableBeforeUnload: () => ticketCommand.locked });
  useEffect(() => {
    if (!ticketOrderId || ticketCommand.locked) return;
    setTicketOrderId("");
    void navigate({ to: "/$module", params: { module: "work-orders" }, search: { source: "support", record: ticketOrderId } });
  }, [navigate, ticketOrderId, ticketCommand.locked]);
  const ensureTicket = (id: string) => ticketCommand.submit("product/tickets/" + encodeURIComponent(id) + "/ensure-review", {});
  const [data, setData] = useState<Row>({}),
    [items, setItems] = useState<Row[]>([]),
    [detail, setDetail] = useState<Row | undefined>(),
    [editAccount, setEditAccount] = useState<string>(),
    [stats, setStats] = useState<Row | undefined>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState<Row | undefined>(),
    [selected, setSelected] = useState<string[]>([]),
    [spec, setSpec] = useState<FormSpec | undefined>();
  useEffect(() => {
    // Registration invites report request failures through reportRequestError already.
    if (error && module !== "registration-invites") toast.error(error, { id: "business-list-error" });
    else toast.dismiss("business-list-error");
  }, [error, module]);
  const epoch = useRef(0),
    detailEpoch = useRef(0);
  const lastFocus = useRef<HTMLElement | null>(null);
  const [draft, setDraft] = useState({
    q: query.q || "",
    account_id: query.account_id || "",
    tenant_id: query.tenant_id || "",
  });
  const isInviteList = module === "registration-invites";
  const DetailContainer = isInviteList ? RightDrawer : GuardedDialog;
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
  const hasStatusFilter = !legacy && Boolean(operationListName(module) && statusOptions[module]);
  const statusField = module === "participations" ? "review_status" : "status";
  const selectedStatuses = legacy ? status.split(",").filter(Boolean) : query.statuses === "all" ? [] : (query.statuses ?? status).split(",").filter(Boolean);
  const selectedVisibilities = query.visibilities?.split(",").filter(Boolean) ?? [];
  function changeFilter(key: "statuses" | "visibilities", values: string[]) {
    setQuery({ [key]: values.length ? [...values].sort().join(",") : key === "statuses" ? "all" : undefined,
      ...(key === "statuses" && {status: undefined}), cursor: undefined, record: undefined });
  }
  const sortableFields=legacy ? {} : module==="accounts" ? {name:true,online_ms:true,last_active_at:true,used_data_bytes:true} : operationSortFields[module] ?? {};
  const facetOptions = legacy ? {} : operationColumnFilters[module] ?? {};
  const match=/^([a-z_]+):(asc|desc)$/.exec(query.sort || "");
  const tableSort:TableSort=match && Object.hasOwn(sortableFields,match[1]) && !Object.hasOwn(facetOptions,match[1]) && !(isInviteList && match[1] === "state") && !(hasStatusFilter && match[1] === statusField) && !(module === "reviews" && match[1] === "requested_visibility")
    ? {columnId:match[1], direction:match[2] as "asc"|"desc"} : null;
  const params = new URLSearchParams();
  for (const field of Object.keys(facetOptions)) if(query["filter_"+field]) params.set("filter_"+field,query["filter_"+field]);
  if(tableSort) params.set("sort",query.sort);
  if (hasStatusFilter && query.statuses) params.set("statuses", query.statuses);
  else if (status) params.set("status", status);
  if (module === "reviews" && query.visibilities) params.set("visibilities", query.visibilities);
  if (isInviteList && query.policy_tenant_id) params.set("policy_tenant_id", query.policy_tenant_id);
  if (query.q) params.set("q", query.q);
  if (module === "accounts" && query.sources) params.set("sources", query.sources);
  if (query.beta) params.set("beta", query.beta);
  if (query.missing) params.set("missing", query.missing);
  if (query.account_id) params.set("account_id", query.account_id);
  if (query.tenant_id) params.set("tenant_id", query.tenant_id);
  const cursorPaging = useUrlListPaging(module + "?" + params.toString(), query, setQuery);
  const numbered = !legacy && module === "accounts" && !query.cursor;
  const requestedPage = Number(query.page ?? 1);
  const accountPage = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  function goToAccountPage(page:number) {
    setQuery({page:page===1 ? undefined : String(page),cursor:undefined,record:undefined});
  }
  const paging = numbered ? {...cursorPaging, page:accountPage, hasPrevious:accountPage>1,
    previous:()=>goToAccountPage(accountPage-1), next:()=>goToAccountPage(accountPage+1),first:()=>goToAccountPage(1)} : cursorPaging;
  if(numbered) params.set("page",String(accountPage));
  if (paging.cursor) params.set("cursor", paging.cursor);
  if (!["billing", "cdk"].includes(module)) params.set("limit", String(paging.pageSize));
  const key = params.toString();
  useEffect(() => {
    setSpec(undefined);
  }, [key, query.record]);
  const listPath = legacy ? legacyOperationListPath(module, { ...query, status }, paging.cursor, paging.pageSize) :
    "product/" + (module === "cdk" ? "overview" : module) + "?" + key;
  useEffect(() => {
    setData({});
    setItems([]);
  }, [token, listPath]);
  useEffect(() => {
    const n = ++epoch.current;
    setSelected([]);
    setError("");
    if (module === "billing" && !query.account_id) return;
    setBusy(true);
    void adminRequest(token, listPath)
      .then((response) => {
        const result = legacy ? adaptLegacyOperationList(response) : response;
        if (n === epoch.current) {
          const actualPage = result.page;
          if (numbered && typeof actualPage === "number" && actualPage !== accountPage) {
            void navigate({to:".",replace:true,search:prev=>({...prev,page:actualPage===1 ? undefined : actualPage})});
            return;
          }
          setData(result);
          setItems(rows(result.items || result.prices).map(row => legacy ? legacyOperationRow(module, row) : row));
        }
      })
      .catch((e) => {
        if (n !== epoch.current) return;
        if (e.status === 401 || e.status === 403) { setData({}); setItems([]); }
        setError(e.message);
        if (module === "registration-invites") reportRequestError(e, toast.error);
      })
      .finally(() => {
        if (n === epoch.current) setBusy(false);
      });
    return () => {
      epoch.current++;
    };
  }, [token, listPath, module, version]);
  useEffect(() => {
    setDetail(undefined);
    setStats(undefined);
  }, [token, module, query.record]);
  useEffect(() => {
    const n = ++detailEpoch.current;
    if (!query.record) return;
    setError("");
    void adminRequest(
      token,
      "product/" + module + "/" + encodeURIComponent(query.record),
    )
      .then((result) => {
        if (n === detailEpoch.current) {
          setDetail(legacy ? legacyOperationRow(module, result) : result);
          if (module === "tickets")
            setItems((previous) =>
              previous.map((r) =>
                r.id === result.id ? { ...r, is_read: true } : r,
              ),
            );
        }
      })
      .catch((e) => {
        if (n === detailEpoch.current) {
          if (e.status === 401 || e.status === 403) { setDetail(undefined); setStats(undefined); }
          setError(e.message);
        }
      });
    return () => {
      detailEpoch.current++;
    };
  }, [token, module, query.record, version]);
  useEffect(() => {
    const publication =
      detail?.publication_id || (module === "publications" ? detail?.id : null);
    let active = true;
    if (!legacy && publication && profile.access !== "review_tickets")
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
  }, [token, detail, module, profile.access, legacy]);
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
    setConversationState({ dirty: false, busy: false });
    if (module === "tickets") refresh(value => value + 1);
    setDetail(undefined);
    if (query.record) setQuery({ record: undefined });
    setTimeout(() => lastFocus.current?.focus(), 0);
  }
  function act(action: string, row: Row = {}) {
    setSpec(legacy && module === "accounts" && action !== "批量停用" ? legacyWriteSpec(action === "停用账号" ? "suspend" : "activate", row) : { ...formSpec(module, action, row, selected), statusPath: listPath });
  }
  function saved(result: Row) {
    const prior = spec;
    setSpec(undefined);
    if (prior?.path === "product/accounts/create") {
      setNotice(undefined);
      toast.success("客户账号已创建");
    } else if (module === "accounts" && prior?.method === "DELETE") {
      setNotice(undefined);
      toast.success("客户账号已删除");
      if (query.cursor && items.length === 1) setQuery({cursor: undefined, record: undefined});
      else if (numbered && accountPage>1 && items.length===1) goToAccountPage(accountPage-1);
    } else if (module === "registration-invites") {
      setNotice(result.items ? result : undefined);
      if (!result.items) toast.success(prior?.method === "DELETE" ? "邀请码已删除" : "邀请码已更新");
      if (result.items && query.cursor) setQuery({ cursor: undefined, record: undefined });
    } else if (module === "cdk" || result.results || result.items || result.code) {
      setNotice(result);
    } else {
      setNotice(undefined);
      toast.success(result.status ? `操作已保存 · ${display(result.status)}` : "操作已保存");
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
      const p = new URLSearchParams(legacy ? legacyOperationListPath("accounts", { ...query, status }, "", paging.pageSize).split("?")[1] : key);
      p.delete("cursor");
      p.delete("page");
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
  const isList = !["billing", "cdk"].includes(module);
  const operationName = operationListName(module);
  const primaryLinkClass = "h-8 justify-start px-0 text-start";
  const filteredAccounts = Boolean(query.sources || query.q || status || query.beta || query.missing || query.cursor || (numbered && accountPage>1));
  const hasPageActions = !legacy && (!!workflowSources[module] || ["catalog", "activities", "prices", "cdk"].includes(module));
  const inviteCreationActions = !legacy && isInviteList && <>
    <Button variant="outline" disabled={inviteCreationDisabled} onClick={() => act("添加邀请码", data)}>添加邀请码</Button>
    <Button disabled={inviteCreationDisabled} onClick={() => act("批量生成", data)}>批量生成</Button>
  </>;
  const pageActions = <>
    {workflowSources[module] && <Button variant="outline" asChild>
      <Link to="/$module" params={{ module: "work-orders" }} search={{ source: workflowSources[module] }}>查看审核工单</Link>
    </Button>}
    {module === "accounts" && <>
      <Button variant="outline" disabled={busy || !!error} onClick={() => void exportAccounts()}>导出 CSV</Button>
      {!legacy && <Button disabled={busy || !!error} onClick={() => act("创建账号")}><ListIcon name="plus" />创建账号</Button>}
      <Button variant="outline" disabled={busy || !selected.length} onClick={() => act("批量停用")}>
        {selected.length ? "停用选中账号（" + selected.length + "）" : "停用选中账号"}
      </Button>
    </>}
    {["catalog", "activities", "prices"].includes(module) && <Button onClick={() => act("新建")}>新建</Button>}
    {module === "cdk" && <Button onClick={() => act("生成兑换码")}>生成兑换码</Button>}
  </>;
  const tableActions = <>
    {(module === "accounts" || hasPageActions) && pageActions}
    {inviteCreationActions}
  </>;
  const tableColumns: DataColumn<Row>[] = [];
  if (module === "accounts") tableColumns.push({
    id: "select", kind: "selection", fixed: true, label: "选择", headerClassName: "w-12",
    header: <PageSelectionCheckbox label="选择本页可停用账号" selected={selected} onChange={setSelected}
      ids={items.filter(row => row.product_status === "active").map(row => str(row.id))} disabled={busy} />,
    cell: row => <Checkbox  aria-label={"选择 " + title(row)}
      checked={selected.includes(str(row.id))}
      disabled={busy || row.product_status !== "active" || (!selected.includes(str(row.id)) && selected.length >= 200)}
      onCheckedChange={event => setSelected(ids => (event === true) ? [...ids, str(row.id)] : ids.filter(id => id !== row.id))} />,
  });
  tableColumns.push({
    id: "name", sortable: Object.hasOwn(sortableFields,"name"), header: isInviteList ? "邀请码" : module === "accounts" ? "账号" : operationPrimaryColumn(module) || "名称",
    headerClassName: module === "accounts" ? "w-44" : operationName ? "min-w-40" : undefined,
    cellClassName: operationName ? "min-w-40" : undefined,
    cell: row => {
      const name = <TableText interactive className={module === "accounts" ? "max-w-40" : undefined}>{title(row) || "详情"}</TableText>;
      if (module !== "tickets" && workflowSources[module] && row.work_order_id && row.can_open_work_order !== false) return <Button variant="link" className={primaryLinkClass} asChild>
        <Link to="/$module" params={{ module: "work-orders" }} search={{ source: workflowSources[module], record: str(row.work_order_id) }}>{name}</Link>
      </Button>;
      return <Button variant="link" className={primaryLinkClass} disabled={ticketCommand.locked}
        onClick={() => open(row)}>{name}</Button>;
    },
  });
  for (const field of columns[module] || []) {
    if (legacy && (field === "size_summary" || module === "accounts" && ["is_beta", "used_data_bytes"].includes(field))) continue;
    if (["reviews","publications"].includes(module) && field === "size_summary") {
      for (const [id, name] of [
        ["total_known_bytes", "总大小"], ["structured_bytes", "正文大小"], ["referenced_asset_bytes", "附件大小"],
      ] as const) {
        tableColumns.push({
          id, label: name, sortable:!legacy,
          header: name, headerAccessory: id === "total_known_bytes" ? <MetricHelp label={name} description={metricDescriptions["内容大小"]} /> : undefined,
          align: "end",
          cell: row => {
            const size = object(row.size_summary);
            if (size.total_known_bytes == null) return "待统计";
            const partial = size.completeness === "partial" && id !== "structured_bytes";
            return <span title={String(size[id]) + " 字节"}>
              {partial && "≥ "}{formatBytes(size[id])}
              {id === "referenced_asset_bytes" && <span className="block text-xs text-muted-foreground">
                {String(size.distinct_asset_count)} 个附件{partial && ` · ${size.unknown_asset_count} 个大小未知`}
              </span>}
            </span>;
          },
        });
      }
      continue;
    }
    if (field === "used_data_bytes") {
      const label = "已用数据大小";
      tableColumns.push({
        id: field, label, header: label, sortable: Object.hasOwn(sortableFields,field),
        headerAccessory: <MetricHelp label={label} />,
        align: "end",
        cell: row => row[field] == null ? "待统计" : <span title={String(row[field]) + " 字节"}>{formatBytes(row[field])}</span>,
      });
      continue;
    }
    const accountFacet = !legacy && module === "accounts" && accountFacets[field];
    const filter = facetOptions[field] ? {
      options:facetOptions[field], values:query["filter_"+field]?.split(",") ?? [],
      onChange:(values:string[]) => setQuery({["filter_"+field]:values.join(",") || undefined,cursor:undefined,record:undefined}),
    } : isInviteList && field === "state" ? {
      options: statusOptions[module].filter(([key]) => key), values: status.split(",").filter(Boolean),
      onChange: (values:string[]) => setQuery({status:values.join(",") || undefined,cursor:undefined,record:undefined}),
    } : accountFacet ? {
      options: accountFacet[1], values: query[accountFacet[0]]?.split(",").filter(Boolean) ?? [],
      onChange: (values:string[]) => setQuery({[accountFacet[0]]:values.join(",") || undefined, cursor:undefined,record:undefined}),
    } : hasStatusFilter && field === statusField ? {
      options: statusOptions[module].filter(([value]) => value), values: selectedStatuses,
      onChange: (next: string[]) => changeFilter("statuses", next),
    } : !legacy && module === "reviews" && field === "requested_visibility" ? {
      options: [["public", "公开"], ["unlisted", "链接可见"]] as const, values: selectedVisibilities,
      onChange: (next: string[]) => changeFilter("visibilities", next),
    } : undefined;
    const numeric = isOperationNumber(field);
    const fieldLabel = legacy && legacyOperationAmounts.has(field) ? label(field).replace("（积分）", "") + "（旧单位）" : field === "size_summary" ? "内容大小" : field === "online_ms" ? "累计在线"
      : field === "is_beta" ? "内测资格" : module === "accounts" && field === "product_status" ? "停用账号" : label(field);
    tableColumns.push({
      id: field, label: fieldLabel, filter,
      defaultWidth: field === "last_active_at" ? 176 : field === "online_ms" ? 128 : undefined,
      sortable: !filter && Object.hasOwn(sortableFields,field),
      header: field === "size_summary" ? <MetricLabel label={fieldLabel} /> : fieldLabel,
      headerAccessory: field === "online_ms" ? <MetricHelp label={fieldLabel} /> : undefined,
      align: numeric ? "end" : "start",
      cell: row => {
        if (field === "size_summary") return <ContentSize value={row[field]} />;
        if (module === "accounts" && field === "product_status") return <SuspensionSwitch row={row}
          onChange={() => act(row.product_status === "active" ? "停用账号" : "启用账号", row)} />;
        if (module === "accounts" && (field === "xiaohongshu_id" || field === "registration_source")) {
          return <TableText className={field === "xiaohongshu_id" ? "max-w-28" : "max-w-20"}>{display(row[field], field)}</TableText>;
        }
        if (isInviteList && field === "state") return <Badge>{inviteStatusName(row)}</Badge>;
        if (field === "status" || field === "review_status") {
          const text = display(row[field], field);
          const option = statusOptions[module]?.find(([key]) => key && key === row[field]);
          return <Badge>{text === str(row[field]) && option ? option[1] : text}</Badge>;
        }
        if ((field === "enabled" || field === "is_read") && typeof row[field] === "boolean") {
          const labels = field === "enabled" ? ["已停用", "已启用"] : ["未读", "已读"];
          return <Badge>{labels[Number(row[field])]}</Badge>;
        }
        if (field === "online_ms" && typeof row[field] === "number") return formatOnlineDuration(row[field]);
        return legacy && legacyOperationAmounts.has(field) ? str(row[field]) || "—" : facetOptions[field]?.find(([value])=>value===str(row[field]))?.[1] ?? display(row[field], field);
      },
    });
  }
  tableColumns.push({
    id: "actions", fixed: true, header: "操作",
    cell: row => <div className="inline-flex items-center gap-3">
        <LinkedWorkOrder module={module} row={row} ensureTicket={ensureTicket} locked={ticketCommand.locked} />
        {workflowSources[module] && <Button size="sm" variant="outline" onClick={() => open(row)}>{module === "reviews" ? "查看快照" : module === "tickets" ? "查看对话" : "查看详情"}</Button>}
        {module === "registration-invites" && <InviteCopy row={row} disabled={row.state !== "active" || !!row.used_by} />}
        {module === "accounts" && !legacy ? <>
          <Button size="sm" variant="link" className="px-0" disabled={row.product_status === "deactivated"} onClick={() => setEditAccount(str(row.id))}>编辑</Button>
          <Button size="sm" variant="link" className="px-0 text-destructive" onClick={() => act("删除客户账号", row)}>删除</Button>
        </> : module === "registration-invites" ? <DropdownMenu>
          <DropdownMenuTrigger asChild><Button size="sm" variant="outline" aria-label={title(row) + "的操作"}>操作</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => open(row)}>查看详情</DropdownMenuItem>
            {actions(module, row).map(({ label: action, enabled }) => <DropdownMenuItem key={action} disabled={!enabled}
              variant={action === "停用账号" || action === "删除邀请码" ? "destructive" : "default"}
              onSelect={() => act(action, row)}>{action}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu> : rowActions(row).map(({ label: action, enabled }) => (
          <Button
            key={action}
            disabled={!enabled}
            size="sm"
            variant="outline"
            onClick={() => act(action, row)}
          >
            {action}
          </Button>
        ))}
      </div>,
  });

  const columnPrefs = useTableColumns("business", module, tableColumns);
  const filters = operationName ? <OperationsToolbar module={module} options={legacy && !legacyStatusModules.has(module) ? undefined : legacy && module === "earnings" ? statusOptions[module]?.filter(([value]) => value !== "ready") : statusOptions[module]} statuses={selectedStatuses}
        changeStatus={value => setQuery({ statuses: undefined, status: value, cursor: undefined, record: undefined })}
        search={draft.q} appliedSearch={query.q || ""} changeSearch={q => setDraft({ ...draft, q })}
        submitSearch={q => setQuery({ ...draft, q, cursor: undefined, record: undefined })}
        actions={tableActions} refresh={refreshPage} busy={busy} /> : <ListToolbar embedded={isList} actions={tableActions} refresh={refreshPage} loading={busy}>
        {(statusOptions[module] || module === "billing") && <form
        className={filterFields}
        onSubmit={(e) => {
          e.preventDefault();
          if (isInviteList) setQuery({ q: draft.q.trim() || undefined, cursor: undefined, record: undefined });
          else setQuery({ ...draft, cursor: undefined, record: undefined });
        }}
      >
        {isInviteList && <ListSearch value={draft.q} onChange={q => setDraft({ ...draft, q })} placeholder="搜索邀请码、邀请文案或使用者…" />}
        {module === "accounts" && <ListSearch value={draft.q} onChange={q => setDraft({ ...draft, q })} placeholder="搜索名称或账号 ID…" />}
        {(module !== "accounts" || legacy) && !isInviteList && statusOptions[module] && (
          <Choice
            inline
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
          <FilterField label="账号 ID">
            <Input
              value={draft.account_id}
              onChange={(e) =>
                setDraft({ ...draft, account_id: e.target.value })
              }
            />
          </FilterField>
        )}
        {module === "billing" && <Button variant="outline">查询</Button>}
      </form>}
      </ListToolbar>;
  const pagination = isList && <ListPagination page={paging.page} pageSize={paging.pageSize}
        onPageChange={numbered ? goToAccountPage : paging.goToPage} lastVisitedPage={numbered ? undefined : paging.lastVisitedPage} onPageSizeChange={paging.setPageSize} onPrevious={paging.previous} onFirst={paging.first}
        hasPrevious={paging.hasPrevious} hasNext={numbered && typeof data.total==="number" ? accountPage * paging.pageSize < data.total : !!data.next_cursor} onNext={() => paging.next(str(data.next_cursor))}
        total={data.total != null ? Number(data.total) : undefined} count={Array.isArray(data.items) ? items.length : undefined}
        summary={module === "accounts" && data.online != null ? `在线 ${str(data.online)}` : undefined} loading={busy} />;
  const content = <>
      {legacy && ["catalog", "activities", "participations", "earnings", "withdrawals"].includes(module) &&
        <p role="note" className="rounded-md border bg-muted/30 p-3 text-sm">{module === "withdrawals" ? "沙箱记录，不代表真实付款；金额沿用旧服务单位。" : "金额沿用旧服务单位。"}</p>}
      {module === "registration-invites" && !busy && !error && Array.isArray(data.policies) && !invitePolicies.length &&
        <p className="text-sm text-muted-foreground">暂无可选的邀请规则。请先在<Link to="/$module" params={{ module: "invite-policy" }} search={{}} className="mx-1 underline">邀请规则</Link>中启用规则。</p>}
      {module === "tickets" && !query.record && <WriteFeedback command={ticketCommand} />}
      {busy && !Object.keys(data).length && <DeferredLoading><p role="status">正在读取…</p></DeferredLoading>}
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
      {module === "cdk" && (notice || (!busy && !error)) && <ExchangeCodeResult result={notice}
        onDismiss={() => setNotice(undefined)} onCopyError={() => setError("复制失败，请手动复制")} />}
      {notice && module !== "registration-invites" && module !== "cdk" && (
        <Panel title="操作结果">
          <DataView data={notice} />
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
      {["reviews","publications"].includes(module) && data.size_summary && <p className="rounded-md bg-muted/45 px-3 py-2 text-xs text-muted-foreground tabular-nums">
        本页 {String(object(data.size_summary).item_count)} 项 · 正文 {formatBytes(object(data.size_summary).structured_bytes)} ·
        已知附件（本页去重）{formatBytes(object(data.size_summary).referenced_asset_bytes)}
        {Number(object(data.size_summary).unknown_reference_count)>0 && " · 部分附件大小未知"}
      </p>}
      {isList && <DataTable columnEditor={columnPrefs.editor} sorting={Object.keys(sortableFields).length ? { value: tableSort, onChange: next => setQuery({
        sort: next ? next.columnId + ":" + next.direction : undefined, cursor: undefined, record: undefined,
      }) } : undefined} rowOffset={paging.page === undefined ? undefined : (paging.page - 1) * paging.pageSize} columns={columnPrefs.visibleColumns} sizing={columnPrefs.sizing} rows={items} rowKey={(row, i) => str(row.id || row.model) || i}
        className={operationName ? (["reviews", "publications", "activities"].includes(module) ? "min-w-[58rem]" : "min-w-[45rem]") : undefined}
        empty={!busy && !error && (module === "accounts" ? Array.isArray(data.items) && <ListEmpty
            icon={<ListIcon name={filteredAccounts ? "search" : "user"} large />}
            title={filteredAccounts ? "没有符合条件的账号" : "还没有客户账号"}
            description={filteredAccounts ? "试试其他名称或调整筛选条件。" : "创建账号后，可在这里管理状态与内测资格。"}
            action={filteredAccounts
              ? <Button variant="outline" onClick={() => {
                  setDraft({ q: "", account_id: "", tenant_id: "" });
                  setQuery({ q: undefined, status: undefined, beta: undefined, sources: undefined, missing: undefined, cursor: undefined, account_id: undefined, tenant_id: undefined, record: undefined });
                }}>重置筛选</Button>
              : <Button variant="outline" onClick={() => act("创建账号")}><ListIcon name="plus" />创建账号</Button>} />
          : <p className={operationName ? "grid h-24 place-items-center text-sm text-muted-foreground" : "p-2 text-sm"}>
              {isInviteList && inviteFiltered ? "没有符合条件的邀请码" : "暂无记录"}
            </p>)} />}
    </>;
  const inviteActions = isInviteList && detail ? actions(module, detail) : [];
  function inviteButton(shortLabel: string, suffix: string, variant: "ghost" | "outline" | "default", className?: string) {
    const action = inviteActions.find(item => item.label === shortLabel + suffix);
    return detail && action && <Button variant={variant} className={className} disabled={!action.enabled}
      onClick={() => act(action.label, detail)}>{shortLabel}<span className="sr-only">{suffix}</span></Button>;
  }
  return (
    <>
      {module === "billing" ? <>{filters}{content}</> : <ListPage
        tabs={accountTabs}
        filters={filters} pagination={pagination}>
        {module === "tickets" && <TicketRealtimeStatus status={realtime} />}
        {content}
      </ListPage>}
      {(detail || query.record) && (
        <DetailContainer
          busy={ticketCommand.locked || (module === "tickets" && conversationState.busy)}
          dirty={module === "tickets" && conversationState.dirty}
          wide={!isInviteList}
          title={isInviteList ? "邀请码详情" : module === "accounts" ? "客户账号详情" : detail ? title(detail) : "读取详情"}
          onClose={closeDetail}
          footerStart={inviteButton("删除", "邀请码", "ghost", "text-destructive hover:text-destructive min-[480px]:me-auto")}
          footer={isInviteList ? detail && (
            <div className="col-span-full grid grid-cols-3 gap-2 min-[480px]:flex">
              {inviteButton("暂停", "邀请码", "outline")}
              {inviteButton("恢复", "邀请码", "outline")}
              {inviteButton("编辑", "内容", "default")}
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {detail && legacy && <LegacyWriteActions module={module} row={detail} profile={profile} onSaved={() => { closeDetail(); refresh(value => value + 1); }} />}
              {detail && <LinkedWorkOrder module={module} row={detail} ensureTicket={ensureTicket} locked={ticketCommand.locked || conversationState.busy || conversationState.dirty} />}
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
                rowActions(detail).map(({ label: a, enabled }) => (
                  <Button key={a} disabled={!enabled} onClick={() => act(a, detail)}>
                    {a}
                  </Button>
                ))}
            </div>
          )}
        >
          {!detail ? (
            error ? (
              <Button variant="outline" onClick={() => refresh((v) => v + 1)}>
                重试
              </Button>
            ) : (
              <DeferredLoading><p>正在读取详情…</p></DeferredLoading>
            )
          ) : (
            <>
              {["reviews", "publications"].includes(module) ? (
                <div className="grid min-w-0 gap-3">
                  {module === "reviews" && <dl className="grid grid-cols-[7rem_1fr] gap-2 rounded-lg border bg-muted/30 p-3 text-sm"><dt className="font-medium">通过时间</dt><dd>{display(detail.approved_at, "approved_at")}</dd></dl>}
                  {!legacy && <section className="grid gap-2 rounded-lg border bg-muted/30 p-3 sm:grid-cols-[7rem_1fr]">
                    <h3 className="text-sm font-medium"><MetricLabel label="内容大小" /></h3>
                    <ContentSize value={detail.size_summary} detail />
                  </section>}
                  <WorkPreview row={detail} module={module} />
                </div>
              ) : (
                module === "accounts" ? <CustomerAccountDetails row={detail} legacy={legacy} /> : isInviteList ? <InviteDetails row={detail} /> : <OperationsDetail module={module} row={detail} legacy={legacy} />
              )}
              {stats && (
                <Panel title="作品统计">
                  <DataView data={stats} metricHelp={{
                    conversation_turns: "与该作品关联的所有会话中，当前保留的有效用户发言总数，每条算一轮。",
                    likes: metricDescriptions["点赞"], collections: metricDescriptions["收藏"],
                    heat: "将该作品累计点赞数和阅读次数相加，每次计 100 分，再加作品的基础热度，乘以当前生效的推流倍率。此处展示发布作品的推荐热度。",
                  }} />
                </Panel>
              )}
              {module === "tickets" && <>
                <WriteFeedback command={ticketCommand} />
                {detail.work_order_state && <section aria-label="关联审核" className="grid gap-1 rounded-md border px-3 py-2 text-sm">
                  <h3 className="font-medium">关联审核</h3>
                  <p>{stateNames[str(detail.work_order_state)] || str(detail.work_order_state)} · {conclusionNames[str(detail.work_order_conclusion)] || "尚无结论"}</p>
                  {detail.work_order_reason && <p className="whitespace-pre-wrap break-words">处理意见：{str(detail.work_order_reason)}</p>}
                </section>}
                <TicketConversation key={str(detail.id)} ticket={detail} onStateChange={setConversationState} onUpdate={setDetail} />
              </>}
              {module === "accounts" && detail.next_day && (
                <Button onClick={() => void moreDetail()}>
                  更早的活跃记录
                </Button>
              )}
            </>
          )}
        </DetailContainer>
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
function InviteDetails({ row }: { row: Row }) {
  return <div className="grid min-w-0 gap-4">
    <section className="min-w-0 rounded-lg border bg-muted/30 p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">邀请码</h3>
        <Badge>{inviteStatusName(row)}</Badge>
        <div className="ms-auto"><InviteCopy row={row} disabled={row.state !== "active" || !!row.used_by} /></div>
      </div>
      <code className="block wrap-anywhere font-mono text-base font-semibold tracking-wide">{str(row.code)}</code>
      <p className="mt-2 whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-muted-foreground">{str(row.share_text ?? defaultInviteText)}</p>
    </section>
    <InviteFields row={row} fields={["policy_tenant_id", "created_at", ...(row.used_by || row.used_at ? ["used_by", "used_at"] : [])]} />
    <section className="space-y-3 border-t pt-3">
      <h3 className="text-sm font-medium">记录信息</h3>
      <InviteFields row={row} fields={["id", "revision"]} />
    </section>
  </div>;
}

function InviteFields({ row, fields }: { row: Row; fields: string[] }) {
  return <dl className="grid min-w-0 gap-x-5 gap-y-3 text-sm min-[480px]:grid-cols-2">
    {fields.map(key => (
      <div key={key} className="grid min-w-0 grid-cols-[5rem_minmax(0,1fr)] items-baseline min-[480px]:block">
        <dt className="text-xs text-muted-foreground">{label(key)}</dt>
        <dd className="wrap-anywhere min-[480px]:mt-0.5">{display(row[key], key)}</dd>
      </div>
    ))}
  </dl>;
}

function InviteCopy({ row, disabled = false }: { row: Row; disabled?: boolean }) {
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
  return <Button size="sm" variant="outline" disabled={disabled} onClick={() => void copy()}>一键复制</Button>;
}
