import { adminRequest, ApiError, apiPath, rows, str, type Row } from "../../infra/api";
import { legacyOperationListPath } from "../../compat/v0/shared-operations";
import type { QueryPatch } from "../../infra/query";
import type { useUrlListPaging } from "../../shared/lists/list-pagination";

export function customerQueryPatch(patch: QueryPatch): QueryPatch {
  return "cursor" in patch && !("page" in patch) ? { ...patch, page: undefined } : patch;
}
export function getCustomerPaging(enabled: boolean, legacy: boolean, query: Record<string, string>,
  setQuery: (patch: QueryPatch) => void, cursorPaging: ReturnType<typeof useUrlListPaging>) {
  const numbered = enabled && !legacy && !query.cursor;
  const requestedPage = Number(query.page ?? 1);
  const accountPage = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  function goToAccountPage(page:number) {
    setQuery({page:page===1 ? undefined : String(page),cursor:undefined,record:undefined});
  }
  const paging = numbered ? {...cursorPaging, page:accountPage, hasPrevious:accountPage>1,
    previous:()=>goToAccountPage(accountPage-1), next:()=>goToAccountPage(accountPage+1),first:()=>goToAccountPage(1)} : cursorPaging;
  return { numbered, accountPage, goToAccountPage, paging };
}
export type CustomerExport = { filename: string; csv: string };
export async function readCustomerExport(token: string, legacy: boolean, query: Record<string, string>,
  status: string, queryKey: string, pageSize: number): Promise<CustomerExport> {
  const params = new URLSearchParams(legacy
    ? legacyOperationListPath("accounts", { ...query, status }, "", pageSize).split("?")[1]
    : queryKey);
  params.delete("cursor");
  params.delete("page");
  const result = await adminRequest(token, apiPath("product/accounts/export", params));
  if (typeof result.filename !== "string" || typeof result.csv !== "string")
    throw new ApiError("客户导出响应不完整，请重新导出。", 0, "invalid_response");
  return { filename: result.filename, csv: result.csv };
}
export async function readEarlierCustomerDays(token: string, detail: Row): Promise<Row> {
  const result = await adminRequest(token, apiPath("product/accounts/" + encodeURIComponent(str(detail.id)),
    { before: str(detail.next_day) }));
  return { ...result, days: [...rows(detail.days), ...rows(result.days)] };
}
