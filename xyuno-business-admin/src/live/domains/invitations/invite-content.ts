import { str, type Row } from "../../infra/api";

export const defaultInviteText = "欢迎参加内测 🎉";

export function inviteMessage(row: Row): string {
  return [str(row.share_text ?? defaultInviteText), str(row.code)].join("\n");
}

export function inviteRuleName(tenantId: string): string {
  if (!tenantId) return "未绑定（历史码）";
  return tenantId === "*" ? "全局规则" : "租户 " + tenantId;
}

export function inviteStatusName(row: Row): string {
  if (row.state === "deleted") return "已删除";
  if (row.used_by) return "已使用";
  return row.state === "active" ? "可用" : "已暂停";
}

export function inviteStatusTone(row: Row): import('@xinyuzhou/admin-ui').BadgeTone {
  return row.state === 'active' && !row.used_by ? 'success' : 'neutral';
}
