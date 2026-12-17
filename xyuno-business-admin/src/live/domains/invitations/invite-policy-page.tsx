import { RequestNotification } from "../../shared/lists/request-notification";
import { useTableColumns } from "@/lib/table-columns";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { useResourceRead } from "../../infra/resource";
import { Badge as StatusBadge } from "@/components/shared/ui";
import { TableText } from "@/components/ui/table";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { decimal, rows, str, type Row } from "../../infra/api";
import { ActionDialog } from "../../shared/action-dialog";
import { display } from "../../shared/display";
import { formSpec, type FormSpec } from "../../shared/operations/forms";
import { inviteRuleName } from "./invite-content";
import { ListPagination, parseUrlSort, urlSort, useListPaging, useUrlListPaging } from "../../shared/lists/list-pagination";
import { useQuery } from "../../infra/query";
import { DataTable, ListPage, type TableSort } from "@xinyuzhou/admin-ui";
import { ListToolbar } from "../../shared/lists/list-toolbar";


type UrlState = { query: Record<string, string>; setQuery: (patch: Record<string, string | undefined>) => void };
const noUrl: UrlState = { query: {}, setQuery: () => undefined };
/** The page list keeps sort and cursor in the URL; the codes dialog passes no URL state and stays local. */
function useRecordPage(resource: string, filters: Record<string, string>, url?: UrlState) {
  const [localSort,setLocalSort]=useState<TableSort>(null);
  const sort = url ? parseUrlSort(url.query.sort) : localSort;
  const onChange = url ? (next: TableSort) => url.setQuery({ sort: urlSort(next), cursor: undefined }) : setLocalSort;
  const params=new URLSearchParams(filters);
  if(sort) params.set("sort",sort.columnId+":"+sort.direction);
  const scope = resource+"?"+params;
  const localPaging = useListPaging(scope);
  const urlPaging = useUrlListPaging(scope, (url ?? noUrl).query, (url ?? noUrl).setQuery);
  const paging = url ? urlPaging : localPaging;
  params.set("limit", String(paging.pageSize));
  const cursor = paging.cursor;
  if (cursor) params.set("cursor", cursor);
  const path = resource + (params.size ? "?" + params : "");
  const current = useResourceRead(path);
  const {refresh, loading} = current;
  const next = str(current.data?.next_cursor);
  return {
    sorting:{value:sort,onChange},
    rowOffset: paging.page === undefined ? undefined : (paging.page - 1) * paging.pageSize,
    data: current?.data,
    items: rows(current?.data?.items),
    error: current?.error,
    loading,
    refresh,
    first: () => { paging.first(); refresh(); },
    pagination: <ListPagination page={paging.page} lastVisitedPage={paging.lastVisitedPage} onPageChange={paging.goToPage} pageSize={paging.pageSize} onPageSizeChange={paging.setPageSize}
      hasPrevious={paging.hasPrevious} onPrevious={paging.previous} hasNext={!!next} onNext={() => paging.next(next)}
      count={current?.data && rows(current.data.items).length} total={current?.data?.total != null ? Number(current.data.total) : undefined}
      loading={loading} />,
  };
}

function RecordState({ page, empty }: { page: ReturnType<typeof useRecordPage>; empty: string }) {
  if (page.error) return null;
  return <p className="p-8 text-center text-sm text-muted-foreground" role="status">{page.loading ? <DeferredLoading>正在加载…</DeferredLoading> : empty}</p>;
}

function PolicyCodes({ tenant, close }: { tenant: string; close: () => void }) {
  const [values,onChange] = useState<string[]>([]);
  const page = useRecordPage("product/registration-invites", { policy_tenant_id: tenant, status:values.join(",") });
  const prefs=useTableColumns<Row>("business","invite-policy-codes",[
    {id:"code",header:"邀请码",cell:row=>str(row.code)},
    {id:"state",header:"状态",filter:{values,onChange,options:[["active","可使用"],["paused","已暂停"],["used","已使用"],["deleted","已删除"]]},cell:row=>row.state==="deleted"?"已删除":row.used_by?"已使用":row.state==="active"?"可使用":"已暂停"},
    {id:"created_at",header:"创建时间",sortable:true,cell:row=>display(row.created_at,"created_at")},
  ]);
  return <GuardedDialog wide title={inviteRuleName(tenant) + "的邀请码"} onClose={close}>
    <RequestNotification message={page.error} retained={!!page.data} onRetry={page.refresh}/>
    {(page.data || !page.error) && <DataTable columnEditor={prefs.editor} empty={<RecordState page={page} empty="此规则下暂无邀请码" />} sorting={page.sorting} rows={page.items} rowOffset={page.rowOffset}
      rowKey={row=>str(row.id)} columns={prefs.visibleColumns} sizing={prefs.sizing} />}
    {page.pagination}
  </GuardedDialog>;
}

