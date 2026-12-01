import type { OperationDefinition } from "../../shared/operations/model";

export const invitationsLists: Record<string, OperationDefinition> = {
  "registration-invites": {
    columns: ["share_text", "policy_tenant_id", "state", "used_by", "created_at", "used_at"],
    statuses: [
    ["", "全部"], ["active", "可用"], ["used", "已使用"], ["paused", "已暂停"], ["deleted", "已删除"],
  ],
    actions: row => {
      const editable = !row.used_by && (row.state === "active" || row.state === "paused");
      return [
        { label: "编辑内容", enabled: editable },
        { label: "暂停邀请码", enabled: editable && row.state === "active" },
        { label: "恢复邀请码", enabled: editable && row.state === "paused" },
        { label: "删除邀请码", enabled: row.state !== "deleted" },
      ];
    },
  },
};
