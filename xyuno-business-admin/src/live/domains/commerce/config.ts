import type { OperationDefinition } from "../../shared/operations/model";

export const commerceLists: Record<string, OperationDefinition> = {
  "catalog": {
    columns: ["kind", "price", "enabled"],
    actions: row => [{ label: "编辑", enabled: true }, { label: "上架", enabled: !row.enabled }, { label: "下架", enabled: !!row.enabled }],
  },
  "activities": {
    columns: [
    "primary_reward",
    "secondary_reward",
    "starts_at",
    "ends_at",
    "enabled",
  ],
    actions: row => [{ label: "编辑", enabled: true }, { label: "上架", enabled: !row.enabled }, { label: "下架", enabled: !!row.enabled }],
  },
  "participations": {
    columns: ["activity_id", "account_name", "review_status"],
    statuses: [
    ["", "全部"],
    ["pending", "待审"],
    ["approved", "通过"],
    ["rejected", "驳回"],
  ],
    actions: row => [{ label: "通过审核", enabled: (row.review_status || row.status) === "pending" }, { label: "驳回", enabled: (row.review_status || row.status) === "pending" }],
  },
  "earnings": {
    columns: ["account_id", "amount", "available_at", "status"],
    statuses: [
    ["", "全部"],
    ["ready", "可结算"],
    ["pending", "待结算"],
    ["settled", "已结算"],
    ["cancelled", "已撤销"],
  ],
    actions: row => [{ label: "确认结算", enabled: (row.review_status || row.status) === "pending" }],
  },
  "withdrawals": {
    columns: ["account_id", "amount", "status"],
    statuses: [
    ["", "全部"],
    ["pending", "待审"],
    ["completed", "已完成"],
    ["rejected", "驳回"],
  ],
    actions: row => [{ label: "沙箱通过", enabled: (row.review_status || row.status) === "pending" }, { label: "驳回", enabled: (row.review_status || row.status) === "pending" }],
  },
};
