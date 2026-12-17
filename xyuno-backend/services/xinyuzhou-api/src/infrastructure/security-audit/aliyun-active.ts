import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import type { ModerationLane, ModerationQuota } from "../../business/ports/moderation-quota.js";
import type { ModerationProviderCall } from "../../business/ports/moderation-monitor.js";
import type { ModerationFailure, ModerationInput, ModerationResult, TextDetector } from "../../business/moderation/service.js";

const regions = new Set(["cn-shanghai", "cn-beijing", "cn-hangzhou", "cn-shenzhen", "cn-chengdu", "cn-hongkong", "cn-hangzhou-finance", "ap-southeast-1"]);
const vpcRegions = new Set(["cn-shanghai", "cn-beijing", "cn-hangzhou", "cn-shenzhen", "ap-southeast-1"]);
const services = new Set(["query_security_check_pro", "response_security_check_pro", "text_img_security_check", "file_security_sync_check", "text_file_sec_sync_check"]);
const levels = ["NONE", "R0", "LOW", "R1", "MEDIUM", "HIGH", "R2", "R3", "R4"];
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

interface Config {
  region: string;
  accountId: string;
  accessKeyId: string;
  accessKeySecret: string;
  securityToken?: string;
  network?: string;
}
export interface AliyunGuardInput {
  serviceCode: string;
  dataId: string;
  content: { text?: string; imageUrl?: string; fileUrl?: string };
  signal?: AbortSignal;
  lane?: ModerationLane;
}
type Action = "MultiModalGuard" | "MultiModalGuardAsync" | "MultiModalGuardAsyncResult";
type Reply =
  | {requestId: string; data?: GuardData; failure?: never}
  | {requestId: string | null; failure: ModerationFailure; data?: never; retryAfterMs?: number};
interface GuardRuntime {
  quota: ModerationQuota;
  observeProvider?: (entry: ModerationProviderCall) => void;
}
type Transport = (url: string, options: RequestInit) => Promise<Response>;

const audioService = "audio_security_check";
type Evidence = Pick<ModerationResult, "provider" | "provider_account_id" | "region" | "service_code" | "provider_data_id">;
interface GuardMatch { Label?: unknown; label?: unknown; Level?: unknown; level?: unknown }
interface GuardDetail { Level?: unknown; level?: unknown; Result?: GuardMatch[]; result?: GuardMatch[] }
interface GuardData {
  DataId?: unknown;
  TaskId?: unknown;
  Suggestion?: unknown;
  Detail?: GuardDetail[];
  AudioResult?: { SliceNum?: number; SliceDetails?: {Detail?: GuardDetail[]}[]; sliceDetails?: {Detail?: GuardDetail[]}[] };
}
const providerId = (value: unknown) => typeof value === "string" && /^[\w.-]{1,200}$/.test(value) ? value : null;
function unknownResult(evidence: Evidence, request_id: string | null): ModerationResult {
  return {...evidence, suggestion: "unconfirmed", risk_level: null, labels: [], request_id};
}
function failureResult(evidence: Evidence, failure_reason: ModerationFailure, requestId: string | null = null): ModerationResult {
  return {...unknownResult(evidence, requestId), failure_reason};
}

function failureFor(code: unknown, status: number): ModerationFailure {
  const value = String(code ?? "");
  if (status === 429) return "moderation_rate_limited";
  if (status === 401 || status === 403 || value === "408" || /permission|forbidden|invalidaccesskey|signaturedoesnotmatch|unauthorized/i.test(value))
    return "moderation_permission_denied";
  if (["429", "588"].includes(value) || /throttl|ratelimit|exceed_quota/i.test(value))
    return "moderation_rate_limited";
  if (status === 408 || status === 504 || value === "581" || /timeout/i.test(value))
    return "moderation_timeout";
  return "moderation_upstream_failed";
}

