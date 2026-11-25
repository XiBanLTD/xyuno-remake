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
const pending = new Map<string, string>();
export async function adminRequest(
  token: string,
  path: string,
  method = "GET",
  body?: Row,
  operationKey?: string,
): Promise<Row> {
  const fingerprint =
    method === "GET" || operationKey ? "" : JSON.stringify([token.trim(), path, method, body]);
  const requestId = operationKey ?? (fingerprint
    ? pending.get(fingerprint) || crypto.randomUUID()
    : "");
  if (fingerprint) pending.set(fingerprint, requestId);
  if (import.meta.env.VITE_BUSINESS_DEMO === '1') {
    const { demoProductRequest } = await import('../demo/product');
    try {
      return await demoProductRequest(token.trim(), path, method, body, requestId);
    } catch (error) {
      const failure = error as Error & {status?: number; code?: string};
      if (failure.status === 401 && typeof window !== 'undefined')
        window.dispatchEvent(new CustomEvent('business-admin-unauthorized', {detail:token}));
      throw new ApiError(failure.message, failure.status ?? 400, failure.code ?? 'demo_failed');
    } finally {
      if (fingerprint) pending.delete(fingerprint);
    }
  }
  let response: Response;
  try {
    response = await fetch("/admin/v1/" + path, {
      method,
      headers: {
        Authorization: "Bearer " + token.trim(),
        "Content-Type": "application/json",
        ...(requestId ? { "Idempotency-Key": requestId } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw new ApiError(
      "未收到服务响应。",
      0,
      "network_error",
      {},
      method !== "GET",
    );
  }
  if (response.status === 401 && typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent("business-admin-unauthorized", { detail: token }));
  let result: Row;
  try {
    result = object(await response.json());
  } catch {
    throw new ApiError(
      response.status >= 500 ? `服务暂不可用（HTTP ${response.status}），请稍后重试。` : "无法读取服务响应。",
      response.status,
      "invalid_response",
      {},
      method !== "GET",
    );
  }
  const enveloped = typeof result.code === "string" && typeof result.message === "string" && "data" in result;
  const uncertain =
    !response.ok &&
    (response.status >= 500 || [408, 409, 429].includes(response.status));
  if (fingerprint && !uncertain) pending.delete(fingerprint);
  if (!response.ok) {
    const error = enveloped ? { code: result.code, message: result.message } as Row : object(result.error);
    const revision = response.headers.get("X-Current-Revision");
    if (revision && /^\d+$/.test(revision)) error.revision = Number(revision);
    throw new ApiError(
      str(error.message) || "管理操作失败",
      response.status,
      str(error.code),
      error,
      method !== "GET" && uncertain,
      response.headers.get("Retry-After") || "",
    );
  }
  return enveloped ? object(result.data) : result;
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
