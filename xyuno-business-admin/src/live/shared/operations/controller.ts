import { GuardedDialog } from "@/components/shared/dialog";
import { RightDrawer } from "@/components/shared/right-drawer";
import { type TableSort } from "@xinyuzhou/admin-ui";
import { operationColumnFilters,operationSortFields } from '@xinyuzhou/contracts/operation-sort';
import { useEffect,useRef,useState } from "react";
import { toast } from "sonner";
import { useAdmin } from "../../auth/session";
import { legacyWriteSpec } from "../../compat/v0/legacy-write-actions";
import { legacyOperationActions,legacyOperationListPath,legacyOperationRow,linkLegacyReviews } from "../../compat/v0/shared-operations";
import { customerQueryPatch,getCustomerPaging,readCustomerExport,readEarlierCustomerDays } from "../../domains/accounts/controller";
import { useContentOperations,workflowSources } from "../../domains/content/controller";
import { useTicketOperations } from "../../domains/support/controller";
import { adminRequest,download,object,rows,str,type Row } from "../../infra/api";
import { useQuery } from "../../infra/query";
import { getTargetEpoch, useAdminTarget } from "../../infra/target";
import { display } from "../display";
import { useUrlListPaging } from "../lists/list-pagination";
import { operationActions,operationDefinitions } from "./config";
import { formSpec,type FormSpec } from "./forms";
import { operationListName } from "./list";
import { useOperationList } from "./list-resource";

const statusOptions = Object.fromEntries(Object.entries(operationDefinitions).filter(([, definition]) => definition.statuses)
  .map(([module, definition]) => [module, definition.statuses!])) as Record<string, [string, string][]>;
export const actions = operationActions;
export function useOperationsController(module: string) {
  const { token, profile } = useAdmin();
  const target = useAdminTarget();
  const legacy = target.version === "v0";
  const rowActions = (row: Row) => legacy ? legacyOperationActions(module, row) : actions(module, row);
  const [query, updateQuery] = useQuery();
  function setQuery(patch:Record<string,string | undefined>) {
    updateQuery(module === "accounts" ? customerQueryPatch(patch) : patch);
  }
  const [version, refresh] = useState(0);
  const { realtime, conversationState, setConversationState, ticketCommand, ensureTicket } =
    useTicketOperations(module === "tickets", () => refresh(value => value + 1));
  const [detail, setDetail] = useState<Row | undefined>(),
    [editAccount, setEditAccount] = useState<string>(),
    [notice, setNotice] = useState<Row | undefined>(),
    [selected, setSelected] = useState<string[]>([]),
    [spec, setSpec] = useState<FormSpec | undefined>();
  const detailEpoch = useRef(0);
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
  const { numbered, accountPage, goToAccountPage, paging } = getCustomerPaging(module === "accounts", legacy, query, setQuery, cursorPaging);
  if(numbered) params.set("page",String(accountPage));
  if (paging.cursor) params.set("cursor", paging.cursor);
  if (!["billing", "cdk"].includes(module)) params.set("limit", String(paging.pageSize));
  const key = params.toString();
  useEffect(() => {
    setSpec(undefined);
  }, [key, query.record]);
  const listPath = legacy ? legacyOperationListPath(module, { ...query, status }, paging.cursor, paging.pageSize) :
    "product/" + (module === "cdk" ? "overview" : module) + "?" + key;
  const { data, setData, items, setItems, busy, setBusy, error, setError, denied, epoch } = useOperationList({
    token, module, listPath, legacy, version, numbered, accountPage, accountId: query.account_id,
    onReload: () => { if (!(legacy && module === "accounts")) setSelected([]); },
  });
  const selectionScope = legacy && module === "accounts"
    ? JSON.stringify([target.id, getTargetEpoch(), token, module, query.q || "", status, query.missing || ""])
    : "";
  useEffect(() => { setSelected([]); }, [selectionScope]);
  useEffect(() => {
    // Registration invites report request failures through reportRequestError already.
    if (error && module !== "registration-invites") toast.error(error, { id: "business-list-error" });
    else toast.dismiss("business-list-error");
  }, [error, module]);
  useEffect(() => {
    setDetail(undefined);
  }, [token, module, query.record]);
  useEffect(() => {
    const n = ++detailEpoch.current;
    if (!query.record) return;
    setError("");
    void adminRequest(
      token,
      "product/" + module + "/" + encodeURIComponent(query.record) + (!legacy && module === "publications" ? "?statuses=published,withdrawn" : ""),
    )
      .then(async (result) => {
        if (legacy && module === "reviews") [result] = await linkLegacyReviews(token, [result]);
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
          if (e.status === 401 || e.status === 403) { setDetail(undefined); }
          setError(e.message);
        }
      });
    return () => {
      detailEpoch.current++;
    };
  }, [token, module, query.record, version]);
  useEffect(
    () =>
      setDraft({
        q: query.q || "",
        account_id: query.account_id || "",
        tenant_id: query.tenant_id || "",
      }),
    [query.q, query.account_id, query.tenant_id],
  );
  const { stats, move } = useContentOperations({ module, legacy, detail, items, spec, record: query.record, setQuery, setError });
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
    if (legacy && module === "accounts" && action === "批量停用") {
      const ids = [...selected];
      if (!ids.length || ids.length > 200) { toast.error("请选择 1 至 200 个账号，单次最多停用 200 个。"); return; }
      setSpec({ ...formSpec(module, action, row, ids), confirm: true, statusPath: listPath,
        description: `将停用选中的 ${ids.length} 个账号。停用后无法登录，同一个小红书号也不能再注册。请核对停用原因并确认执行。` });
      return;
    }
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
      const result = await readCustomerExport(token, legacy, query, status, key, paging.pageSize);
      if (n === epoch.current) download(result.filename, result.csv, "text/csv;charset=utf-8");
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
      const result = await readEarlierCustomerDays(token, detail);
      if (n === detailEpoch.current) setDetail(result);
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
  const hasPageActions = legacy ? ["catalog", "activities"].includes(module) : (!!workflowSources[module] || ["catalog", "activities", "prices", "cdk"].includes(module));
  return { module, query, setQuery, token, profile, legacy, rowActions, refresh, realtime, conversationState, setConversationState, ticketCommand, ensureTicket, detail, setDetail, editAccount, setEditAccount, notice, setNotice, selected, setSelected, spec, setSpec, draft, setDraft, isInviteList, DetailContainer, status, hasStatusFilter, statusField, selectedStatuses, selectedVisibilities, changeFilter, sortableFields, facetOptions, tableSort, numbered, accountPage, goToAccountPage, paging, data, setData, items, setItems, busy, setBusy, error, setError, denied, epoch, stats, move, open, closeDetail, act, saved, exportAccounts, moreDetail, moreBilling, refreshPage, invitePolicies, policyIds, inviteFiltered, inviteCreationDisabled, isList, operationName, primaryLinkClass, filteredAccounts, hasPageActions, actions, statusOptions };
}
export type OperationsState = ReturnType<typeof useOperationsController>;