function cooldownMs(response: Response) {
  const header = response.headers.get("retry-after");
  const delay = header && /^\d+$/.test(header) ? Number(header) * 1000 :
    header ? Date.parse(header) - Date.now() : 0;
  return Number.isSafeInteger(delay) ? Math.max(2000, delay) : 2000;
}

export class AliyunActiveGuard {
  readonly endpoint: URL;
  constructor(
    private readonly config: Config, private readonly fetcher: Transport = fetch,
    private readonly runtime?: GuardRuntime,
  ) {
    const {region, accountId, accessKeyId, accessKeySecret, network = "public"} = config;
    if (!regions.has(region) || !/^[\w.-]{1,128}$/.test(accountId) ||
        !/^[A-Za-z0-9]+$/.test(accessKeyId) || !accessKeySecret ||
        (network !== "public" && (network !== "vpc" || !vpcRegions.has(region))))
      throw new Error("invalid_aliyun_active_guard_config");
    this.endpoint = new URL(`https://green-cip${network === "vpc" ? "-vpc" : ""}.${region}.aliyuncs.com/`);
  }

  private evidence(serviceCode: string, dataId: string | undefined): Evidence {
    return {
      provider: "aliyun_green", provider_account_id: this.config.accountId,
      region: this.config.region, service_code: serviceCode, provider_data_id: dataId,
    };
  }

  async check({serviceCode, dataId, content, signal, lane = "realtime"}: AliyunGuardInput): Promise<ModerationResult> {
    const requestDataId = sha256(dataId);
    const evidence = this.evidence(serviceCode, requestDataId);
    if (!services.has(serviceCode) || !dataId ||
        !(content.text?.trim() || content.imageUrl || content.fileUrl) ||
        (content.text !== undefined && [...content.text].length > 2000))
      return failureResult(evidence, "moderation_invalid_response");
    const reply = await this.request("MultiModalGuard", serviceCode, {
      dataId: requestDataId,
      ...(content.text && {content: content.text}),
      ...(content.imageUrl && {imageUrls: [content.imageUrl]}),
      ...(content.fileUrl && {fileUrls: [content.fileUrl]}),
    }, lane, signal);
    if (reply.failure) return failureResult(evidence, reply.failure, reply.requestId);
    if (signal?.aborted) return failureResult(evidence, "moderation_timeout", reply.requestId);
    const data = reply.data;
    if (typeof data?.Suggestion !== "string" ||
        (data.DataId !== undefined && data.DataId !== requestDataId) || !Array.isArray(data.Detail))
      return failureResult(evidence, "moderation_invalid_response", reply.requestId);
    return parseDecision(evidence, reply.requestId, data.Suggestion, data.Detail);
  }

  // The caller durably owns the task ID and polls at the documented interval.
  async submitAudio({dataId, audioUrl, signal}: {dataId: string; audioUrl: string; signal?: AbortSignal}) {
    const evidence = this.evidence(audioService, sha256(dataId));
    const reply = await this.request("MultiModalGuardAsync", audioService, {
      dataId: evidence.provider_data_id, url: audioUrl,
    }, "async_work", signal);
    const taskId = providerId(reply.data?.TaskId);
    if (reply.failure || !taskId || (reply.data?.DataId !== undefined && reply.data.DataId !== evidence.provider_data_id))
      return {taskId: null, result: failureResult(evidence, reply.failure ?? "moderation_invalid_response", reply.requestId)};
    return {taskId, result: unknownResult(evidence, reply.requestId)};
  }

