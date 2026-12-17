import { accountReturnSearch } from "../../domains/accounts/account-return";
import { Link } from "@tanstack/react-router";
import { useQuery } from "../../infra/query";
import { useTableColumns } from "@/lib/table-columns";
import { ListPage } from "@xinyuzhou/admin-ui";
import { type ReactNode } from "react";
import { toast } from "sonner";
import { CustomerAccountEditor } from "../../domains/accounts/customer-account";
import { TicketRealtimeStatus } from "../../domains/support/ticket-events";
import { str } from "../../infra/api";
import { ActionDialog } from "../action-dialog";
import { ListPagination } from "../lists/list-pagination";
import { operationColumns } from "./columns";
import { useOperationsController } from "./controller";
import { OperationDetailDialog } from "./detail-dialog";
import { OperationsResults } from "./results";
import { OperationsFilters } from "./toolbar";
export { operationActions as actions } from "./config";

export function OperationsPage({ module, accountTabs }: { module: string; accountTabs?: ReactNode }) {
  const state = useOperationsController(module);
  const [query] = useQuery();
  const { refresh, realtime, editAccount, setEditAccount, spec, setSpec, status, numbered, accountPage, goToAccountPage, paging, data, items, busy, saved, isList } = state;
  const columnPrefs = useTableColumns("business", module, operationColumns(state), state.legacy && module === "accounts" ? { hidden: [] } : undefined);
  const pagination = isList && <ListPagination page={paging.page} pageSize={paging.pageSize}
        onPageChange={numbered ? goToAccountPage : paging.goToPage} lastVisitedPage={numbered ? undefined : paging.lastVisitedPage} onPageSizeChange={paging.setPageSize} onPrevious={paging.previous} onFirst={paging.first}
        hasPrevious={paging.hasPrevious} hasNext={numbered && typeof data.total==="number" ? accountPage * paging.pageSize < data.total : !!data.next_cursor} onNext={() => paging.next(str(data.next_cursor))}
        total={data.total != null ? Number(data.total) : undefined} count={Array.isArray(data.items) ? items.length : undefined}
        summary={module === "accounts" && data.online != null ? state.legacy ? `${state.profile.role === "superadmin" ? "全部可见租户" : "当前租户"}近 5 分钟活跃账号 ${str(data.online)} 人` : `在线 ${str(data.online)}` : undefined} loading={busy} />;
  return <>
    {module === "publications" && query.return_account_id && query.return_account_tenant && <Link className="text-sm text-primary underline" to="/$module" params={{module:"accounts"}} search={accountReturnSearch(query)}>返回用户档案</Link>}
    {!state.legacy && ["accounts", "publications"].includes(module) && query.work_order_id && <Link className="text-sm text-primary underline" to="/$module" params={{module:"work-orders"}} search={{source:"report",record:query.work_order_id}}>返回举报工单</Link>}
    {module === "billing" ? <><OperationsFilters state={state} /><OperationsResults state={state} columnPrefs={columnPrefs} /></> : <ListPage
      tabs={accountTabs} filters={<OperationsFilters state={state} />} pagination={pagination}>
      {module === "tickets" && <TicketRealtimeStatus status={realtime} />}
      <OperationsResults state={state} columnPrefs={columnPrefs} />
    </ListPage>}
    <OperationDetailDialog state={state} />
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
  </>;
}
