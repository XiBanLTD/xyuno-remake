import { getActiveTarget, getTargetEpoch, beginTargetRead, type AdminTarget } from "../infra/target";
import { ApiError, object, str, type Row } from "../infra/api";

export async function authRequest(path: string, method: "GET" | "POST", token?: string, body?: Row, target: AdminTarget = getActiveTarget()): Promise<Row> {
  const epoch = getTargetEpoch();
  if (target.version !== "v1" || target.id !== getActiveTarget().id) throw new ApiError("此目标不支持管理账号认证接口。", 403, "target_auth_unsupported");
  if (import.meta.env.VITE_BUSINESS_DEMO === '1') {
    const { demoAuth } = await import("../../demo/admin-identity");
    const { DemoFailure } = await import("../../demo/state");
    try { return await demoAuth(path, method, token, body); }
    catch (error) {
      if (!(error instanceof DemoFailure)) throw error;
      if (error.status === 401 && token && path === "profile")
        window.dispatchEvent(new CustomEvent("business-admin-unauthorized", { detail: { token, targetId: target.id, epoch } }));
      throw new ApiError(error.message, error.status, error.code);
    }
  }
  const browserSession = method === 'POST' && (path.startsWith('login/') || path === 'me' || path === 'logout' || (path === 'profile' && body?.new_password));
  const read = method === "GET" ? beginTargetRead() : undefined;
  let response: Response;
  try {
    response = await fetch(target.authBase + path, {
      method,
      credentials: 'same-origin',
      headers: {
        ...(browserSession ? { 'X-XYUNO-Business-Session': '1' } : {}),
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: read?.signal ?? AbortSignal.timeout(30000),
    });
  } catch {
    throw new ApiError("未收到认证服务响应。", 0, "", {}, method !== "GET");
  }
  finally { read?.done(); }
  if (epoch !== getTargetEpoch()) throw new ApiError("当前管理会话已结束。", 0, "stale_target");
  if (response.status === 401 && token && path === "profile")
    window.dispatchEvent(new CustomEvent("business-admin-unauthorized", { detail: { token, targetId: target.id, epoch } }));
  if (!response.ok) {
    const retry = response.headers.get("Retry-After");
    const message = response.status === 401 ? "凭据无效或已过期。"
      : response.status === 403 ? "此账号没有运营管理权限。"
      : response.status === 429 ? (retry ? `请求过于频繁，请在 ${retry} 秒后重试。` : "请求过于频繁，请稍后重试。")
      : "认证服务暂不可用，请稍后重试。";
    const details = path === "profile" ? object(await response.json().catch(() => null)) : {};
    throw new ApiError(str(object(details.error).message) || message, response.status, "", {},
      method !== "GET" && (response.status >= 500 || response.status === 408), retry ?? "");
  }
  if (response.status === 204) return {};
  let result: Row;
  try {
    result = object(await response.json());
  } catch {
    throw new ApiError("无法读取认证服务响应。", response.status, "", {}, method !== "GET");
  }
  if (epoch !== getTargetEpoch()) throw new ApiError("当前管理会话已结束。", 0, "stale_target");
  return typeof result.code === "string" && "data" in result ? object(result.data) : result;
}

export function readSession(result: Row) {
  const token = result.session_token;
  const expires = Date.parse(str(result.expires_at));
  if (typeof token !== "string" || !token.trim() || !Number.isFinite(expires) || expires <= Date.now()) throw new ApiError("认证服务返回的会话无效。", 200, "invalid_session_response", {}, true);
  return { token, expires, ...(typeof result.demo_session_id === "string" && import.meta.env.VITE_BUSINESS_DEMO === "1" ? { demoSessionId: result.demo_session_id } : {}) };
}

export async function restoreSession() {
  try {
    const result = await authRequest('me', 'POST');
    return result.session_token === null ? undefined : readSession(result);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return undefined;
    throw error;
  }
}
