import type { OperationDefinition } from "../../shared/operations/model";

export const supportLists: Record<string, OperationDefinition> = {
  "tickets": {
    columns: ["account_name", "status", "is_read", "updated_at", "approved_at"],
    statuses: [["", "全部"], ["open", "待处理"], ["answered", "已回复"], ["closed", "已关闭"]],
  },
};
