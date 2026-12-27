import { invalidateReadSnapshots } from "./read-snapshots";

/**
 * 管理端请求客户端共用的发送流程。
 *
 * 核心只固定「失效读取快照 → 前置检查与组装 → 传输 → 过期检查 → 401 → 结算」这条顺序。
 * 各客户端（adminRequest、authRequest、accountsRequest、AdminClient）在各自的
 * RequestPlan 中显式声明差异：结果未知判定、401 处理、超时、credentials/redirect、
 * 错误信封解析、信号合并等。这些差异是历史行为，合并时逐项保留，不在此统一。
 */
export type PreparedRequest<Ctx> = {
  ctx: Ctx;
  /** 在传输的 try 内调用：序列化请求体、合成信号等抛出的异常与网络失败同样处理。 */
  request: () => { url: string; init: RequestInit };
  /** 传输结束（无论成败）后释放，例如目标读取登记。 */
  release?: () => void;
};

export type RequestPlan<Ctx, Pre, Result> = {
  /** 写请求使读取快照失效：发起前与传输结束后各一次（前置检查失败时只有发起前那次）。 */
  invalidatesReads: boolean;
  /** 前置检查与请求组装；抛出则不发请求。 */
  prepare: () => PreparedRequest<Ctx>;
  /** 与 fetch 同一 try 读取响应体：这里的失败与网络失败走同一个 transportError。 */
  readInTransport?: (response: Response) => Promise<Pre>;
  /** 把传输失败映射为要抛出的值。 */
  transportError: (ctx: Ctx, error: unknown) => unknown;
  /** 传输结束后检查会话或目标是否已过期，过期则抛出；先于 401 处理。 */
  current?: (ctx: Ctx) => void;
  /** 响应为 401 时调用（是否派发事件或回调由各客户端决定）。 */
  unauthorized?: (ctx: Ctx, response: Response) => void;
  /** 其余响应处理：读取响应体、映射错误、解包信封。 */
  settle: (ctx: Ctx, response: Response, pre: Pre) => Result | Promise<Result>;
};

export async function sendRequest<Ctx, Pre, Result>(plan: RequestPlan<Ctx, Pre, Result>): Promise<Result> {
  if (plan.invalidatesReads) invalidateReadSnapshots();
  const { ctx, request, release } = plan.prepare();
  let response: Response;
  let pre: Pre | undefined;
  try {
    const { url, init } = request();
    response = await fetch(url, init);
    pre = await plan.readInTransport?.(response);
  } catch (error) {
    throw plan.transportError(ctx, error);
  } finally {
    release?.();
    if (plan.invalidatesReads) invalidateReadSnapshots();
  }
  plan.current?.(ctx);
  if (response.status === 401) plan.unauthorized?.(ctx, response);
  return plan.settle(ctx, response, pre as Pre);
}

/** 管理端请求的默认超时。 */
export const requestTimeoutMs = 30000;

/** GET 使用目标读取信号（自带超时），其余请求使用固定超时。 */
export const requestDeadline = (read?: { signal: AbortSignal }) => read?.signal ?? AbortSignal.timeout(requestTimeoutMs);

/** 调用方传入的 signal 与截止信号合并；未传入时直接使用截止信号。 */
export const withCallerSignal = (caller: AbortSignal | undefined, deadline: AbortSignal) =>
  caller ? AbortSignal.any([caller, deadline]) : deadline;

/** 结果未知的失败状态：不小于 `atLeast` 的状态码，或在 `also` 中的状态码。 */
export const uncertainStatus = (atLeast: number, also: readonly number[] = []) => (status: number) =>
  status >= atLeast || also.includes(status);

/** 读取 JSON 响应体；失败时抛出 `invalid()` 给出的值。 */
export async function readJson(response: Response, invalid: () => unknown): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw invalid();
  }
}
