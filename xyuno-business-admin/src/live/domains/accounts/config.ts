import type { OperationDefinition } from "../../shared/operations/model";

export const customersLists: Record<string, OperationDefinition> = {
  "accounts": {
    columns: [
    "is_beta",
    "xiaohongshu_id",
    "product_status",
    "registration_source",
    "used_data_bytes",
    "online_ms",
    "last_active_at",
  ],
    statuses: [
    ["", "全部"],
    ["active", "正常"],
    ["suspended", "已停用"],
    ["deactivated", "已注销"],
  ],
  },
};

export const accountFacets: Record<string, [string, readonly (readonly [string,string])[]]> = {
  product_status: ["status", customersLists.accounts.statuses!.filter(([value]) => value)],
  is_beta: ["beta", [["true","内测"],["false","普通"]]],
  registration_source: ["sources", [["xiaohongshu","小红书"],["invitation","邀请码"],["admin","后台创建"],["unknown","未填写"]]],
};