  async audioResult({taskId, signal}: {taskId: string; signal?: AbortSignal}): Promise<ModerationResult & { pending?: boolean }> {
    const evidence = this.evidence(audioService, undefined);
    const reply = await this.request("MultiModalGuardAsyncResult", audioService, {taskId}, "async_work", signal);
    if (reply.failure) return failureResult(evidence, reply.failure, reply.requestId);
    if (signal?.aborted) return failureResult(evidence, "moderation_timeout", reply.requestId);
    const data = reply.data;
    if (data?.TaskId !== taskId)
      return failureResult(evidence, "moderation_invalid_response", reply.requestId);
    evidence.provider_data_id = providerId(data.DataId) ?? undefined;
    if (!data.AudioResult && data.Suggestion === undefined)
      return {...unknownResult(evidence, reply.requestId), pending: true};
    const slices = data.AudioResult?.SliceDetails ?? data.AudioResult?.sliceDetails;
    if (typeof data.Suggestion !== "string" || !Array.isArray(slices) || !slices.length ||
        (data.AudioResult?.SliceNum !== undefined && data.AudioResult.SliceNum !== slices.length))
      return failureResult(evidence, "moderation_invalid_response", reply.requestId);
    const details: GuardDetail[] = [];
    for (const slice of slices) {
      if (!Array.isArray(slice?.Detail) || !slice.Detail.length)
        return failureResult(evidence, "moderation_invalid_response", reply.requestId);
      details.push(...slice.Detail);
    }
    return parseDecision(evidence, reply.requestId, data.Suggestion, details);
  }

  private async request(
    action: Action, serviceCode: string, parameters: {dataId?: string; taskId?: string; [key: string]: unknown},
    lane: ModerationLane, callerSignal?: AbortSignal,
  ): Promise<Reply> {
    const timeout = AbortSignal.timeout(12000);
    const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
    const quota = this.runtime?.quota;
    const scope = {accountId: this.config.accountId, region: this.config.region, serviceCode, lane};
    const ticket = randomUUID();
    let needsCleanup = false;
    let retryAfterMs: number | undefined;
    try {
      if (quota) {
        const budget = lane === "realtime" ? 1000 : 2000;
        const deadline = performance.now() + budget;
        while (true) {
          if (signal.aborted || performance.now() >= deadline)
            return {failure: "moderation_timeout", requestId: null};
          const status = await quota.claim(scope, ticket, Math.ceil(deadline - performance.now()), signal);
          if (status === "admitted" || status === "pending") needsCleanup = true;
          if (status === "admitted") break;
          if (status === "unconfigured") return {failure: "moderation_not_configured", requestId: null};
          if (status === "timeout") return {failure: "moderation_timeout", requestId: null};
          if (status !== "pending") return {failure: "moderation_rate_limited", requestId: null};
          await wait(Math.min(50, Math.max(0, deadline - performance.now())), undefined, {signal}).catch(error => {
            if (!signal.aborted) throw error;
          });
        }
        if (performance.now() >= deadline) return {failure: "moderation_timeout", requestId: null};
      }
      if (signal.aborted) return {failure: "moderation_timeout", requestId: null};
      const started = performance.now();
      const reply = await this.send(action, serviceCode, parameters, signal);
      if (reply.failure === "moderation_rate_limited") retryAfterMs = reply.retryAfterMs ?? 2000;
      const failure = reply.failure ?? (signal.aborted ? "moderation_timeout" : undefined);
      this.runtime?.observeProvider?.({
        account_id: scope.accountId, region: scope.region, service_code: serviceCode, lane, action,
        data_id: providerId(parameters.dataId ?? reply.data?.DataId),
        request_id: reply.requestId, task_id: providerId(parameters.taskId ?? reply.data?.TaskId),
        duration_ms: Math.round(performance.now() - started), failure_reason: failure,
      });
      return failure ? {failure, requestId: reply.requestId} : reply;
    } finally {
      if (needsCleanup) {
        try {
          await quota!.finish(scope, ticket, retryAfterMs);
        } catch (error) {
          // The lease still expires. Preserve a confirmed audio task ID for durable polling.
          console.error(JSON.stringify({
            event: retryAfterMs === undefined ? "guardrail.quota_release_failed" : "guardrail.quota_cooldown_write_failed",
            region: scope.region, service_code: serviceCode, lane,
            error: error instanceof Error ? error.name : "unknown",
          }));
        }
      }
    }
  }

