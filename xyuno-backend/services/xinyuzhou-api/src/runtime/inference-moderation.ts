import { createHash } from "node:crypto";
import type { RuntimeInference } from "./application.js";
import type { ModelAdmission } from "../business/inference/model-admission.js";
import type { CasePeer } from "../infrastructure/case-delivery/http.js";
import { BusinessError } from "../business/rules.js";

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
    const snapshot = await admission.current();
    const model = snapshot?.models.find(
      (row) => row.id === (request.model ?? "qwen3.7-plus"),
    );
    if (
      !model?.guardrail_policy_ref ||
      !account ||
      !snapshot ||
      snapshot.tenant_id !== (account as { tenant_id?: string }).tenant_id ||
      !peer ||
      request.audio
    )
      throw denied();
    const url = new URL("/internal/v1/inference-moderation", peer.origin);
    if (
      Buffer.byteLength(peer.token) < 32 ||
      (url.protocol !== "https:" &&
        !(
          url.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
        ))
    )
      throw denied();
    return async (
      direction: "input" | "output",
      text: unknown,
      attribution:
        "current_user" | "mixed_context" | "model_output" = "model_output",
    ) => {
      if (typeof text !== "string" || !text.trim() || [...text].length > 2000)
        throw denied();
      const operation_id =
        options.requestId +
        ":" +
        direction +
        ":" +
        attribution +
        ":" +
        createHash("sha256").update(text).digest("hex");
      try {
        const response = await fetch(url, {
          method: "POST",
          redirect: "error",
          headers: {
            Authorization: "Bearer " + peer!.token,
            "Content-Type": "application/json",
          },
          signal: AbortSignal.any([
            ...(options.signal ? [options.signal] : []),
            AbortSignal.timeout(peer!.timeoutMs ?? 5000),
          ]),
          body: JSON.stringify({
            operation_id,
            request_id: options.requestId,
            tenant_id: snapshot.tenant_id,
            account_id: account.id,
            model_id: model.id,
            model_version: String(model.version),
            policy_ref: model.guardrail_policy_ref,
            input_attribution: attribution,
            direction,
            text,
          }),
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw denied();
        }
        const reply = (await response.json()) as {
          code?: string;
          data?: {
            allowed?: boolean;
            operation_id?: string;
            direction?: string;
          };
        };
        if (
          reply.code !== "ok" ||
          reply.data?.allowed !== true ||
          reply.data.operation_id !== operation_id ||
          reply.data.direction !== direction
        )
          throw denied();
      } catch {
        throw denied();
      }
    };
  }
  return {
    budget: (...args) => source.budget(...args),
    cancel: (...args) => source.cancel(...args),
    review: async (account, value, options, result) => {
      const check = await checker(account, value as Request, options);
      await check("output", result.text);
      if (result.transcript || result.audio || result.audio_url) throw denied();
    },
    generate: async (account, value, options) => {
      const request = value as Request;
      const check = await checker(account, request, options);
      if (
        !request.messages?.length ||
        request.messages.some((message) => typeof message.content !== "string")
      )
        throw denied();
      const currentUser = request.messages.findLastIndex(
        (message) => message.role === "user",
      );
      if (currentUser >= 0)
        await check(
          "input",
          request.messages[currentUser].content,
          "current_user",
        );
      const context = request.messages
        .filter((_message, index) => index !== currentUser)
        .map((message) => String(message.content))
        .join("\n");
      if (context.trim()) await check("input", context, "mixed_context");
      if (currentUser < 0 && !context.trim()) throw denied();
      const events: unknown[] = [];
      const result = await source.generate(account, value, {
        ...options,
        onEvent: options.onEvent
          ? async (event) => {
              if (events.length >= 2000) throw denied();
              events.push(structuredClone(event));
            }
          : undefined,
      });
      await check("output", result.text);
      if (result.transcript || result.audio || result.audio_url) throw denied();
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
          item.type === "response.text.delta" &&
          typeof item.delta === "string"
        )
          deltas += item.delta;
        else if (
          item.type === "response.text.done" &&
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
