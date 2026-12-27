import { sendRequest, uncertainStatus, requestDeadline } from "@xinyuzhou/admin-ui/request";
import { getActiveTarget, getTargetEpoch, beginTargetRead, type AdminTarget } from "../infra/target";
import { ApiError, announceUnauthorized, assertSameEpoch, object, str, type Row } from "../infra/api";

const uncertain = uncertainStatus(500, [408]);

/**
 * 管理账号认证请求。差异显式声明：
 * - 不使读取快照失效；只接受 v1 目标；不接受外部 signal；
 * - token 原样放入 Authorization，有 body 才带 Content-Type；设 credentials，不设 redirect；
 * - 登录、me、logout、改密 profile 的 POST 带浏览器会话头；
 * - 失败文案按状态固定，仅 profile 读取响应体中的 error.message；
 * - 结果未知＝写请求且 5xx 或 408；204 返回空对象；信封需 code 为字符串且有 data；
 * - 401 只对带 token 的 profile 请求派发认证事件；响应前后各检查一次 epoch。
 */
export function authRequest(path: string, method: "GET" | "POST", token?: string, body?: Row, target: AdminTarget = getActiveTarget()): Promise<Row> {
  const write = method !== "GET";
  return sendRequest({
    invalidatesReads: false,
    prepare: () => {
      const epoch = getTargetEpoch();
      if (target.version !== "v1" || target.id !== getActiveTarget().id) throw new ApiError("此目标不支持管理账号认证接口。", 403, "target_auth_unsupported");
      const browserSession = method === 'POST' && (path.startsWith('login/') || path === 'me' || path === 'logout' || (path === 'profile' && body?.new_password));
      const read = method === "GET" ? beginTargetRead() : undefined;
      return {
        ctx: { epoch },
        release: () => read?.done(),
        request: () => ({
          url: target.authBase + path,
          init: {
            method,
            credentials: 'same-origin',
            headers: {
              ...(browserSession ? { 'X-XYUNO-Business-Session': '1' } : {}),
              ...(token ? { Authorization: "Bearer " + token } : {}),
              ...(body ? { "Content-Type": "application/json" } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
            cache: "no-store",
            signal: requestDeadline(read),
          },
        }),
      };
    },
    transportError: () => new ApiError("未收到认证服务响应。", 0, "", {}, write),
    current: ({ epoch }) => assertSameEpoch(epoch),
    unauthorized: ({ epoch }) => {
      if (token && path === "profile") announceUnauthorized({ token, targetId: target.id, epoch });
    },
    settle: async ({ epoch }, response) => {
      if (!response.ok) {
        const retry = response.headers.get("Retry-After");
        const message = response.status === 401 ? "凭据无效或已过期。"
          : response.status === 403 ? "此账号没有运营管理权限。"
          : response.status === 429 ? (retry ? `请求过于频繁，请在 ${retry} 秒后重试。` : "请求过于频繁，请稍后重试。")
          : "认证服务暂不可用，请稍后重试。";
        const details = path === "profile" ? object(await response.json().catch(() => null)) : {};
        throw new ApiError(str(object(details.error).message) || message, response.status, "", {},
          write && uncertain(response.status), retry ?? "");
      }
      if (response.status === 204) return {};
      let result: Row;
      try {
        result = object(await response.json());
      } catch {
        throw new ApiError("无法读取认证服务响应。", response.status, "", {}, write);
      }
      assertSameEpoch(epoch);
      return typeof result.code === "string" && "data" in result ? object(result.data) : result;
    },
  });
}

export function readSession(result: Row) {
  const token = result.session_token;
  const expires = Date.parse(str(result.expires_at));
  if (typeof token !== "string" || !token.trim() || !Number.isFinite(expires) || expires <= Date.now()) throw new ApiError("认证服务返回的会话无效。", 200, "invalid_session_response", {}, true);
  return { token, expires };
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