  private async send(action: Action, serviceCode: string, serviceParameters: object, signal: AbortSignal): Promise<Reply> {
    const body = new URLSearchParams({
      Service: serviceCode, ServiceParameters: JSON.stringify(serviceParameters),
    }).toString();
    const payloadHash = sha256(body);
    const headers: Record<string, string> = {
      "content-type": "application/x-www-form-urlencoded",
      host: this.endpoint.host,
      "x-acs-action": action,
      "x-acs-content-sha256": payloadHash,
      "x-acs-date": new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      "x-acs-signature-nonce": randomUUID(),
      "x-acs-version": "2022-03-02",
    };
    if (this.config.securityToken) headers["x-acs-security-token"] = this.config.securityToken;
    const signed = Object.keys(headers).sort();
    const canonical = signed.map(key => `${key}:${headers[key]}\n`).join("");
    const hash = sha256(`POST\n/\n\n${canonical}\n${signed.join(";")}\n${payloadHash}`);
    const signature = createHmac("sha256", this.config.accessKeySecret)
      .update(`ACS3-HMAC-SHA256\n${hash}`).digest("hex");
    headers.authorization = `ACS3-HMAC-SHA256 Credential=${this.config.accessKeyId},SignedHeaders=${signed.join(";")},Signature=${signature}`;
    let response: Response | undefined;
    let bodyValue: unknown;
    try {
      response = await this.fetcher(this.endpoint.href, {
        method: "POST", headers, body, redirect: "error",
        signal,
      });
      bodyValue = await response.json();
    } catch (error) {
      if (response?.status === 429)
        return {failure: "moderation_rate_limited", requestId: null, retryAfterMs: cooldownMs(response)};
      if (signal.aborted || (error instanceof Error && error.name === "TimeoutError"))
        return {failure: "moderation_timeout", requestId: null};
      if (error instanceof SyntaxError)
        return {failure: response?.ok ? "moderation_invalid_response" : failureFor(undefined, response?.status ?? 0), requestId: null};
      return {failure: "moderation_transport_failed", requestId: null};
    }

    const value = bodyValue as {RequestId?: unknown; requestId?: unknown; Code?: unknown; code?: unknown; Data?: GuardData; data?: GuardData} | null;
    const requestId = providerId(value?.RequestId ?? value?.requestId);
    const code = value?.Code ?? value?.code;
    if (!response.ok || (code !== undefined && code !== 200)) {
      const failure = failureFor(code, response.status);
      return {failure, requestId, retryAfterMs: failure === "moderation_rate_limited" ? cooldownMs(response) : undefined};
    }
    if (!requestId || code !== 200) return {failure: "moderation_invalid_response", requestId};
    return {requestId, data: value?.Data ?? value?.data};
  }
}

function parseDecision(evidence: Evidence, requestId: string, originalSuggestion: string, details: GuardDetail[]): ModerationResult {
  const labels: string[] = [];
  const riskLevels: string[] = [];
  for (const item of details) {
    const level = item?.Level ?? item?.level;
    const matches = item?.Result ?? item?.result;
    if (!Array.isArray(matches) || typeof level !== "string")
      return failureResult(evidence, "moderation_invalid_response", requestId);
    riskLevels.push(level);
    for (const match of matches) {
      const label = match?.Label ?? match?.label;
      const matchLevel = match?.Level ?? match?.level;
      if (typeof label !== "string") return failureResult(evidence, "moderation_invalid_response", requestId);
      if (label !== "nonLabel" && !(label === "0" && matchLevel === "S0")) labels.push(label);
      if (typeof matchLevel === "string") riskLevels.push(matchLevel);
    }
  }
  const severity = levels.findLast(level => riskLevels.some(raw => raw.toUpperCase() === level));
  const suggestion = originalSuggestion.toLowerCase();
  const known = ["pass", "block", "watch", "mask"].includes(suggestion);
  return {
    ...evidence, request_id: requestId,
    suggestion: known ? suggestion as ModerationResult["suggestion"] : "unconfirmed",
    original_suggestion: originalSuggestion, labels: [...new Set(labels)],
    risk_level: riskLevels.find(raw => raw.toUpperCase() === severity) ?? riskLevels[0] ?? null,
    ...(!known && {failure_reason: "moderation_invalid_response" as const}),
  };
}

