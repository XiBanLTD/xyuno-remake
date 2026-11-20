import { Badge as StatusBadge } from "@/components/shared/ui";
import { TableText } from "@/components/ui/table";
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { adminRequest, decimal, rows, str, type Row } from "./api";
import { ActionDialog, display } from "./components";
import { formSpec, type FormSpec } from "./forms";
import { inviteRuleName } from "./invite-content";
import { ListPagination, useListPaging } from "./list-pagination";
import { DataTable, ListPage, useTableColumns } from "@xinyuzhou/admin-ui";
import { ListToolbar } from "./list-toolbar";
import { useAdmin } from "./session";

function useRecordPage(resource: string, filters: Record<string, string>) {
  const { token } = useAdmin();
  const paging = useListPaging(resource + "?" + new URLSearchParams(filters), resource === "product/registration-invites" ? 50 : 30);
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{ path: string; version: number; data?: Row; error?: string }>();
  const params = new URLSearchParams(filters);
  params.set("limit", String(paging.pageSize));
  const cursor = paging.cursor;
  if (cursor) params.set("cursor", cursor);
  const path = resource + (params.size ? "?" + params : "");
  useEffect(() => {
    let active = true;
    adminRequest(token, path).then(data => {
      if (active) setResult({ path, version, data });
    }, reason => {
      if (!active) return;
      setResult({ path, version, error: reason.message });
      if (resource === "product/registration-invites") toast.error(reason.message);
    });
    return () => { active = false; };
  }, [path, resource, token, version]);

  const current = result?.path === path && result.version === version ? result : undefined;
  const next = str(current?.data?.next_cursor);
  const refresh = () => setVersion(value => value + 1);
  return {
    rowOffset: (paging.page - 1) * paging.pageSize,
    data: current?.data,
    items: rows(current?.data?.items),
    error: current?.error,
    loading: !current,
    refresh,
    first: () => { paging.first(); refresh(); },
    pagination: <ListPagination page={paging.page} pageSize={paging.pageSize} onPageSizeChange={paging.setPageSize}
      hasPrevious={paging.hasPrevious} onPrevious={paging.previous} hasNext={!!next} onNext={() => paging.next(next)}
      count={current?.data && rows(current.data.items).length} total={current?.data?.total != null ? Number(current.data.total) : undefined}
      loading={!current} />,
  };
}

function RecordState({ page, empty }: { page: ReturnType<typeof useRecordPage>; empty: string }) {
  if (page.error) return <div className="flex items-center justify-center gap-3 p-6">
    <p role="alert" className="text-sm text-destructive">{page.error}</p>
    <Button variant="outline" size="sm" onClick={page.refresh}>重试</Button>
  </div>;
  return <p className="p-8 text-center text-sm text-muted-foreground" role="status">{page.loading ? "正在加载…" : empty}</p>;
}

function PolicyCodes({ tenant, close }: { tenant: string; close: () => void }) {
  const page = useRecordPage("product/registration-invites", { policy_tenant_id: tenant });
  return <GuardedDialog wide title={inviteRuleName(tenant) + "的邀请码"} onClose={close}>
    {page.items.length ? <Table>
      <TableHeader><TableRow><TableHead>邀请码</TableHead><TableHead>状态</TableHead><TableHead>创建时间</TableHead></TableRow></TableHeader>
      <TableBody>{page.items.map(code => <TableRow key={str(code.id)}>
        <TableCell className="font-mono">{str(code.code)}</TableCell>
        <TableCell>{code.state === "deleted" ? "已删除" : code.used_by ? "已使用" : code.state === "active" ? "可使用" : "已暂停"}</TableCell>
        <TableCell>{display(code.created_at, "created_at")}</TableCell>
      </TableRow>)}</TableBody>
    </Table> : page.error ? <Button variant="outline" size="sm" onClick={page.refresh}>重新读取邀请码</Button> : <RecordState page={page} empty="此规则下暂无邀请码" />}
    {page.pagination}
  </GuardedDialog>;
}

function points(amount: Row[string]) {
  return decimal(amount).replace(/\.?0+$/, "") || "0";
}

export function InvitePolicyPage({ tenant }: { tenant: string }) {
  const page = useRecordPage("product/invite-policy/records", tenant ? { tenant_id: tenant } : {});
  const [editor, setEditor] = useState<FormSpec>();
  const [codes, setCodes] = useState("");
  const managed = str(page.data?.managed_tenant);
  const hasOwnRule = !!managed && page.items.some(rule => rule.tenant_id === managed);
  const inherited = (rule: Row) => !!managed && managed !== rule.tenant_id;
  const columnPrefs = useTableColumns<Row>("business", "invite-policy", [
          { id: "rule", header: "规则", cell: rule => <>
            <button className="font-medium hover:underline" type="button" onClick={e => {
              e.stopPropagation(); setCodes(str(rule.tenant_id));
            }}><TableText interactive>{inviteRuleName(str(rule.tenant_id))}</TableText></button>
            {inherited(rule) && <span className="ms-2 text-xs text-muted-foreground">继承</span>}
          </> },
          { id: "status", header: "状态", cell: rule => <StatusBadge>{rule.enabled ? "已启用" : "已停用"}</StatusBadge> },
          { id: "bind_reward", header: "绑定奖励（积分）", headerClassName: "text-end", cellClassName: "text-end tabular-nums", cell: rule => points(rule.bind_reward) },
          { id: "conversation_reward", header: "对话奖励（积分）", headerClassName: "text-end", cellClassName: "text-end tabular-nums", cell: rule => points(rule.conversation_reward) },
          { id: "updated_at", header: "更新时间", cell: rule => display(rule.updated_at, "updated_at") },
          { id: "actions", fixed: true, header: "操作", headerClassName: "text-end", cellClassName: "text-end", cell: rule => inherited(rule)
            ? <span className="text-xs text-muted-foreground">只读</span>
            : <Button size="sm" variant="outline" onClick={e => {
                e.stopPropagation(); setEditor(formSpec("invite-policy", "编辑", rule));
              }}>编辑</Button> },
        ]);
  return <>
    <ListPage label="邀请规则列表" description="点击规则查看对应的邀请码。"
      actions={<>
        <Button variant="outline" asChild><Link to="/$module" params={{ module: "registration-invites" }} search={{}}>管理内测邀请码</Link></Button>
        <Button disabled={!page.data || hasOwnRule} onClick={() => setEditor(formSpec("invite-policy", "新建", { managed_tenant: managed, tenant_id: tenant }))}>创建规则</Button>
      </>}
      filters={<ListToolbar columnEditor={columnPrefs.editor} embedded refresh={page.refresh} loading={page.loading}>
        {tenant && <div className="flex items-center gap-3 text-sm">查看范围：{inviteRuleName(tenant)}
          <Link to="/$module" params={{ module: "invite-policy" }} search={{}} className="underline">返回规则列表</Link>
        </div>}
      </ListToolbar>}
      pagination={page.pagination}>
      <DataTable rowOffset={page.rowOffset} rows={page.items} rowKey={rule => str(rule.tenant_id)}
        rowProps={rule => ({ className: "cursor-pointer", onClick: () => setCodes(str(rule.tenant_id)) })}
        loading={page.loading && <RecordState page={page} empty="暂无邀请规则" />}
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
