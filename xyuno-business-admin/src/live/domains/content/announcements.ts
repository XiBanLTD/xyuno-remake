import { str, type Row } from "../../infra/api";
import { localDate, type FormSpec } from "../../shared/operations/forms";

export const announcementStates: Record<string, string> = { draft: "草稿", published: "已发布", offline: "已下线", expired: "已到期" };
export type AnnouncementAction = "create" | "edit" | "publish" | "offline" | "delete";
export const canDeleteAnnouncement = (row: Row) => row.status === "draft" && row.published === null;
export function announcementSpec(action: AnnouncementAction, row: Row = {}, options: { superadmin?: boolean; tenant?: string } = {}): FormSpec {
  const editing = action === "create" || action === "edit";
  const path = "product/announcements" + (row.id ? "/" + encodeURIComponent(str(row.id)) : "");
  const initial = { tenant_id: options.tenant || "", title: str(row.title), content: str(row.content), expires_at: localDate(row.expires_at) };
  return {
    title: ({ create: "新建公告草稿", edit: "编辑公告草稿", publish: row.published ? "发布公告更新" : "发布公告", offline: "下线公告", delete: "删除公告草稿" })[action],
    path: path + (action === "publish" || action === "offline" ? "/" + action : ""),
    method: action === "edit" ? "PATCH" : action === "delete" ? "DELETE" : "POST",
    statusPath: path, initial, requireChange: action === "edit", conflictRequiresRefresh: true,
    destructive: action === "delete", confirm: !editing,
    description: editing ? "保存草稿不会改变当前线上版本。正文以纯文本展示；截止时间留空表示长期有效。" : action === "publish" ? "将当前草稿发布到本租户；用户将看到此次发布的内容及截止时间。" : action === "offline" ? "下线后，本租户用户将无法再看到此公告。草稿和发布记录会保留。" : "仅可删除从未发布的草稿，删除后无法恢复。",
    fields: editing ? [
      ...(action === "create" && options.superadmin ? [{ key: "tenant_id", label: "目标租户 ID", required: true, maxLength: 200 }] : []),
      { key: "title", label: "公告标题", required: true, maxLength: 200 },
      { key: "content", label: "公告正文", type: "textarea", required: true, maxLength: 20000 },
      { key: "expires_at", label: "截止时间", type: "datetime-local" },
    ] : [],
    body: value => editing ? {
      ...(action === "create" && options.superadmin ? { tenant_id: value.tenant_id.trim() } : {}),
      ...(row.id ? { revision: row.revision } : {}), title: value.title.trim(), content: value.content.trim(),
      expires_at: value.expires_at ? value.expires_at === initial.expires_at && row.expires_at ? row.expires_at : new Date(value.expires_at).toISOString() : null,
    } : { revision: row.revision },
    validate: editing ? body => {
      if (action === "create" && options.superadmin && !str(body.tenant_id)) throw new Error("请填写公告所属的目标租户 ID。");
      if (!str(body.title) || str(body.title).length > 200) throw new Error("请填写 1 至 200 字的公告标题。");
      if (!str(body.content) || str(body.content).length > 20000) throw new Error("请填写 1 至 20000 字的公告正文。");
      if (body.expires_at && !Number.isFinite(Date.parse(str(body.expires_at)))) throw new Error("请选择有效的截止时间。");
    } : undefined,
  };
}
