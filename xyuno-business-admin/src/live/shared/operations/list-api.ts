import { adminRequest, ApiError, type Row } from "../../infra/api";
import { adaptLegacyOperationList, legacyOperationRow, linkLegacyReviews } from "../../compat/v0/shared-operations";

/** Envelope shared by these list endpoints; domain-specific fields remain on their records. */
export type OperationRecord = Row & { id: string | number };
export type PriceRecord = Row & { model: string };
export type OperationListPage<T extends Row = OperationRecord> = Row & {
  items: T[];
  next_cursor?: string | null;
  total?: number;
  page?: number;
};
export type OperationPage = { data: Row; records: Row[] };

function invalidList(field: string): never {
  throw new ApiError(`列表响应的 ${field} 格式无效，请重新读取。`, 0, "invalid_response");
}
function record(value: unknown): value is Row {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Validate once at the HTTP/legacy-adapter boundary, before updating list state. */
export function decodeOperationList(module: string, data: Row): OperationListPage<OperationRecord | PriceRecord> {
  const entries = module === "prices" ? data.items ?? data.prices : data.items;
  if (!Array.isArray(entries)) invalidList("items");
  for (const entry of entries) {
    if (!record(entry)) invalidList("items");
    if (module === "prices") {
      if (typeof entry.model !== "string" || !entry.model) invalidList("model");
    } else if (!(typeof entry.id === "string" && entry.id.length > 0) &&
      !(typeof entry.id === "number" && Number.isSafeInteger(entry.id))) invalidList("id");
  }
  if (data.next_cursor != null && typeof data.next_cursor !== "string") invalidList("next_cursor");
  if (data.total != null && (typeof data.total !== "number" || !Number.isSafeInteger(data.total) || data.total < 0)) invalidList("total");
  if (data.page != null && (typeof data.page !== "number" || !Number.isSafeInteger(data.page) || data.page < 1)) invalidList("page");
  return { ...data, items: entries } as OperationListPage<OperationRecord | PriceRecord>;
}

export async function readOperationPage(token: string, module: string, path: string, legacy: boolean): Promise<OperationPage> {
  const response = await adminRequest(token, path);
  if (module === "billing" || module === "cdk") return { data: response, records: [] };
  const data = decodeOperationList(module, legacy ? adaptLegacyOperationList(response) : response);
  const records = legacy && module === "reviews" ? await linkLegacyReviews(token, data.items) : data.items;
  return { data, records: legacy ? records.map(row => legacyOperationRow(module, row)) : records };
}
