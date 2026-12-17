import { AccountRiskSource } from './risk-source';
import { Link } from "@tanstack/react-router";
import { AdminAccountsPane } from "./admin-accounts-pane";
import { OperationsPage } from "../../shared/operations/page";
import { useQuery } from "../../infra/query";
import { useAdminTarget } from "../../infra/target";
import { useAdmin } from "../../auth/session";
export function AccountsPage() {
  const { token } = useAdmin();
  const [query] = useQuery();
  const legacy = useAdminTarget().version === "v0";
  const admins = !legacy && query.account_type === "admin";
  const tabs = (
      <nav aria-label="账号类型" className="flex gap-2">
        {(["customer", "admin"] as const).map((kind) => {
          const selected = (kind === "admin") === admins;
          return <Link key={kind} to="/$module" params={{ module: "accounts" }}
            search={kind === "admin" ? { account_type: kind } : {}}
            aria-current={selected ? "page" : undefined}
            className={`-mb-px border-b-2 px-4 py-2.5 text-sm focus-visible:outline-ring ${selected ? "border-primary font-semibold text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            {kind === "admin" ? "管理员" : "客户"}
          </Link>;
        })}
      </nav>
  );
  // The customer list, export and detail are answered from the data Business keeps locally.
  const content = admins ? <AdminAccountsPane token={token} tabs={tabs} /> : <OperationsPage module="accounts" accountTabs={legacy ? undefined : tabs} />;
  return <section className="grid min-w-0 gap-5" aria-label="账号管理">
    {!legacy && (query.risk_review_id || query.audit_record_id) ? <AccountRiskSource query={query}>{content}</AccountRiskSource> : content}
  </section>;
}
