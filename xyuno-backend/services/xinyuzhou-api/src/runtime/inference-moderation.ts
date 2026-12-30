import { createHash } from "node:crypto";
import type { RuntimeInference } from "./application.js";
import type { ModelAdmission } from "../business/inference/model-admission.js";
import type { CasePeer } from "../infrastructure/case-delivery/http.js";
import { BusinessError } from "../business/rules.js";
import type { ModerationInput } from "../business/moderation/service.js";
import type { ModerationObservedInput } from "../business/ports/moderation.js";
import { promptForLabels, validLabel, type LabelPrompts } from "@xinyuzhou/contracts/guardrail-prompts";

export const moderatedModelVersions = new WeakMap<object, number>();

/** Optional Moderation_Client settings; `undefined` keeps the single-peer, no-retry request path. */
export interface ModerationConnectConfig {origins?: string[]; retry: boolean}

const loopbackHosts = ["localhost", "127.0.0.1", "[::1]"];
const moderationOriginAllowed = (url: URL) =>
  url.protocol === "https:" || (url.protocol === "http:" && loopbackHosts.includes(url.hostname));

/** INFERENCE_MODERATION_ORIGINS (comma separated https or loopback http origins) and INFERENCE_MODERATION_CONNECT_RETRY (`1` enables). */
export function moderationConnectConfig(env: NodeJS.ProcessEnv): ModerationConnectConfig | undefined {
  const retryText = env.INFERENCE_MODERATION_CONNECT_RETRY;
  if (retryText !== undefined && !["", "0", "1"].includes(retryText))
    throw new Error("INFERENCE_MODERATION_CONNECT_RETRY must be 0 or 1");
  const originsText = env.INFERENCE_MODERATION_ORIGINS;
  let origins: string[] | undefined;
  if (originsText) {
    origins = originsText.split(",").map((text) => {
      const value = text.trim();
      let url: URL;
      try { url = new URL(value); } catch { throw new Error("INFERENCE_MODERATION_ORIGINS contains an invalid origin"); }
      if (!moderationOriginAllowed(url))
        throw new Error("INFERENCE_MODERATION_ORIGINS requires HTTPS or loopback HTTP origins");
      return url.origin;
    });
    if (new Set(origins).size !== origins.length) throw new Error("INFERENCE_MODERATION_ORIGINS contains duplicate origins");
  }
  const retry = retryText === "1";
  if (origins && origins.length > 1 && !retry)
    throw new Error("INFERENCE_MODERATION_ORIGINS with more than one origin requires INFERENCE_MODERATION_CONNECT_RETRY=1; extra origins are used only for the connect-failure retry");
  return origins || retry ? {origins, retry} : undefined;
}

// Only these mean the request certainly never reached the peer; ECONNRESET, UND_ERR_SOCKET and aborts may have been executed.
const requestNotDelivered = ["ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT", "ENOTFOUND"];
function connectFailure(error: unknown) {
  const failure = error as {code?: unknown; cause?: {code?: unknown; cause?: {code?: unknown}}} | null;
  const cause = failure?.cause;
  // Node's fetch nests the system code in `cause`; Bun's fetch sets it on the error itself.
  return [failure?.code, cause?.code, cause?.cause?.code].some((code) => typeof code === "string" && requestNotDelivered.includes(code));
}

