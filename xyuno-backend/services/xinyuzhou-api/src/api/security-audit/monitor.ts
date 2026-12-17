import type { AdminRequest } from "../router.js";
import { legacyAsync } from "../failures.js";
import { BusinessError } from "../errors.js";

export const moderationMonitorPath = /^\/admin\/v1\/product\/security-audit\/monitor\/?$/;
export function moderationMonitorAdmin(input: AdminRequest, read: (providerDays:1|7|30) => Promise<unknown>) {
  return legacyAsync(async () => {
    if (input.method !== "GET") throw new BusinessError(404,"not_found","审核运行监控接口不存在。");
    if (input.actor.role !== "superadmin") throw new BusinessError(403,"permission_denied","没有审核运行监控权限。");
    const query = input.url.searchParams, days = query.get("provider_days") ?? "1";
    if ([...query].length>1 || [...query.keys()].some(key=>key!=="provider_days") || !["1","7","30"].includes(days))
      throw new BusinessError(400,"invalid_query","请选择近 24 小时、7 天或 30 天。");
    return read(Number(days) as 1|7|30);
  });
}
