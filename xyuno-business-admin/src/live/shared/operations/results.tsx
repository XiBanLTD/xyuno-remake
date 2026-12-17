import { Button } from "@/components/ui/button";
import { useTableColumns } from "@/lib/table-columns";
import { Link } from "@tanstack/react-router";
import { DataTable,DeferredLoading } from "@xinyuzhou/admin-ui";
import { InviteCopy } from "../../domains/invitations/details";
import { inviteMessage } from "../../domains/invitations/invite-content";
import { WriteFeedback } from "../../domains/workflows/shared";
import { download,object,rows,str,type Row } from "../../infra/api";
import { DataView } from "../data-view";
import { label } from "../display";
import { ListEmpty,ListIcon,ListState } from "../lists/list-layout";
import { formatBytes } from "../metrics/content-size";
import { Panel } from "../panel";
import type { OperationsState } from "./controller";
import { ExchangeCodeResult } from "./record-detail";

export function OperationsResults({ state, columnPrefs }: { state: OperationsState; columnPrefs: ReturnType<typeof useTableColumns<Row>> }) {
  const { module, query, setQuery, legacy, ticketCommand, notice, setNotice, setDraft, isInviteList, status, sortableFields, tableSort, paging, data, items, busy, error, denied, setError, act, moreBilling, refreshPage, invitePolicies, inviteFiltered, isList, operationName, filteredAccounts } = state;
  // Without retained rows, a failed read must not look like an empty list.
  const failed = isList && !!error && !busy && !items.length && !Object.keys(data).length;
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
      {/* The reason is already raised as a notification; the body only replaces the misleading empty table. */}
      {failed && <ListState error title={denied ? "当前账号无权查看此页面" : "未能读取记录"}
        action={denied ? undefined : <Button type="button" variant="outline" onClick={refreshPage}>重试</Button>} />}
      {isList && !failed && <DataTable columnEditor={columnPrefs.editor} sorting={Object.keys(sortableFields).length ? { value: tableSort, onChange: next => setQuery({
        sort: next ? next.columnId + ":" + next.direction : undefined, cursor: undefined, record: undefined,
      }) } : undefined} rowOffset={paging.page === undefined ? undefined : (paging.page - 1) * paging.pageSize} columns={columnPrefs.visibleColumns} sizing={columnPrefs.sizing} rows={items} rowKey={(row, i) => str(row.id || row.model) || i}
        className={operationName ? (["reviews", "publications", "activities"].includes(module) ? "min-w-[58rem]" : "min-w-[45rem]") : undefined}
        empty={!busy && !error && (module === "accounts" ? Array.isArray(data.items) && <ListEmpty
            icon={<ListIcon name={filteredAccounts ? "search" : "user"} large />}
            title={filteredAccounts ? "没有符合条件的账号" : "还没有客户账号"}
            description={filteredAccounts ? "试试其他名称或调整筛选条件。" : legacy ? "暂无账号记录。" : "创建账号后，可在这里管理状态与内测资格。"}
            action={filteredAccounts
              ? <Button variant="outline" onClick={() => {
                  setDraft({ q: "", account_id: "", tenant_id: "" });
                  setQuery({ q: undefined, status: undefined, beta: undefined, sources: undefined, missing: undefined, cursor: undefined, account_id: undefined, tenant_id: undefined, record: undefined });
                }}>重置筛选</Button>
              : legacy ? undefined : <Button variant="outline" onClick={() => act("创建账号")}><ListIcon name="plus" />创建账号</Button>} />
          : <p className={operationName ? "grid h-24 place-items-center text-sm text-muted-foreground" : "p-2 text-sm"}>
              {isInviteList && inviteFiltered ? "没有符合条件的邀请码" : "暂无记录"}
            </p>)} />}
      {["reviews","publications"].includes(module) && data.size_summary && <p className="text-xs text-muted-foreground tabular-nums">
        本页 {String(object(data.size_summary).item_count)} 项 · 正文 {formatBytes(object(data.size_summary).structured_bytes)} ·
        已知附件（本页去重）{formatBytes(object(data.size_summary).referenced_asset_bytes)}
        {Number(object(data.size_summary).unknown_reference_count)>0 && " · 部分附件大小未知"}
      </p>}
    </>;
  return content;
}
