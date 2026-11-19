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
import { useAdmin } from "./session";

function useRecordPage(resource: string, filters: Record<string, string>) {
  const { token } = useAdmin();
  const [history, setHistory] = useState([""]);
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{ path: string; version: number; data?: Row; error?: string }>();
  const params = new URLSearchParams(filters);
  const cursor = history.at(-1);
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
    data: current?.data,
    items: rows(current?.data?.items),
    error: current?.error,
    loading: !current,
    refresh,
    first: () => { setHistory([""]); refresh(); },
    pagination: (history.length > 1 || next) && <nav aria-label="分页" className="flex items-center justify-end gap-3 py-3 text-sm">
      <Button variant="outline" size="sm" disabled={history.length < 2} onClick={() => setHistory(h => h.slice(0, -1))}>上一页</Button>
      <span>第 {history.length} 页</span>
      <Button variant="outline" size="sm" disabled={!next} onClick={() => setHistory(h => [...h, next])}>下一页</Button>
    </nav>,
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
  return <>
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">邀请规则</h1>
        <p className="mt-1 text-sm text-muted-foreground">点击规则查看对应的邀请码。</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={page.loading} onClick={page.refresh}>刷新</Button>
        <Button disabled={!page.data || hasOwnRule} onClick={() => setEditor(formSpec("invite-policy", "新建", { managed_tenant: managed, tenant_id: tenant }))}>创建规则</Button>
      </div>
    </header>
    {tenant && <div className="flex items-center gap-3 text-sm">查看范围：{inviteRuleName(tenant)}
      <Link to="/$module" params={{ module: "invite-policy" }} search={{}} className="underline">返回规则列表</Link>
    </div>}
    <section aria-label="邀请规则列表" className="min-w-0 rounded-xl border bg-card">
      <Table>
        <TableHeader><TableRow>
          <TableHead className="ps-5">规则</TableHead><TableHead>状态</TableHead>
          <TableHead className="text-end">绑定奖励（积分）</TableHead><TableHead className="text-end">对话奖励（积分）</TableHead>
          <TableHead>更新时间</TableHead><TableHead className="pe-5 text-end">操作</TableHead>
        </TableRow></TableHeader>
        <TableBody>{page.items.map(rule => {
          const id = str(rule.tenant_id);
          const inherited = !!managed && managed !== id;
          return <TableRow key={id} className="cursor-pointer" onClick={() => setCodes(id)}>
            <TableCell className="ps-5"><button className="font-medium hover:underline" type="button" onClick={e => { e.stopPropagation(); setCodes(id); }}>{inviteRuleName(id)}</button>
              {inherited && <span className="ms-2 text-xs text-muted-foreground">继承</span>}</TableCell>
            <TableCell><span className={rule.enabled ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"}>{rule.enabled ? "已启用" : "已停用"}</span></TableCell>
            <TableCell className="text-end tabular-nums">{points(rule.bind_reward)}</TableCell>
            <TableCell className="text-end tabular-nums">{points(rule.conversation_reward)}</TableCell>
            <TableCell>{display(rule.updated_at, "updated_at")}</TableCell>
            <TableCell className="pe-5 text-end">{inherited ? <span className="text-xs text-muted-foreground">只读</span>
              : <Button size="sm" variant="outline" onClick={e => { e.stopPropagation(); setEditor(formSpec("invite-policy", "编辑", rule)); }}>编辑</Button>}</TableCell>
          </TableRow>;
        })}</TableBody>
      </Table>
      {!page.items.length && <RecordState page={page} empty="暂无邀请规则" />}
      {page.pagination && <div className="border-t px-4">{page.pagination}</div>}
    </section>
    <Link to="/$module" params={{ module: "registration-invites" }} search={{}} className="w-fit text-sm text-muted-foreground underline underline-offset-4">管理内测邀请码</Link>
    {codes && <PolicyCodes key={codes} tenant={codes} close={() => setCodes("")} />}
    {editor && <ActionDialog drawer spec={editor} onClose={() => setEditor(undefined)} onSaved={() => {
      setEditor(undefined);
      toast.success("邀请规则已保存");
      page.first();
    }} />}
  </>;
}
