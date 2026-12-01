import type { OperationDefinition } from "../../shared/operations/model";

export const contentLists: Record<string, OperationDefinition> = {
  "reviews": {
    columns: ["account_name", "size_summary", "status", "requested_visibility", "created_at", "approved_at"],
    statuses: [
    ["pending", "待审"],
    ["approved", "通过"],
    ["rejected", "驳回"],
    ["cancelled", "撤回"],
  ],
  },
  "publications": {
    columns: ["account_name", "size_summary", "status", "age_rating", "revision"],
    statuses: [
    ["published", "已上架"],
    ["withdrawn", "已下架"],
  ],
    actions: row => [{ label: "下架作品", enabled: (row.review_status || row.status) === "published" }],
  },
  "creators": {
    columns: ["account_name", "statement", "status", "created_at", "approved_at"],
    statuses: [
    ["", "全部"],
    ["pending", "待审"],
    ["approved", "通过"],
    ["rejected", "驳回"],
  ],
  },
  "reports": {
    columns: ["target_type", "reason", "status", "created_at", "approved_at"],
    statuses: [
    ["", "全部"],
    ["open", "待处理"],
    ["resolved", "已处理"],
  ],
  },
};
