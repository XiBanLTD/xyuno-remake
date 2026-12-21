import { getActiveTarget } from "../../infra/target";
import { RequestNotification } from "../../shared/lists/request-notification";
import { useTableColumns } from "@/lib/table-columns";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { sortParam, sortableColumns } from "./billing-sort";
import { TableText } from "@/components/ui/table";
import { MetricHelp, MetricLabel } from "../../shared/metrics/metric-help";
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { defaultTablePageSize, FilterField, DataTable, ListPage, type TableSort, type DataColumn } from "@xinyuzhou/admin-ui";
import { apiPath, object, rows, str, type Row } from "../../infra/api";
import { states, channels, ledgerKinds, channelName, credits, Facts, Status } from "./billing-display";
import { useResourceRead } from "../../infra/resource";
import { BillingTabs } from "./billing-tabs";
import { Card, CardHeader, CardTitle, CardAction, CardContent } from "@/components/ui/card";
import { display } from "../../shared/display";
import { ListEmpty } from "../../shared/lists/list-layout";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { useQuery } from "../../infra/query";
import { ListPagination, parseUrlSort, urlSort, useUrlListPaging } from "../../shared/lists/list-pagination";

const initialPageSize = defaultTablePageSize;

export function BillingWalletPage() {
  const [query, setQuery] = useQuery();
  const [account, setAccount] = useState(query.account_id || "");
  useEffect(() => setAccount(query.account_id || ""), [query.account_id]);
  const v1 = getActiveTarget().version === "v1";
  const usageLinked = v1 && !!query.from_usage_id && !query.work_order_id;
  const linked = v1 && !!query.work_order_id && !query.from_usage_id;
  const located = v1 && !!query.ledger_entry_id;
  const params = new URLSearchParams({ account_id: query.account_id || "", limit: String(initialPageSize) });
  if (located) params.set("ledger_entry_id", query.ledger_entry_id);
  const path = query.account_id ? apiPath("product/billing", params) : "";
  const { data, loading, error, refresh } = useResourceRead(path, true);
  const orderRead = useResourceRead(linked && located ? "product/work-orders/" + encodeURIComponent(query.work_order_id) : "");
  const usageRead = useResourceRead(usageLinked && located ? "product/billing/request?usage_id=" + encodeURIComponent(query.from_usage_id) : "");
  const usage = usageRead.data;
  const order = orderRead.data, receipt = object(order?.result);
  const wallet = object(data?.wallet), owner = object(data?.account);
  const targetMatches = data && str(owner.id) === query.account_id && (!query.tenant_id || str(owner.tenant_id) === query.tenant_id);
  const receiptMatches = order && order.source === "credit_grant" && order.state === "completed" && order.conclusion === "approved" &&
    str(order.id) === query.work_order_id && str(order.account_id) === query.account_id && str(order.tenant_id) === str(owner.tenant_id) &&
    str(receipt.order_id) === query.work_order_id && str(receipt.account_id) === query.account_id && str(receipt.tenant_id) === str(owner.tenant_id) &&
    str(receipt.billing_user_id) === str(owner.upstream_user_id) && str(receipt.entry_id) === query.ledger_entry_id && receipt.amount_microcredits != null;
  const entry = targetMatches && receiptMatches && rows(object(data?.ledger).items).find(row =>
    str(row.id) === query.ledger_entry_id && str(row.tenant_id) === str(owner.tenant_id) && str(row.user_id) === str(owner.upstream_user_id) &&
    str(row.operation_id) === "adjust:admin-credit-order:" + query.work_order_id && str(object(row.metadata).account_id) === query.account_id &&
    str(object(row.metadata).order_id) === query.work_order_id && str(row.amount) === str(receipt.amount_microcredits));
  const usageEntry = targetMatches && usage && str(usage.id) === query.from_usage_id &&
    str(usage.account_id) === query.account_id && str(usage.tenant_id) === str(owner.tenant_id) &&
    str(usage.user_id) === str(owner.upstream_user_id) && rows(usage.ledger).find(row =>
      str(row.id) === query.ledger_entry_id && rows(object(data?.ledger).items).some(actual =>
        str(actual.id) === str(row.id) && str(actual.tenant_id) === str(usage.tenant_id) &&
        str(actual.user_id) === str(usage.user_id) && ["kind", "amount", "held_change"].every(key =>
          row[key] != null && actual[key] != null && str(row[key]) === str(actual[key]))));
  const verifiedEntry = usageLinked ? usageEntry : linked ? entry : undefined;
  const refreshWallet = () => { refresh(); if (linked && located) orderRead.refresh(); if (usageLinked && located) usageRead.refresh(); };
  const clearLocation = () => setQuery({ledger_entry_id:undefined, ...walletListReset});
  return (
    <section className="grid min-w-0 grid-cols-1 gap-5">
      {(linked || usageLinked || located) && <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border p-3 text-sm">
        {usageLinked && (
          <Button asChild variant="link" size="sm" className="h-auto whitespace-normal p-0">
            <Link to="/$module" params={{module:"billing"}} search={{
              ...query,
              view: query.usage_view || undefined,
              account_id: query.from_wallet === "1" || query.usage_view === "wallet" ? query.account_id : undefined,
              usage_id: query.from_usage_id,
              from_usage_id: undefined,
              ledger_entry_id: undefined,
              usage_view: undefined,
            }}>返回单次调用账单</Link>
          </Button>
        )}
        {linked && <Button asChild variant="link" size="sm" className="h-auto p-0"><Link to="/$module" params={{module:"work-orders"}} search={{source:"credit_grant",record:query.work_order_id}}>返回积分申请工单</Link></Button>}
        {located && <><Button variant="outline" size="sm" onClick={clearLocation}>查看全部流水</Button>
          <p role="status" className="min-w-0 basis-full break-words">{loading || orderRead.loading || usageRead.loading ? "正在核实目标钱包与流水…"
            : error || orderRead.error || usageRead.error ? "读取失败，暂不能核实流水。"
            : verifiedEntry ? <>已核实目标钱包对应流水：<strong className="break-all font-medium">{query.ledger_entry_id}</strong><span className="mx-2 text-muted-foreground">·</span><strong className="font-medium tabular-nums">{usageLinked && Number(verifiedEntry.amount) === 0 ? <>预留变动 {credits(verifiedEntry.held_change)}</> : credits(verifiedEntry.amount)} 积分</strong></>
            : usageLinked ? "未核实对应调用流水，请返回账单核对或刷新。" : "尚未核实对应入账流水，请返回来源记录核对或刷新。"}</p></>}
      </div>}
      <ListPage
        tabs={<BillingTabs wallet />}
        filters={<ListToolbar embedded loading={loading || !path} refresh={refreshWallet}>
          <form
            className="flex min-w-0 flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const id = account.trim();
              if (id === query.account_id) refreshWallet();
              else setQuery({ ...walletListReset, account_id: id, view: "wallet", ledger_entry_id:undefined, work_order_id:undefined, from_usage_id:undefined, from_wallet:undefined, usage_view:undefined, usage_id:undefined, tenant_id:undefined });
            }}
          >
            <FilterField label="账号 ID">
              <Input
                required
                value={account}
                onChange={(e) => setAccount(e.target.value)}
                placeholder="输入账号 ID"
              />
            </FilterField>
            <Button size="sm" disabled={!account.trim()}>查询钱包</Button>
          </form>
        </ListToolbar>}>
        {!path && <ListEmpty title="输入账号 ID 查看钱包" />}
        {loading && !data && <DeferredLoading><p role="status">正在读取钱包…</p></DeferredLoading>}
        <RequestNotification message={error} retained={!!data} onRetry={refresh}/>
        {data && (
          <Facts
            entries={[
              ["账号", str(object(owner.display).name) || str(owner.id)],
              ["账号 ID", str(owner.id)],
              ["租户", str(owner.tenant_id)],
              ["可用积分", credits(wallet.available)],
              ["预留积分", credits(wallet.held)],
              ["总积分", credits(wallet.balance)],
            ]}
          />
        )}
      </ListPage>
      {data && (located ? ["ledger", "executions"] as const : ["executions", "ledger"] as const).map(kind =>
        <WalletList key={kind === "ledger" ? kind + path : kind} located={kind === "ledger" && located} kind={kind} initial={object(data[kind])} account={query.account_id} refreshInitial={refreshWallet} initialLoading={loading} />
      )}
    </section>
  );
}
const walletKeys = {
  executions: { sort: "exec_sort", cursor: "exec_cursor", limit: "exec_limit", facets: ["execution_channel", "execution_status"] },
  ledger: { sort: "ledger_sort", cursor: "ledger_cursor", limit: "ledger_limit", facets: ["ledger_kinds"] },
} as const;
/** Switching account starts both tables from their defaults. */
export const walletListReset = Object.fromEntries(Object.values(walletKeys).flatMap(keys => [keys.sort, keys.cursor, keys.limit, ...keys.facets]).map(key => [key, undefined]));

