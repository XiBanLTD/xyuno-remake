import { useState } from "react";
import { toast } from "sonner";
import { DataTable, ListPage } from "@xinyuzhou/admin-ui";
import { Button } from "@/components/ui/button";
import { useTableColumns } from "@/lib/table-columns";
import { useAdmin } from "../../auth/session";
import { useResourceRead } from "../../infra/resource";
import { rows, str, type Row } from "../../infra/api";
import { RequestNotification } from "../../shared/lists/request-notification";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { ActionDialog } from "../../shared/action-dialog";
import { display } from "../../shared/display";
import type { FormSpec } from "../../shared/forms/model";
import { bindingForm, purposeNames, scopeLabel, unbindForm } from "./binding-forms";
/** Which prompt scheme version answers each purpose (role, memory, Agent and support templates). Without a binding the built-in text applies. */
export function PromptBindingsPage() {
  const { profile } = useAdmin();
  const root = profile?.role === "superadmin";
  const { data, error, loading, refresh } = useResourceRead("product/prompt-bindings");
  const [dialog, setDialog] = useState<FormSpec>();
  const items = rows((data ?? {}).items), history = rows((data ?? {}).history);
  const prefs = useTableColumns<Row>("business", "prompt-bindings", [
    { id: "purpose", header: "用途", cell: row => purposeNames[str(row.purpose)] ?? str(row.purpose) },
    { id: "scope", header: "范围", cell: row => scopeLabel(row) },
    { id: "prompt", header: "方案", cell: row => `${str(row.prompt_id)} · v${str(row.version)}` },
    { id: "length", header: "字数", align: "end", cell: row => str(row.length) },
    { id: "revision", header: "版本", align: "end", cell: row => str(row.revision) },
    { id: "updated", header: "更新", cell: row => `${str(row.updated_by) || "—"} · ${display(row.updated_at, "updated_at")}` },
    { id: "actions", header: "操作", cell: row => <div className="flex flex-wrap gap-1">
      <Button variant="outline" size="sm" onClick={() => setDialog(bindingForm(str(row.purpose), row, root ? [] : undefined))}>更换</Button>
      <Button variant="outline" size="sm" onClick={() => setDialog(unbindForm(row))}>解绑</Button>
    </div> },
  ]);
  return <>
    <ListPage label="提示词用途绑定"
      filters={<ListToolbar embedded refresh={refresh} loading={loading} actions={<Button disabled={!data} onClick={() => setDialog(bindingForm(undefined, undefined, root ? [] : undefined))}>新建绑定</Button>} />}>
      <RequestNotification message={error} retained={!!data} onRetry={refresh} />
      <DataTable columnEditor={prefs.editor} rowOffset={0} rows={items} rowKey={row => str(row.purpose) + "|" + str(row.tenant_id)}
        loading={!data && loading && <p className="p-8 text-center text-sm text-muted-foreground" role="status">正在加载…</p>}
        empty={error ? null : <p className="p-8 text-center text-sm text-muted-foreground" role="status">还没有绑定，各用途使用内置模板</p>}
        columns={prefs.visibleColumns} sizing={prefs.sizing} />
      {history.length > 0 && <section aria-label="最近变更" className="grid gap-1 text-sm text-muted-foreground">
        <h3 className="font-medium text-foreground">最近变更</h3>
        {history.slice(0, 10).map(entry => <p key={str(entry.id)}>{display(entry.created_at, "created_at")} · {str(entry.actor_id)} · {str(entry.action) === "bind" ? "绑定" : "解绑"}{purposeNames[str(entry.purpose)] ?? str(entry.purpose)}（{scopeLabel(entry)}）{str(entry.prompt_id)} v{str(entry.version)}</p>)}
      </section>}
    </ListPage>
    {dialog && <ActionDialog drawer={dialog.fields.length > 1} spec={dialog} onClose={() => setDialog(undefined)}
      onSaved={() => { setDialog(undefined); toast.success("已完成：" + dialog.title); refresh(); }} />}
  </>;
}
