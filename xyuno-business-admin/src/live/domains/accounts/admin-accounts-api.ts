import { requestDeadline, sendRequest, uncertainStatus, withCallerSignal } from "@xinyuzhou/admin-ui/request";
import { adminUsersBase, getActiveTarget, getTargetEpoch, beginTargetRead } from "../../infra/target";
import { ApiError, announceUnauthorized, assertSameEpoch, object, str, type Row } from "../../infra/api";

const uncertain = uncertainStatus(500, [408]);

/**
 * 管理员账号目录请求。差异显式声明：
 * - 写请求＝有 body（GET 与否由 body 决定，method 只在有 body 时生效）；
 * - Authorization 原样使用 token；无 credentials、redirect 选项；
 * - 响应体在传输阶段读取，任何读取失败（含非 JSON 的 5xx）都按状态 0 的失败处理；
 * - 结果未知＝写请求且 5xx 或 408；不解包信封；
 * - 401 派发认证事件，legacy 认证模式除外。
 */
export function accountsRequest(token: string, path: string, body?: Row, signal?: AbortSignal, method: "POST" | "PATCH" = "POST"): Promise<Row> {
  const write = Boolean(body);
  return sendRequest({
    invalidatesReads: write,
    prepare: () => {
      const target = getActiveTarget();
      const epoch = getTargetEpoch();
      if (target.version !== "v1") throw new ApiError("旧环境不提供新版管理账号目录。", 403, "target_directory_unsupported");
      const read = !body ? beginTargetRead() : undefined;
      const deadline = requestDeadline(read);
      return {
        ctx: { target, epoch },
        release: () => read?.done(),
        request: () => ({
          url: adminUsersBase + path,
          init: {
            method: body ? method : "GET",
            headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
            body: body && JSON.stringify(body),
            cache: "no-store",
            signal: withCallerSignal(signal, deadline),
          },
        }),
      };
    },
    readInTransport: async response => object(await response.json()),
    transportError: () => new ApiError("未能读取管理员服务响应。", 0, "", {}, write),
    current: ({ epoch }) => assertSameEpoch(epoch),
    unauthorized: ({ target, epoch }) => {
      if (import.meta.env.VITE_ADMIN_AUTH_MODE !== "legacy") announceUnauthorized({ token, targetId: target.id, epoch });
    },
    settle: (_, response, result) => {
      if (!response.ok) throw new ApiError(
        str(object(result.error).message) || "管理员服务请求失败。",
        response.status, str(object(result.error).code), {}, write && uncertain(response.status), response.headers.get("Retry-After") ?? "",
      );
      return result;
    },
  });
}
