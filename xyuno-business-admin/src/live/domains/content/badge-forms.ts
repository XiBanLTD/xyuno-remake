import { str, type Row } from "../../infra/api";
import { field, type FormSpec } from "../../shared/forms/model";
export const iconNames: Record<string, string> = { crown: "皇冠", puzzle: "拼图", feather: "羽毛", star: "星星", heart: "爱心", gem: "宝石" };
export const colorNames: Record<string, string> = { gold: "金色", mint: "薄荷绿", pink: "粉色", blue: "蓝色", violet: "紫色" };
const path = "product/badges";
/** The write sends one command per request; the server checks every field again, so these checks only save a round trip. */
function checkedName(value: string) {
  const name = value.trim();
  if (!name || [...name].length > 12) throw new Error("徽章名称应为 1 至 12 字。");
  return name;
}
const entries = (names: Record<string, string>): [string, string][] => Object.entries(names);
/** A new badge, or an existing one at the revision on screen: a stale page is refused and never overwrites another operator's change. */
export function badgeForm(badge?: Row): FormSpec {
  const edit = !!badge;
  return {
    title: edit ? "编辑徽章" : "新建徽章",
    description: "徽章名称在同一范围内不能重复。修改会立即影响已持有该徽章的玩家看到的外观。",
    method: "POST", path, statusPath: path, requireChange: edit, conflictRequiresRefresh: true, submitLabel: edit ? "保存修改" : "创建",
    fields: [
      field("name", "徽章名称（1–12 字）", "text", undefined, true),
      field("icon", "图标", "select", entries(iconNames)),
      field("color", "颜色", "select", entries(colorNames)),
    ],
    initial: { name: str(badge?.name), icon: str(badge?.icon) || "star", color: str(badge?.color) || "gold" },
    body: v => edit
      ? { action: "edit", id: str(badge!.id), revision: Number(badge!.revision), name: checkedName(v.name), icon: v.icon, color: v.color }
      : { action: "create", name: checkedName(v.name), icon: v.icon, color: v.color },
  };
}
export function badgeDeleteForm(badge: Row): FormSpec {
  return {
    title: "删除徽章", description: `删除后，已持有「${str(badge.name)}」的 ${str(badge.holders)} 位玩家将不再持有它。此操作不可撤销。`,
    method: "POST", path, statusPath: path, fields: [], initial: {}, destructive: true, confirm: true, conflictRequiresRefresh: true,
    body: () => ({ action: "delete", id: str(badge.id), revision: Number(badge.revision) }),
  };
}
/** Give or take back one badge for one account. Repeating it changes nothing; the answer says whether anything changed. */
export function badgeHolderForm(badge: Row, give: boolean): FormSpec {
  return {
    title: give ? "发放徽章" : "收回徽章",
    description: `${give ? "向" : "从"}指定账号${give ? "发放" : "收回"}「${str(badge.name)}」。账号需在你的租户范围内，操作会写入审计记录。`,
    method: "POST", path, statusPath: path, conflictRequiresRefresh: true, submitLabel: give ? "发放" : "收回", destructive: !give,
    fields: [field("account_id", "账号 UID", "text", undefined, true)],
    initial: { account_id: "" },
    body: v => {
      const account = v.account_id.trim();
      if (!account) throw new Error("请填写账号 UID。");
      return { action: give ? "grant" : "revoke", id: str(badge.id), revision: Number(badge.revision), account_id: account };
    },
  };
}
