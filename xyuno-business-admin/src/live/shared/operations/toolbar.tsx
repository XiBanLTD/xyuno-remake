import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Link } from "@tanstack/react-router";
import { FilterField } from "@xinyuzhou/admin-ui";
import { legacyStatusModules } from "../../compat/v0/legacy-product";
import { workflowSources } from "../../domains/content/controller";
import { inviteRuleName } from "../../domains/invitations/invite-content";
import { Choice } from "../choice";
import { ListIcon,ListSearch } from "../lists/list-layout";
import { ListToolbar,filterFields } from "../lists/list-toolbar";
import type { OperationsState } from "./controller";
import { OperationsToolbar } from "./list";

export function OperationsFilters({ state }: { state: OperationsState }) {
  const { module, query, setQuery, legacy, refresh, selected, setSelected, draft, setDraft, isInviteList, status, selectedStatuses, data, busy, error, act, exportAccounts, refreshPage, policyIds, inviteFiltered, inviteCreationDisabled, isList, operationName, hasPageActions, actions, statusOptions } = state;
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
      {legacy && <span role="status" className="text-sm text-muted-foreground">已选 {selected.length} / 200 个账号（跨页保留；单次最多 200 个）</span>}
      {legacy && selected.length > 0 && <Button variant="outline" disabled={busy} onClick={() => setSelected([])}>清空选择</Button>}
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
  return filters;
}
