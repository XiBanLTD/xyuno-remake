import { Link } from "@tanstack/react-router";
import { AdminAccountsPane } from "./admin-accounts-pane";
import { OperationsPage, useQuery } from "./pages";
import { UserSummaryPane } from "./user-summaries";
import { useAdmin } from "./session";
type Kind = "summary" | "live" | "admin";
/** Customers open on the local copy. Links that carry a record or other live-only filters keep opening the live list. */
export function accountKind(query: Record<string, string | undefined>): Kind {
  if (query.account_type === "admin") return "admin";
  if (query.account_type === "live" || query.record) return "live";
  return "summary";
}
const kinds: [Kind, string][] = [["summary", "客户"], ["live", "实时账号"], ["admin", "管理员"]];
export function AccountsPage() {
  const { token } = useAdmin();
  const [query] = useQuery();
  const kind = accountKind(query);
  const tabs = (
      <nav aria-label="账号类型" className="flex gap-2">
        {kinds.map(([value, label]) => {
          const selected = value === kind;
          return <Link key={value} to="/$module" params={{ module: "accounts" }}
            search={value === "summary" ? {} : { account_type: value }}
            aria-current={selected ? "page" : undefined}
            title={value === "live" ? "读取 Client 的实时数据，可执行停用、编辑等操作" : undefined}
            className={`-mb-px border-b-2 px-4 py-2.5 text-sm focus-visible:outline-ring ${selected ? "border-primary font-semibold text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            {label}
          </Link>;
        })}
      </nav>
  );
  return <section className="grid min-w-0 gap-5" aria-label="账号管理">
    {kind === "admin" ? <AdminAccountsPane token={token} tabs={tabs} />
      : kind === "live" ? <OperationsPage module="accounts" accountTabs={tabs} /> : <UserSummaryPane tabs={tabs} />}
  </section>;
}
