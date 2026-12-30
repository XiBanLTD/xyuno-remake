import { useState } from "react";
import { toast } from "sonner";
import { DataTable, ListPage } from "@xinyuzhou/admin-ui";
import { Badge as StatusBadge } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useTableColumns } from "@/lib/table-columns";
import { useResourceRead } from "../../infra/resource";
import { rows, str, type Row } from "../../infra/api";
import { RequestNotification } from "../../shared/lists/request-notification";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { ActionDialog } from "../../shared/action-dialog";
import { display } from "../../shared/display";
import type { FormSpec } from "../../shared/forms/model";
import { badgeDeleteForm, badgeForm, badgeHolderForm, colorNames, iconNames } from "./badge-forms";
/** Badges operators create and give out. Giving and taking back are commands that are audited; a player wears up to three. */
export function BadgesPage() {
  const [account, setAccount] = useState(""), [applied, setApplied] = useState("");
  const { data, error, loading, refresh } = useResourceRead("product/badges" + (applied ? "?account_id=" + encodeURIComponent(applied) : ""));
  const [dialog, setDialog] = useState<FormSpec>();
  const items = rows((data ?? {}).items), target = ((data ?? {}).target ?? undefined) as Row | undefined;
  const open = (spec: FormSpec) => setDialog(spec);
  const prefs = useTableColumns<Row>("business", "badges", [
    { id: "name", header: "徽章", cell: badge => str(badge.name) },
    { id: "icon", header: "图标", cell: badge => iconNames[str(badge.icon)] ?? str(badge.icon) },
    { id: "color", header: "颜色", cell: badge => colorNames[str(badge.color)] ?? str(badge.color) },
    { id: "scope", header: "范围", cell: badge => badge.tenant_id ? "租户 " + str(badge.tenant_id) : "全部租户" },
    { id: "holders", header: "持有人数", align: "end", cell: badge => str(badge.holders) },
    ...(target ? [{ id: "owned", header: "该账号持有", cell: (badge: Row) => <StatusBadge tone={badge.owned ? "success" : "neutral"}>{badge.owned ? "已持有" : "未持有"}</StatusBadge> }] : []),
    { id: "revision", header: "版本", align: "end" as const, cell: (badge: Row) => str(badge.revision) },
    { id: "created", header: "创建", cell: (badge: Row) => `${str(badge.created_by) || "—"} · ${display(badge.created_at, "created_at")}` },
    { id: "actions", header: "操作", cell: (badge: Row) => <div className="flex flex-wrap gap-1">
      <Button variant="outline" size="sm" onClick={() => open(badgeForm(badge))}>编辑</Button>
      <Button variant="outline" size="sm" onClick={() => open(badgeHolderForm(badge, true))}>发放</Button>
      <Button variant="outline" size="sm" onClick={() => open(badgeHolderForm(badge, false))}>收回</Button>
      <Button variant="outline" size="sm" onClick={() => open(badgeDeleteForm(badge))}>删除</Button>
    </div> },
  ]);
  return <>
    <ListPage label="徽章"
      filters={<ListToolbar embedded refresh={refresh} loading={loading} actions={<>
        <form className="flex items-center gap-2" onSubmit={event => { event.preventDefault(); setApplied(account.trim()); }}>
          <Input aria-label="按账号查看持有" className="w-56" placeholder="按账号 UID 查看持有" value={account} onChange={event => setAccount(event.target.value)} />
          <Button type="submit" variant="outline">查看</Button>
          {applied && <Button type="button" variant="ghost" onClick={() => { setAccount(""); setApplied(""); }}>清除</Button>}
        </form>
        <Button disabled={!data} onClick={() => open(badgeForm())}>新建徽章</Button>
      </>} />}>
      <RequestNotification message={error} retained={!!data} onRetry={refresh} />
      {target && <p className="text-sm text-muted-foreground">账号 {str(target.id)}{target.name ? `（${str(target.name)}）` : ""}，租户 {str(target.tenant_id)}。</p>}
      <DataTable columnEditor={prefs.editor} rowOffset={0} rows={items} rowKey={badge => str(badge.id)}
        loading={!data && loading && <p className="p-8 text-center text-sm text-muted-foreground" role="status">正在加载…</p>}
        empty={error ? null : <p className="p-8 text-center text-sm text-muted-foreground" role="status">还没有徽章</p>}
        columns={prefs.visibleColumns} sizing={prefs.sizing} />
    </ListPage>
    {dialog && <ActionDialog drawer={dialog.fields.length > 1} spec={dialog} onClose={() => setDialog(undefined)}
      onSaved={result => { setDialog(undefined); toast.success(result.changed === false ? "没有变化" : "已完成：" + dialog.title); refresh(); }} />}
  </>;
}