/** The request with one more line of rules at the end of its system prompt (or a system prompt of its own when it has none). */
function withPrompt<T extends {messages?: Array<{role: string; content: unknown}>}>(request: T, prompt: string): T {
  const messages = request.messages ?? [];
  const note = "\n【输入风控提示】\n" + prompt;
  return {...request, messages: messages[0]?.role === "system"
    ? [{...messages[0], content: String(messages[0].content) + note}, ...messages.slice(1)]
    : [{role: "system", content: note.trim()}, ...messages]};
}
type Request = {
  model?: string;
  messages?: Array<{ role: string; content: unknown }>;
  audio?: unknown;
};
/** Managed results are checked before callbacks, cached results, or return values become visible. */
export function moderatedInference(
  source: RuntimeInference,
  admission: ModelAdmission,
  peer?: CasePeer,
  channel: "direct" | "worker" | "conversation" = "direct",
  recordUnavailable?: (event: ModerationObservedInput) => Promise<void>,
  connect?: ModerationConnectConfig,
  /** The operator's prompts for the labels a passing input check names (batch 6, C3); without it nothing is added. */
  labelPrompts?: () => Promise<LabelPrompts>,
): RuntimeInference {
  const denied = () =>
    new BusinessError(
      "forbidden",
      "inference_moderation_unconfirmed",
      "内容安全检查未通过，请稍后重试或调整内容。",
    );
  async function checker(
    account: Parameters<RuntimeInference["generate"]>[0],
    request: Request,
    options: Parameters<RuntimeInference["generate"]>[2],
  ) {
    const resolvedChannel = options.conversationId ? "conversation" : channel;
    const snapshot = await admission.current();
    const model = snapshot?.models.find(
      (row) => row.id === (request.model ?? "qwen3.7-plus"),
    );
    const rejectConfiguration = () => {
      console.warn(JSON.stringify({event: "guardrail.configuration_unconfirmed", request_id: options.requestId, channel: resolvedChannel}));
      return denied();
    };
    if (
      !model?.guardrail_policy_ref ||
      !account ||
      !snapshot ||
      snapshot.tenant_id !== (account as { tenant_id?: string }).tenant_id ||
      !peer
    )
      throw rejectConfiguration();
    const urls = (connect?.origins ?? [peer.origin]).map((origin) => new URL("/internal/v1/inference-moderation", origin));
    if (
      Buffer.byteLength(peer.token) < 32 ||
      !urls.every(moderationOriginAllowed)
    )
      throw rejectConfiguration();
    let policyVersion: string | null | undefined;
    const check = async (
      direction: "input" | "output",
      text: unknown,
      attribution:
        "current_user" | "mixed_context" | "model_output" = "model_output",
      invalidContent = false,
      recordOnly = false,
    ) => {
      const clientFailure: ModerationInput["client_failure"] = invalidContent || typeof text !== "string"
        ? "unsupported_content"
        : !text.trim() ? "empty_text"
        : [...text].length > 2000 ? "text_too_long"
        : undefined;
      const operation_id =
        options.requestId +
        ":" +
        direction +
        ":" +
        attribution +
        ":" +
        (clientFailure ?? createHash("sha256").update(text as string).digest("hex"));
      const identity = {
        operation_id,
        request_id: options.requestId,
        tenant_id: snapshot.tenant_id,
        account_id: account.id,
        model_id: model.id,
        model_version: String(model.version),
        policy_ref: model.guardrail_policy_ref!,
        input_attribution: attribution,
        channel: resolvedChannel,
        scene: "private_chat" as const,
        conversation_id: options.conversationId,
        message_id: options.messageId,
        role_card_version: options.roleCardVersion,
        direction,
      };
      let attempts = 1;
      const unavailable = async () => {
        const event = {event: "guardrail.peer_unconfirmed", operation_id, direction, channel: resolvedChannel, client_failure: clientFailure, ...(attempts > 1 ? {attempts} : {})};
        if (!recordUnavailable) {
          console.warn(JSON.stringify(event));
          return;
        }
        try {
          await recordUnavailable({...identity, failure_reason: "moderation_peer_unavailable", occurred_at: new Date().toISOString()});
        } catch {
          console.error(JSON.stringify({...event, audit_delivery: "local_write_failed"}));
        }
      };
      let reply: {
        code?: string;
        data?: {
          policy_version?: string | null;
          allowed?: boolean;
          blocked_by_risk?: boolean;
          operation_id?: string;
          direction?: string;
          labels?: unknown;
        };
      } | null;
      try {
        const body = JSON.stringify({
          ...identity,
          ...(policyVersion === undefined ? {} : {expected_policy_version: policyVersion}),
          client_failure: clientFailure,
          text: clientFailure ? "" : text,
        });
        const signal = AbortSignal.any([
          ...(options.signal ? [options.signal] : []),
          AbortSignal.timeout(peer!.timeoutMs ?? 15000),
        ]);
        const post = (target: URL) => fetch(target, {
          method: "POST",
          redirect: "error",
          headers: {
            Authorization: "Bearer " + peer!.token,
            "Content-Type": "application/json",
          },
          signal,
          body,
        });
        let response: Response;
        try {
          response = await post(urls[0]);
        } catch (error) {
          if (!connect?.retry || signal.aborted || !connectFailure(error)) throw error;
          attempts = 2;
          response = await post(urls[1] ?? urls[0]);
        }
        if (!response.ok) {
          await response.body?.cancel();
          throw denied();
        }
        reply = await response.json() as typeof reply;
      } catch {
        await unavailable();
        throw denied();
      }
      if (
          reply?.code !== "ok" ||
          typeof reply.data?.allowed !== "boolean" ||
          reply.data.operation_id !== operation_id ||
          reply.data.direction !== direction ||
          !(reply.data.policy_version === null || typeof reply.data.policy_version === "string")
      ) {
        await unavailable();
        throw denied();
      }
      if (recordOnly && clientFailure) return [];
      if (reply.data.allowed === false && reply.data.blocked_by_risk === true && recordUnavailable) {
        try {
          await recordUnavailable({...identity, failure_reason: "moderation_blocked", occurred_at: new Date().toISOString()});
        } catch {
          console.error(JSON.stringify({event:"guardrail.block_receipt_pending",operation_id,audit_delivery:"local_write_failed"}));
        }
      }
      if (clientFailure || !reply.data.allowed ||
          (policyVersion !== undefined && reply.data.policy_version !== policyVersion))
        throw denied();
      policyVersion = reply.data.policy_version;
      return Array.isArray(reply.data.labels) ? reply.data.labels.filter(validLabel).slice(0, 200) : [];
    };
    return {check, version: model.version};
  }
  return {
    budget: (...args) => source.budget(...args),
    cancel: (...args) => source.cancel(...args),
    moderate: async (account, request, text, options) => {
      const {check} = await checker(account, request, options);
      await check("input", text, "current_user");
    },
    review: async (account, value, options, result) => {
      const {check} = await checker(account, value as Request, options);
      await check("output", result.text, "model_output", Boolean(result.transcript || result.audio || result.audio_url));
    },
    generate: async (account, value, options) => {
      const request = value as Request;
      const {check, version} = await checker(account, request, options);
      if (
        request.audio ||
        !request.messages?.length ||
        request.messages.some((message) => typeof message.content !== "string")
      )
        {
          await check("input", "", "mixed_context", true);
          throw denied();
        }
      const currentUser = request.messages.findLastIndex(
        (message) => message.role === "user",
      );
      const hit = currentUser >= 0
        ? await check("input", request.messages[currentUser].content, "current_user")
        : [];
      const context = request.messages
        .filter((_message, index) => index !== currentUser)
        .map((message) => String(message.content))
        .join("\n");
      if (context.trim()) await check("input", context, "mixed_context");
      if (currentUser < 0 && !context.trim()) await check("input", "", "mixed_context");
      const events: unknown[] = [];
      const sourceOptions = {
        ...options,
        onEvent: options.onEvent
          ? async (event: unknown) => {
              if (events.length >= 2000) throw denied();
              events.push(structuredClone(event));
            }
          : undefined,
      };
      if (version !== undefined) moderatedModelVersions.set(sourceOptions, version);
      // The operator's prompts for the labels the player's input named go into this request's system prompt. The stored request and the
      // checked context are the ones without them: they are the operator's own words, and a replay builds the same request.
      const prompt = labelPrompts && hit.length ? promptForLabels(await labelPrompts(), hit) : "";
      const sent = prompt ? withPrompt(request, prompt) : value;
      const result = await source.generate(account, sent, sourceOptions).catch(async (error: unknown) => {
        if (error instanceof BusinessError && ["upstream_empty_response", "empty_response"].includes(error.code ?? ""))
          // Retain the established optional-summary fallback after recording the missing output.
          await check("output", "", "model_output", false, true).catch(() => {});
        throw error;
      });
      await check("output", result.text, "model_output", Boolean(result.transcript || result.audio || result.audio_url));
      let deltas = "";
      for (const event of events) {
        if (!event || typeof event !== "object") throw denied();
        const item = event as Record<string, unknown>;
        if (
          Object.keys(item).some(
            (key) => !["type", "text", "delta"].includes(key),
          )
        )
          throw denied();
        if (
          item.type === "response.text.delta" && !Object.hasOwn(item, "text") &&
          typeof item.delta === "string"
        )
          deltas += item.delta;
        else if (
          item.type === "response.text.done" && !Object.hasOwn(item, "delta") &&
          item.text === result.text
        ) {
        } else throw denied();
      }
      if (events.length && deltas !== result.text) throw denied();
      for (const event of events) await options.onEvent!(event);
      return result;
    },
  };
}
