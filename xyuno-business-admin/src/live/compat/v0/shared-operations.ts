import { adminRequest, apiPath, object, rows, str, type Row } from "../../infra/api";
import { legacyPage, legacyResourcePath } from "./legacy-product";

/** These modules mount the same OperationsPage in both versions. Data stays on the old authority. */
export const sharedLegacyOperationModules = new Set([
  "work-categories", "recommended-tags",
  "accounts", "tickets", "reviews", "publications", "catalog", "activities", "participations", "earnings", "withdrawals",
]);
export const legacyOperationAmounts = new Set(["price", "primary_reward", "secondary_reward", "amount"]);
export function legacyOperationListPath(module: string, query: Record<string, string>, cursor: string, limit: number) {
  return legacyResourcePath(module, { ...query, limit: String(limit) }, cursor);
}
export function adaptLegacyOperationList(result: Row): Row {
  const page = legacyPage(result);
  return { ...result, items: page.items, next_cursor: page.nextCursor };
}
export function legacyOperationRow(module: string, row: Row): Row {
  // The old API has no work-order links. Do not infer v1 support/publication workflows from an absent flag.
  return { ...row, can_open_work_order: module === "reviews" ? row.can_open_work_order === true : false, can_create_work_order: false,
    ...(module === "publications" && !row.snapshot ? { snapshot: { name: row.name, kind: row.kind, content: object(row.content) } } : {}),
  };
}
export function legacyOperationActions(module: string, row: Row): { label: string; enabled: boolean }[] {
  const pending = str(row.review_status || row.status) === "pending";
  if (module === "catalog" || module === "activities") return [
    { label: "编辑", enabled: true }, { label: "上架", enabled: !row.enabled }, { label: "下架", enabled: !!row.enabled },
  ];
  if (module === "participations" || module === "withdrawals") return [
    { label: module === "withdrawals" ? "沙箱通过" : "通过审核", enabled: pending },
    { label: "驳回", enabled: pending },
  ];
  if (module === "earnings") return [{ label: "确认结算", enabled: pending && Date.parse(str(row.available_at)) <= Date.now() }];
  if (module === "publications") return [{ label: "下架作品", enabled: row.status === "published" }];
  return [];
}

/** Link the unchanged legacy review identity to the remake's workflow runtime. */
export async function linkLegacyReviews(token: string, records: Row[]): Promise<Row[]> {
  if (!records.length) return records;
  const query = new URLSearchParams({ ids: records.map(row => str(row.id)).join(",") });
  const result = await adminRequest(token, apiPath("product/review-links", query));
  if (!Array.isArray(result.items)) throw Error("作品审核工单关联响应无效。");
  const links = new Map(rows(result.items).map(row => [str(row.id), row]));
  return records.map(row => ({ ...row, ...links.get(str(row.id)) }));
}