function points(amount: Row[string]) {
  return decimal(amount).replace(/\.?0+$/, "") || "0";
}

export function InvitePolicyPage({ tenant }: { tenant: string }) {
  const [query, setQuery] = useQuery();
  const values = query.enabled?.split(",").filter(Boolean) ?? [];
  const onChange = (next: string[]) => setQuery({ enabled: next.join(",") || undefined, cursor: undefined });
  const page = useRecordPage("product/invite-policy/records", { ...(tenant ? {tenant_id:tenant} : {}), enabled:values.join(",") }, { query, setQuery });
  const [editor, setEditor] = useState<FormSpec>();
  const [codes, setCodes] = useState("");
  const managed = str(page.data?.managed_tenant);
  const hasOwnRule = page.data?.has_own_rule ?? (!!managed && page.items.some(rule => rule.tenant_id === managed));
  const inherited = (rule: Row) => !!managed && managed !== rule.tenant_id;
  const columnPrefs = useTableColumns<Row>("business", "invite-policy", [
          { id: "rule", sortable:true, header: "规则", cell: rule => <>
            <button className="font-medium hover:underline" type="button" onClick={e => {
              e.stopPropagation(); setCodes(str(rule.tenant_id));
            }}><TableText interactive>{inviteRuleName(str(rule.tenant_id))}</TableText></button>
            {inherited(rule) && <span className="ms-2 text-xs text-muted-foreground">继承</span>}
          </> },
          { id: "status", filter:{values,onChange,options:[["true","已启用"],["false","已停用"]]}, header: "状态", cell: rule => <StatusBadge tone={rule.enabled ? "success" : "neutral"}>{rule.enabled ? "已启用" : "已停用"}</StatusBadge> },
          { id: "bind_reward", sortable:true, header: "绑定奖励（积分）", align: "end", cell: rule => points(rule.bind_reward) },
          { id: "conversation_reward", sortable:true, header: "对话奖励（积分）", align: "end", cell: rule => points(rule.conversation_reward) },
          { id: "updated_at", sortable:true, header: "更新时间", cell: rule => display(rule.updated_at, "updated_at") },
          { id: "actions", fixed: true, header: "操作", cell: rule => inherited(rule)
            ? <span className="text-xs text-muted-foreground">只读</span>
            : <Button size="sm" variant="outline" onClick={e => {
                e.stopPropagation(); setEditor(formSpec("invite-policy", "编辑", rule));
              }}>编辑</Button> },
        ]);
  return <>
    <ListPage label="邀请规则列表"
      filters={<ListToolbar actions={<>
        <Button variant="outline" asChild><Link to="/$module" params={{ module: "registration-invites" }} search={{}}>管理内测邀请码</Link></Button>
        {page.data && Boolean(hasOwnRule) && <span className="text-sm text-muted-foreground">本租户已有规则，可直接编辑</span>}
        <Button disabled={!page.data || Boolean(hasOwnRule)} onClick={() => setEditor(formSpec("invite-policy", "新建", { managed_tenant: managed, tenant_id: tenant }))}>创建规则</Button>
      </>} embedded refresh={page.refresh} loading={page.loading}>
        {tenant && <div className="flex items-center gap-3 text-sm">查看范围：{inviteRuleName(tenant)}
          <Link to="/$module" params={{ module: "invite-policy" }} search={{}} className="underline">返回规则列表</Link>
        </div>}
      </ListToolbar>}
      pagination={page.pagination}>
      <RequestNotification message={page.error} retained={!!page.data} onRetry={page.refresh}/>
      <DataTable columnEditor={columnPrefs.editor} sorting={page.sorting} rowOffset={page.rowOffset} rows={page.items} rowKey={rule => str(rule.tenant_id)}
        rowProps={rule => ({ className: "cursor-pointer", onClick: () => setCodes(str(rule.tenant_id)) })}
        loading={!page.data && page.loading && <RecordState page={page} empty="暂无邀请规则" />}
        empty={<RecordState page={page} empty="暂无邀请规则" />}
        columns={columnPrefs.visibleColumns} sizing={columnPrefs.sizing} />
    </ListPage>
    {codes && <PolicyCodes key={codes} tenant={codes} close={() => setCodes("")} />}
    {editor && <ActionDialog drawer spec={editor} onClose={() => setEditor(undefined)} onSaved={() => {
      setEditor(undefined);
      toast.success("邀请规则已保存");
      page.first();
    }} />}
  </>;
}