/** Separate RAM principal for active detection; the historical reader retains its own credentials. */
export function aliyunActiveGuardFromEnv(
  env: NodeJS.ProcessEnv = process.env, runtime?: GuardRuntime,
): AliyunActiveGuard | undefined {
  if (env.GUARDRAIL_ACTIVE_PROVIDER === undefined || env.GUARDRAIL_ACTIVE_PROVIDER === "gateway") return;
  if (env.GUARDRAIL_ACTIVE_PROVIDER !== "aliyun" || env.GUARDRAIL_BAILIAN_NATIVE_ENABLED !== "0" ||
      env.GUARDRAIL_GATEWAY_URL || env.GUARDRAIL_GATEWAY_TOKEN)
    throw new Error("invalid_guardrail_provider_selection");
  const read = (name: string) => env[name] ?? (env[name + "_FILE"] ? readFileSync(env[name + "_FILE"]!, "utf8").trim() : "");
  const accessKeyId = read("GUARDRAIL_ALIYUN_ACCESS_KEY_ID");
  if (accessKeyId && accessKeyId === read("ALIBABA_CLOUD_ACCESS_KEY_ID"))
    throw new Error("aliyun_active_guard_requires_separate_credentials");
  if (!runtime) throw new Error("aliyun_active_guard_requires_shared_quota");
  return new AliyunActiveGuard({
    region: env.GUARDRAIL_ALIYUN_REGION ?? "",
    accountId: env.GUARDRAIL_ALIYUN_ACCOUNT_ID ?? "",
    accessKeyId,
    accessKeySecret: read("GUARDRAIL_ALIYUN_ACCESS_KEY_SECRET"),
    securityToken: read("GUARDRAIL_ALIYUN_SECURITY_TOKEN"),
    network: env.GUARDRAIL_ALIYUN_NETWORK,
  }, fetch, runtime);
}

export function aliyunApprovedContextScopes(value = process.env.GUARDRAIL_ALIYUN_CONTEXT_SCOPES_JSON ?? "[]"): ReadonlySet<string> {
  const scopes: unknown = JSON.parse(value);
  if (!Array.isArray(scopes) || scopes.some(scope => !Array.isArray(scope) || scope.length !== 3 ||
      scope.some(id => typeof id !== "string" || !id.trim())))
    throw new Error("invalid_aliyun_context_scopes");
  return new Set(scopes.map(scope => JSON.stringify(scope)));
}

export function aliyunTextDetector(guard: AliyunActiveGuard, approvedContextScopes: ReadonlySet<string>): TextDetector {
  const check = (input: ModerationInput, signal?: AbortSignal) => {
    if (input.direction === "input" && input.input_attribution !== "current_user" &&
        !approvedContextScopes.has(JSON.stringify([input.tenant_id, input.model_id, input.policy_ref])))
      return Promise.resolve<ModerationResult>({
        suggestion: "unconfirmed", request_id: null, labels: [], risk_level: null,
        failure_reason: "moderation_context_not_authorized",
      });
    return guard.check({
      dataId: JSON.stringify([input.tenant_id, input.account_id, input.operation_id]),
      serviceCode: input.direction === "input" ? "query_security_check_pro" : "response_security_check_pro",
      content: {text: input.text},
      signal,
    });
  };
  return { check };
}