function WalletList({
  kind,
  initial,
  account, refreshInitial, initialLoading, located = false,
}: {
  kind: "executions" | "ledger";
  initial: Row;
  refreshInitial: () => void;
  initialLoading: boolean;
  account: string;
  located?: boolean;
}) {
  // Both wallet tables share the billing route, so each keeps its sort, filters and cursor under its own keys.
  const execution = kind === "executions";
  const keys = walletKeys[kind];
  const [query, setQuery] = useQuery();
  const sort = located ? null : parseUrlSort(query[keys.sort]);
  const filters: Record<string,string> = located ? {} : Object.fromEntries(keys.facets.filter(key => query[key]).map(key => [key, query[key]]));
  const reset = { [keys.cursor]: undefined };
  const setSort = (next: TableSort) => setQuery({ [keys.sort]: urlSort(next), ...reset });
  const facet=(key:string,options:Record<string,string>)=>({options:Object.entries(options),values:filters[key]?.split(",").filter(Boolean) ?? [],
    onChange:(values:string[])=>setQuery({ [key]: values.join(",") || undefined, ...reset })});
  const paging = useUrlListPaging(JSON.stringify([account,sort,filters]), query, setQuery, initialPageSize, { cursor: keys.cursor, limit: keys.limit });
  const params = new URLSearchParams({ account_id: account });
  const fields: Record<string,string> = execution ? {time:"created_at",request:"request_id",model:"model",reserved:"reserved",charged:"charged"} : {time:"created_at",amount:"amount",held:"held_change"};
  for(const [key,value] of Object.entries(filters)) if(value) params.set(key,value);
  if (sort) params.set(execution ? "execution_sort" : "ledger_sort",sortParam(sort,fields)!);
  if (paging.cursor) params.set(execution ? "execution_cursor" : "cursor", paging.cursor);
  params.set("limit", String(paging.pageSize));
  const useInitial = located || !Object.values(filters).some(Boolean) && !sort && !paging.cursor && paging.pageSize === initialPageSize;
  const { data, loading, error, refresh } = useResourceRead(useInitial ? "" : apiPath("product/billing", params), true);
  const page = useInitial ? initial : data ? object(data[kind]) : undefined;
  const items = rows(page?.items);
  const time: DataColumn<Row> = { id: "time", header: "时间", cell: row => display(row.created_at, "created_at") };
  const columns: DataColumn<Row>[] = execution ? [
    { id: "request", header: "请求编号", cell: row => row.usage_id ?
      <Link to="/$module" params={{module: "billing"}}
        search={{ account_id: account, view: "wallet", source: "billing", from_wallet:"1", usage_id: str(row.usage_id) }}
        className="font-medium text-primary hover:underline"><TableText interactive>{str(row.request_id)}</TableText></Link> : str(row.request_id) },
    { id: "model", header: "模型", cell: row => str(row.model) },
    { id: "channel", filter:facet("execution_channel",channels), header: "接入渠道", cell: row => channelName(row.channel) },
    { id: "status", label: "结算状态", filter:facet("execution_status",states),header: "结算状态",headerAccessory:<MetricHelp label="结算状态" />, cell: row => <Status value={row.status} /> },
    { id: "reserved", align: "end", label: "预留（积分）", header: <MetricLabel label="预留（积分）" />, cell: row => credits(row.reserved) },
    { id: "charged", align: "end", label: "实扣（积分）", header: <MetricLabel label="实扣（积分）" />, cell: row => credits(row.charged) },
    time,
  ] : [
    time,
    ...(getActiveTarget().version === "v1" ? [{id:"entry",header:"流水编号",cell:(row:Row)=>str(row.id)}] : []),
    { id: "kind",filter:located ? undefined : facet("ledger_kinds",ledgerKinds), header: "操作", cell: row =>
      (ledgerKinds[str(row.kind)] || str(row.kind)) },
    { id: "amount", align: "end", label: "余额变动（积分）", header: <MetricLabel label="余额变动（积分）" />, cell: row => credits(row.amount) },
    { id: "held", align: "end", label: "预留变动（积分）", header: <MetricLabel label="预留变动（积分）" />, cell: row => credits(row.held_change) },
    { id: "reason", header: "说明", cell: row => str(row.reason) || "—" },
  ];
  const prefs = useTableColumns("business", execution ? "wallet-executions" : "wallet-ledger", sortableColumns(columns,fields));
  return (
    <Card className="min-w-0">
      <CardHeader className="items-center">
        <CardTitle>{execution ? "账号调用记录" : "账号积分流水"}</CardTitle>
        <CardAction>
          <ListToolbar embedded loading={useInitial ? initialLoading : loading}
            refresh={useInitial ? refreshInitial : refresh} />
        </CardAction>
      </CardHeader>
      <CardContent className="min-w-0">
      <div className="min-w-0 overflow-x-auto">
      <DataTable columnEditor={prefs.editor} sorting={located ? undefined : {value:sort,onChange:setSort}} columns={prefs.visibleColumns} sizing={prefs.sizing} rowOffset={paging.page === undefined ? undefined : (paging.page - 1) * paging.pageSize} rows={items} rowKey={row => str(row.id)} />
      </div>
      {loading && !data && <DeferredLoading><p role="status">正在读取…</p></DeferredLoading>}
      {!error && page && !items.length && <p className="py-4 text-sm text-muted-foreground">暂无记录</p>}
      <RequestNotification message={error} retained={!!data} onRetry={refresh}/>
      {!located && <ListPagination page={paging.page} lastVisitedPage={paging.lastVisitedPage} onPageChange={paging.goToPage} pageSize={paging.pageSize} onPageSizeChange={paging.setPageSize}
        hasPrevious={paging.hasPrevious} onPrevious={paging.previous}
        hasNext={!!page?.next_cursor} onNext={() => paging.next(str(page?.next_cursor))}
        total={typeof page?.total === "number" ? page.total : undefined}
        count={page && items.length} loading={loading} />}
      </CardContent>
    </Card>
  );
}
