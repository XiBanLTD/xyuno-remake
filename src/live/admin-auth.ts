import { ApiError, object, str, type Row } from "./api";

export async function authRequest(path: string, method: "GET" | "POST", token?: string, body?: Row): Promise<Row> {
  let response: Response;
  try {
    response = await fetch("/api/admin-auth/" + path, {
      method,
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw new ApiError("未收到认证服务响应，请检查连接后重试。");
  }
  if (!response.ok) {
    const retry = response.headers.get("Retry-After");
    const message = response.status === 401 ? "凭据无效或已过期。"
      : response.status === 403 ? "此账号没有运营管理权限。"
      : response.status === 429 ? (retry ? `请求过于频繁，请在 ${retry} 秒后重试。` : "请求过于频繁，请稍后重试。")
      : "认证服务暂不可用，请稍后重试。";
    throw new ApiError(message, response.status);
  }
  if (response.status === 204) return {};
  const result = object(await response.json());
  return typeof result.code === "string" && "data" in result ? object(result.data) : result;
}

export function readSession(result: Row) {
  const token = str(result.session_token);
  const expires = Date.parse(str(result.expires_at));
  if (!token || !Number.isFinite(expires) || expires <= Date.now()) throw new Error("认证服务返回的会话无效。");
  return { token, expires };
}
