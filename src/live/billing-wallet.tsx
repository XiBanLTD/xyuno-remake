import { TableText } from "@/components/ui/table";
import { MetricLabel } from "./metric-help";
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FilterField, DataTable, ListPage, useTableColumns, type DataColumn } from "@xinyuzhou/admin-ui";
import { object, rows, str, type Row } from "./api";
import { channelName, credits, Facts, Status, useBillingRead } from "./billing-display";
import { BillingTabs } from "./billing-tabs";
import { Card, CardHeader, CardTitle, CardAction, CardContent } from "@/components/ui/card";
import { display } from "./components";
import { ListEmpty } from "./list-layout";
import { ListToolbar } from "./list-toolbar";
import { useQuery } from "./pages";
import { ListPagination, useListPaging } from "./list-pagination";

const initialPageSize = 30;

export function BillingWalletPage() {
  const [query, setQuery] = useQuery();
  const [account, setAccount] = useState(query.account_id || "");
  useEffect(() => setAccount(query.account_id || ""), [query.account_id]);
  const path = query.account_id
    ? "product/billing?" + new URLSearchParams({ account_id: query.account_id, limit: String(initialPageSize) })
    : "";
  const { data, loading, error, refresh } = useBillingRead(path);
  const wallet = object(data?.wallet),
    owner = object(data?.account);
  return (
    <section className="grid min-w-0 gap-5">
      <ListPage
        description="查询账号余额、预留积分及对应流水。"
        tabs={<BillingTabs wallet />}
        filters={<ListToolbar embedded loading={loading || !path} refresh={refresh}>
          <form
            className="flex flex-wrap items-end gap-3"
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
            <Button disabled={!account.trim()}>查询钱包</Button>
          </form>
        </ListToolbar>}>
        {!path && <ListEmpty title="输入账号 ID 查看钱包" />}
        {loading && <p role="status">正在读取钱包…</p>}
        {error && <p role="alert">{error}</p>}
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
          <WalletList kind="executions" initial={object(data.executions)} account={query.account_id} />
          <WalletList kind="ledger" initial={object(data.ledger)} account={query.account_id} />
        </>
      )}
    </section>
  );
}
function WalletList({
  kind,
  initial,
  account,
}: {
  kind: "executions" | "ledger";
  initial: Row;
  account: string;
}) {
  const paging = useListPaging(account, initialPageSize);
  const execution = kind === "executions";
  const params = new URLSearchParams({ account_id: account });
  if (paging.cursor) params.set(execution ? "execution_cursor" : "cursor", paging.cursor);
  params.set("limit", String(paging.pageSize));
  const [readFirstPage, setReadFirstPage] = useState(false);
  const useInitial = !readFirstPage && !paging.cursor && paging.pageSize === initialPageSize;
  const { data, loading, error, refresh } = useBillingRead(useInitial ? "" : "product/billing?" + params);
  const page = useInitial ? initial : data ? object(data[kind]) : undefined;
  const items = rows(page?.items);
  const time: DataColumn<Row> = { id: "time", header: "时间", cell: row => display(row.created_at, "created_at") };
  const columns: DataColumn<Row>[] = execution ? [
    { id: "request", header: "请求编号", cell: row => row.usage_id ?
      <Link to="/$module" params={{module: "billing"}}
        search={{ account_id: account, view: "wallet", source: "billing", usage_id: str(row.usage_id) }}
        className="font-medium text-primary hover:underline"><TableText interactive>{str(row.request_id)}</TableText></Link> : str(row.request_id) },
    { id: "model", header: "模型", cell: row => str(row.model) },
    { id: "channel", header: "接入渠道", cell: row => channelName(row.channel) },
    { id: "status", label: "结算状态", header: <MetricLabel label="结算状态" />, cell: row => <Status value={row.status} /> },
    { id: "reserved", label: "预留（积分）", header: <MetricLabel label="预留（积分）" />, cell: row => credits(row.reserved) },
    { id: "charged", label: "实扣（积分）", header: <MetricLabel label="实扣（积分）" />, cell: row => credits(row.charged) },
    time,
  ] : [
    time,
    { id: "kind", header: "操作", cell: row =>
      ({ reserve: "预留", settle: "结算", release: "释放", adjust: "积分调整" }[str(row.kind)] || str(row.kind)) },
    { id: "amount", label: "余额变动（积分）", header: <MetricLabel label="余额变动（积分）" />, cell: row => credits(row.amount) },
    { id: "held", label: "预留变动（积分）", header: <MetricLabel label="预留变动（积分）" />, cell: row => credits(row.held_change) },
    { id: "reason", header: "说明", cell: row => str(row.reason) || "—" },
  ];
  const prefs = useTableColumns("business", execution ? "wallet-executions" : "wallet-ledger", columns);
  return (
    <Card>
      <CardHeader className="items-center">
        <CardTitle>{execution ? "账号调用记录" : "账号积分流水"}</CardTitle>
        <CardAction>
          <ListToolbar embedded loading={loading} columnEditor={prefs.editor}
            refresh={() => useInitial ? setReadFirstPage(true) : refresh()} />
        </CardAction>
      </CardHeader>
      <CardContent>
      <DataTable columns={prefs.visibleColumns} sizing={prefs.sizing} rowOffset={(paging.page - 1) * paging.pageSize} rows={items} rowKey={row => str(row.id)} />
      {loading && <p role="status">正在读取…</p>}
      {page && !items.length && <p className="py-4 text-sm text-muted-foreground">暂无记录</p>}
      {error && <div role="alert">{error} <Button variant="outline" onClick={refresh}>重试</Button></div>}
      <ListPagination page={paging.page} pageSize={paging.pageSize} onPageSizeChange={paging.setPageSize}
        hasPrevious={paging.hasPrevious} onPrevious={paging.previous}
        hasNext={!!page?.next_cursor} onNext={() => paging.next(str(page?.next_cursor))}
        total={typeof page?.total === "number" ? page.total : undefined}
        count={page && items.length} loading={loading} />
      </CardContent>
    </Card>
  );
}
