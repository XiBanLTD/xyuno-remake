import { readJson, requestDeadline, sendRequest, uncertainStatus, withCallerSignal } from "@xinyuzhou/admin-ui/request";
import { getActiveTarget, getTargetEpoch, beginTargetRead, type AdminTarget } from "./target";
import { isLegacyAllowedRequest } from "../compat/v0/legacy-routes";
import { uncertainRequestMessage } from "@xinyuzhou/admin-ui/admin";

export type Value =
  | null
  | boolean
  | number
  | string
  | Value[]
  | { [key: string]: Value | undefined };
export type Row = { [key: string]: Value | undefined };
export const object = (value: unknown): Row =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : {};
export const rows = (value: unknown): Row[] =>
  Array.isArray(value) ? value.map(object) : [];
export const str = (value: unknown) => (value == null ? "" : String(value));
export type QueryValue = string | number | boolean | null | undefined;
export type Query = URLSearchParams | string | Readonly<Record<string, QueryValue>>;
/** Request path relative to an API base. The query uses URLSearchParams encoding, skips
 * null/undefined entries and keeps explicit empty strings; "?" is added only when non-empty. */
export function apiPath(path: string, query?: Query): string {
  const search = query === undefined ? ""
    : typeof query === "string" ? query
    : query instanceof URLSearchParams ? query.toString()
    : new URLSearchParams(Object.entries(query).flatMap(([key, value]) => value == null ? [] : [[key, String(value)]])).toString();
  return search ? path + "?" + search : path;
}
export class ApiError extends Error {
  constructor(
    message: string,
    public status = 0,
    public code = "",
    public details: Row = {},
    public uncertain = false,
    public retryAfter = "",
  ) {
    super(uncertainRequestMessage(message, uncertain && status !== 409 && status !== 429));
  }
}
/** 请求期间目标被切换或会话结束时抛出；此时的响应不得再用于当前界面。 */
export function assertSameEpoch(epoch: number) {
  if (epoch !== getTargetEpoch()) throw new ApiError("当前管理会话已结束。", 0, "stale_target");
}
/** 通知认证层某个凭据被服务端判为无效；认证层按目标与 epoch 决定是否处理。 */
export function announceUnauthorized(detail: { token: string; targetId: string; epoch: number }) {
  window.dispatchEvent(new CustomEvent("business-admin-unauthorized", { detail }));
}
const pending = new Map<string, string>();
const uncertain = uncertainStatus(500, [408, 409, 429]);
/**
 * 业务管理接口请求。差异显式声明：
 * - 非 GET 使读取快照失效；校验目标未切换、已配置，v0 只允许白名单请求；
 * - 无 operationKey 的写请求按「目标、epoch、去空白 token、路径、方法、body」记录指纹，结果未知时重试沿用同一幂等键；
 * - 凭据 v0 为 omit、其余 same-origin，redirect:error，Authorization 使用去空白的 token，始终带 Content-Type；
 * - 外部 signal 与截止信号合并，GET 的截止信号是目标读取信号，其余为 30 秒超时；
 * - 结果未知＝写请求且 5xx 或 408、409、429；409 与 429 不追加「待核实」提示；
 * - 信封需字符串 code、message 且有 data；X-Current-Revision 写入 details.revision；
 * - 401 在目标未过期时派发认证事件；响应前后各检查一次 epoch，响应前还检查目标 id。
 */
export function adminRequest(
  token: string,
  path: string,
  method = "GET",
  body?: Row,
  operationKey?: string,
  target: AdminTarget = getActiveTarget(),
  signal?: AbortSignal,
): Promise<Row> {
  const write = method !== "GET";
  return sendRequest({
    invalidatesReads: write,
    prepare: () => {
      const epoch = getTargetEpoch();
      if (target.id !== getActiveTarget().id) throw new ApiError("当前管理目标已切换。", 0, "stale_target");
      if (!target.configured) throw new ApiError("此管理目标尚未配置。", 503, "target_unconfigured");
      if (target.version === "v0" && !isLegacyAllowedRequest(method, path))
        throw new ApiError("旧环境不支持此操作。", 403, "legacy_unsupported");
      const fingerprint =
        method === "GET" || operationKey ? "" : JSON.stringify([target.id, epoch, token.trim(), path, method, body]);
      const requestId = operationKey ?? (fingerprint
        ? pending.get(fingerprint) || crypto.randomUUID()
        : "");
      if (fingerprint) pending.set(fingerprint, requestId);
      const read = method === "GET" ? beginTargetRead() : undefined;
      return {
        ctx: { epoch, fingerprint },
        release: () => read?.done(),
        request: () => ({
          url: target.productBase + path,
          init: {
            method,
            headers: {
              Authorization: "Bearer " + token.trim(),
              "Content-Type": "application/json",
              ...(requestId ? { "Idempotency-Key": requestId } : {}),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            cache: "no-store",
            signal: withCallerSignal(signal, requestDeadline(read)),
            credentials: target.version === "v0" ? "omit" : "same-origin",
            redirect: "error",
          },
        }),
      };
    },
    transportError: () => new ApiError("未收到服务响应。", 0, "network_error", {}, write),
    current: ({ epoch }) => {
      if (epoch !== getTargetEpoch() || target.id !== getActiveTarget().id) throw new ApiError("当前管理会话已结束。", 0, "stale_target");
    },
    unauthorized: ({ epoch }) => {
      if (typeof window !== "undefined") announceUnauthorized({ token, targetId: target.id, epoch });
    },
    settle: async ({ epoch, fingerprint }, response) => {
      const result = object(await readJson(response, () => new ApiError(
        response.status >= 500 ? `服务暂不可用（HTTP ${response.status}），请稍后重试。` : "无法读取服务响应。",
        response.status,
        "invalid_response",
        {},
        write,
      )));
      const enveloped = typeof result.code === "string" && typeof result.message === "string" && "data" in result;
      const unknownOutcome = !response.ok && uncertain(response.status);
      if (fingerprint && !unknownOutcome) pending.delete(fingerprint);
      if (!response.ok) {
        const error = enveloped ? { code: result.code, message: result.message } as Row : object(result.error);
        const revision = response.headers.get("X-Current-Revision");
        if (revision && /^\d+$/.test(revision)) error.revision = Number(revision);
        throw new ApiError(
          str(error.message) || "管理操作失败",
          response.status,
          str(error.code),
          error,
          write && unknownOutcome,
          response.headers.get("Retry-After") || "",
        );
      }
      assertSameEpoch(epoch);
      return enveloped ? object(result.data) : result;
    },
  });
}
export function decimalUnits(value: string, scale = 6): number {
  if (!new RegExp(`^\\d+(?:\\.\\d{0,${scale}})?$`).test(value))
    throw new Error(`请输入非负数字，最多 ${scale} 位小数。`);
  const [whole, fraction = ""] = value.split(".");
  const integer =
    BigInt(whole) * 10n ** BigInt(scale) +
    BigInt(fraction.padEnd(scale, "0") || "0");
  if (integer > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error("金额超出可提交范围。");
  return Number(integer);
}
export function decimal(value: unknown, scale = 6): string {
  const raw = str(value) || "0";
  if (!/^-?\d+$/.test(raw)) return raw;
  const n = BigInt(raw),
    sign = n < 0n ? "-" : "",
    abs = n < 0n ? -n : n,
    base = 10n ** BigInt(scale);
  return sign + abs / base + "." + String(abs % base).padStart(scale, "0");
}
export function download(
  name: string,
  text: string,
  type = "text/plain;charset=utf-8",
) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
