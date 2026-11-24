import { ApiError, object, str, type Row } from "./api";

export async function accountsRequest(token: string, path: string, body?: Row, signal?: AbortSignal) {
  if (import.meta.env.VITE_BUSINESS_DEMO === '1') {
    signal?.throwIfAborted();
    const { demoDirectory } = await import("../demo/admin-identity");
    const { DemoFailure } = await import("../demo/state");
    try { return await demoDirectory(token, path, body); }
    catch (error) {
      if (!(error instanceof DemoFailure)) throw error;
      if (error.status === 401) window.dispatchEvent(new CustomEvent("business-admin-unauthorized", { detail: token }));
      throw new ApiError(error.message, error.status, error.code);
    }
  }
  const deadline = AbortSignal.timeout(30000);
  let response: Response;
  let result: Row;
  try {
    response = await fetch("/api/admin-users" + path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body && JSON.stringify(body),
      cache: "no-store",
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    result = object(await response.json());
  } catch {
    throw new ApiError("未能读取管理员服务响应。", 0, "", {}, Boolean(body));
  }
  if (response.status === 401 && import.meta.env.VITE_ADMIN_AUTH_MODE !== "legacy") {
    window.dispatchEvent(new CustomEvent("business-admin-unauthorized", { detail: token }));
  }
  if (!response.ok) throw new ApiError(
    str(object(result.error).message) || "管理员服务请求失败。",
    response.status, str(object(result.error).code), {}, Boolean(body && (response.status >= 500 || response.status === 408)), response.headers.get("Retry-After") ?? "",
  );
  return result;
}

