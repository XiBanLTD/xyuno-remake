import { invalidateReadSnapshots } from "@xinyuzhou/admin-ui";
import { adminUsersBase, getActiveTarget, getTargetEpoch, beginTargetRead } from "../../infra/target";
import { ApiError, object, str, type Row } from "../../infra/api";

export async function accountsRequest(token: string, path: string, body?: Row, signal?: AbortSignal, method: "POST" | "PATCH" = "POST") {
  if (body) invalidateReadSnapshots();
  const target = getActiveTarget();
  const epoch = getTargetEpoch();
  if (target.version !== "v1") throw new ApiError("旧环境不提供新版管理账号目录。", 403, "target_directory_unsupported");
  const read = !body ? beginTargetRead() : undefined;
  const deadline = read?.signal ?? AbortSignal.timeout(30000);
  let response: Response;
  let result: Row;
  try {
    response = await fetch(adminUsersBase + path, {
      method: body ? method : "GET",
      headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body && JSON.stringify(body),
      cache: "no-store",
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    result = object(await response.json());
  } catch {
    throw new ApiError("未能读取管理员服务响应。", 0, "", {}, Boolean(body));
  }
  finally { read?.done(); if (body) invalidateReadSnapshots(); }
  if (epoch !== getTargetEpoch()) throw new ApiError("当前管理会话已结束。", 0, "stale_target");
  if (response.status === 401 && import.meta.env.VITE_ADMIN_AUTH_MODE !== "legacy") {
    window.dispatchEvent(new CustomEvent("business-admin-unauthorized", { detail: { token, targetId: target.id, epoch } }));
  }
  if (!response.ok) throw new ApiError(
    str(object(result.error).message) || "管理员服务请求失败。",
    response.status, str(object(result.error).code), {}, Boolean(body && (response.status >= 500 || response.status === 408)), response.headers.get("Retry-After") ?? "",
  );
  return result;
}

