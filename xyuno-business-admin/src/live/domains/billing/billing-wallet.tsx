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
import { object, rows, str, type Row } from "../../infra/api";
import { states, channels, ledgerKinds, channelName, credits, Facts, Status } from "./billing-display";
import { useResourceRead } from "../../infra/resource";
import { BillingTabs } from "./billing-tabs";
import { Card, CardHeader, CardTitle, CardAction, CardContent } from "@/components/ui/card";
import { display } from "../../shared/display";
import { ListEmpty } from "../../shared/lists/list-layout";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { useQuery } from "../../infra/query";
import { ListPagination, useListPaging } from "../../shared/lists/list-pagination";

const initialPageSize = defaultTablePageSize;

export function BillingWalletPage() {
  const [query, setQuery] = useQuery();
  const [account, setAccount] = useState(query.account_id || "");
  useEffect(() => setAccount(query.account_id || ""), [query.account_id]);
  const path = query.account_id
    ? "product/billing?" + new URLSearchParams({ account_id: query.account_id, limit: String(initialPageSize) })
    : "";
  const { data, loading, error, refresh } = useResourceRead(path, true);
  const wallet = object(data?.wallet),
    owner = object(data?.account);
  return (
    <section className="grid min-w-0 gap-5">
      <ListPage
        tabs={<BillingTabs wallet />}
        filters={<ListToolbar embedded loading={loading || !path} refresh={refresh}>
          <form
            className="flex min-w-0 flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const id = account.trim();
              if (id === query.account_id) refresh();
              else setQuery({ account_id: id, view: "wallet" });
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
      {data && (
        <>
          <WalletList kind="executions" initial={object(data.executions)} account={query.account_id} refreshInitial={refresh} initialLoading={loading} />
          <WalletList kind="ledger" initial={object(data.ledger)} account={query.account_id} refreshInitial={refresh} initialLoading={loading} />
        </>
      )}
    </section>
  );
}
function WalletList({
  kind,
  initial,
  account, refreshInitial, initialLoading,
}: {
  kind: "executions" | "ledger";
  initial: Row;
  refreshInitial: () => void;
  initialLoading: boolean;
  account: string;
}) {
  const [sort,setSort] = useState<TableSort>(null);
  const [filters,setFilters]=useState<Record<string,string>>({});
  const facet=(key:string,options:Record<string,string>)=>({options:Object.entries(options),values:filters[key]?.split(",").filter(Boolean) ?? [],
    onChange:(values:string[])=>setFilters(old=>({...old,[key]:values.join(",")}))});
  const paging = useListPaging(JSON.stringify([account,sort,filters]), initialPageSize);
  const execution = kind === "executions";
  const params = new URLSearchParams({ account_id: account });
  const fields: Record<string,string> = execution ? {time:"created_at",request:"request_id",model:"model",reserved:"reserved",charged:"charged"} : {time:"created_at",amount:"amount",held:"held_change"};
  for(const [key,value] of Object.entries(filters)) if(value) params.set(key,value);
  if (sort) params.set(execution ? "execution_sort" : "ledger_sort",sortParam(sort,fields)!);
  if (paging.cursor) params.set(execution ? "execution_cursor" : "cursor", paging.cursor);
  params.set("limit", String(paging.pageSize));
  const useInitial = !Object.values(filters).some(Boolean) && !sort && !paging.cursor && paging.pageSize === initialPageSize;
  const { data, loading, error, refresh } = useResourceRead(useInitial ? "" : "product/billing?" + params, true);
  const page = useInitial ? initial : data ? object(data[kind]) : undefined;
  const items = rows(page?.items);
  const time: DataColumn<Row> = { id: "time", header: "时间", cell: row => display(row.created_at, "created_at") };
  const columns: DataColumn<Row>[] = execution ? [
    { id: "request", header: "请求编号", cell: row => row.usage_id ?
      <Link to="/$module" params={{module: "billing"}}
        search={{ account_id: account, view: "wallet", source: "billing", usage_id: str(row.usage_id) }}
        className="font-medium text-primary hover:underline"><TableText interactive>{str(row.request_id)}</TableText></Link> : str(row.request_id) },
    { id: "model", header: "模型", cell: row => str(row.model) },
    { id: "channel", filter:facet("execution_channel",channels), header: "接入渠道", cell: row => channelName(row.channel) },
    { id: "status", label: "结算状态", filter:facet("execution_status",states),header: "结算状态",headerAccessory:<MetricHelp label="结算状态" />, cell: row => <Status value={row.status} /> },
    { id: "reserved", align: "end", label: "预留（积分）", header: <MetricLabel label="预留（积分）" />, cell: row => credits(row.reserved) },
    { id: "charged", align: "end", label: "实扣（积分）", header: <MetricLabel label="实扣（积分）" />, cell: row => credits(row.charged) },
    time,
  ] : [
    time,
    { id: "kind",filter:facet("ledger_kinds",ledgerKinds), header: "操作", cell: row =>
      (ledgerKinds[str(row.kind)] || str(row.kind)) },
    { id: "amount", align: "end", label: "余额变动（积分）", header: <MetricLabel label="余额变动（积分）" />, cell: row => credits(row.amount) },
    { id: "held", align: "end", label: "预留变动（积分）", header: <MetricLabel label="预留变动（积分）" />, cell: row => credits(row.held_change) },
    { id: "reason", header: "说明", cell: row => str(row.reason) || "—" },
  ];
  const prefs = useTableColumns("business", execution ? "wallet-executions" : "wallet-ledger", sortableColumns(columns,fields));
  return (
    <Card>
      <CardHeader className="items-center">
        <CardTitle>{execution ? "账号调用记录" : "账号积分流水"}</CardTitle>
        <CardAction>
          <ListToolbar embedded loading={useInitial ? initialLoading : loading}
            refresh={useInitial ? refreshInitial : refresh} />
        </CardAction>
      </CardHeader>
      <CardContent>
      <DataTable columnEditor={prefs.editor} sorting={{value:sort,onChange:setSort}} columns={prefs.visibleColumns} sizing={prefs.sizing} rowOffset={(paging.page - 1) * paging.pageSize} rows={items} rowKey={row => str(row.id)} />
      {loading && !data && <DeferredLoading><p role="status">正在读取…</p></DeferredLoading>}
      {!error && page && !items.length && <p className="py-4 text-sm text-muted-foreground">暂无记录</p>}
      <RequestNotification message={error} retained={!!data} onRetry={refresh}/>
      <ListPagination page={paging.page} lastVisitedPage={paging.lastVisitedPage} onPageChange={paging.goToPage} pageSize={paging.pageSize} onPageSizeChange={paging.setPageSize}
        hasPrevious={paging.hasPrevious} onPrevious={paging.previous}
        hasNext={!!page?.next_cursor} onNext={() => paging.next(str(page?.next_cursor))}
        total={typeof page?.total === "number" ? page.total : undefined}
        count={page && items.length} loading={loading} />
      </CardContent>
    </Card>
  );
}
