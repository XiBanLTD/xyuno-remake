import { ApiError, str, type Row } from "../../infra/api";

/** Validate the old product/session contract before admitting its management identity. */
export function normalizeLegacySession(access: Row): Row {
  if (!["superadmin", "dealer", "admin"].includes(str(access.role)) ||
      (access.access !== undefined && access.access !== "review_tickets")) {
    throw new ApiError("旧服务返回的管理身份无效。", 403, "invalid_legacy_session");
  }
  return { ...access, legacy_restricted: access.access === "review_tickets" };
}
