import express from "express";
import { guardrailChannels, guardrailScenes } from "../../business/ports/guardrail-policies.js";
import type { ModerationBlockedInput, ModerationUnavailableInput } from "../../business/ports/moderation.js";
import { requireValue } from "../errors.js";
import type {
  ModerationInput,
  ModerationService,
} from "../../business/moderation/service.js";

const identityFields = [
  "operation_id", "request_id", "tenant_id", "account_id", "model_id", "model_version", "policy_ref",
] as const;
function validateIdentity(v: Record<string, unknown>) {
  requireValue(identityFields.every(field => typeof v[field] === "string" &&
    v[field].length > 0 && v[field].length <= 512 && !v[field].includes("\0")),
    "invalid_moderation", "审核标识无效。");
  requireValue(v.direction === "input" || v.direction === "output", "invalid_moderation", "审核方向无效。");
  requireValue((v.channel === undefined || (typeof v.channel === "string" && (guardrailChannels as readonly string[]).includes(v.channel))) &&
    (v.scene === undefined || (typeof v.scene === "string" && (guardrailScenes as readonly string[]).includes(v.scene))) &&
    ["conversation_id", "message_id", "role_card_version"].every(key => v[key] === undefined ||
      (typeof v[key] === "string" && v[key].length > 0 && v[key].length <= 160 && !v[key].includes("\0"))),
    "invalid_moderation", "审核场景或关联标识无效。");
  requireValue(v.input_attribution === undefined || v.direction === "output" && v.input_attribution === "model_output" ||
    v.direction === "input" && (v.input_attribution === "current_user" || v.input_attribution === "mixed_context"),
    "invalid_moderation", "输入归属无效。");
}

export function registerModeration(
  app: express.Express,
  service: ModerationService,
  ready: () => Promise<void>,
  observe?: (milliseconds: number, failed: boolean) => void,
) {
  if (observe) app.use("/internal/v1/inference-moderation", (_req,res,next) => {
    const started = performance.now();
    res.once("close", () => observe(performance.now()-started, !res.writableFinished || res.statusCode>=400));
    next();
  });
  app.get("/internal/v1/guardrail-policies/:ref", async (req, res) => {
    await ready();
    const policy = service.policy(String(req.params.ref));
    res.json({
      code: "ok",
      data: {
        ref: String(req.params.ref),
        exists: Boolean(policy),
        mode: policy?.mode ?? null,
      },
    });
  });
  app.post(["/internal/v1/inference-moderation/unavailable", "/internal/v1/inference-moderation/blocked"],
    express.json({limit: "16kb"}), async (req, res) => {
    const block = req.path.endsWith("/blocked");
    const event = req.body;
    requireValue(event && typeof event === "object" && !Array.isArray(event) && Object.keys(event).every(key =>
      [...identityFields, "direction", "input_attribution", "channel", "scene", "conversation_id", "message_id",
        "failure_reason", "occurred_at", "role_card_version"].includes(key)), "invalid_moderation", "未检测事件仅接受审核元数据。");
    validateIdentity(event);
    requireValue(event.failure_reason === (block ? "moderation_blocked" : "moderation_peer_unavailable") && typeof event.occurred_at === "string" &&
      Number.isFinite(Date.parse(event.occurred_at)), "invalid_moderation", "未检测事件无效。");
    await ready();
    if (block) await service.recordBlock(event as ModerationBlockedInput);
    else await service.recordUnavailable(event as ModerationUnavailableInput);
    res.status(204).end();
  });
  app.post(
    "/internal/v1/inference-moderation",
    express.json({ limit: "32kb" }),
    async (req, res) => {
      const v = req.body;
      requireValue(
        v && typeof v === "object" && !Array.isArray(v),
        "invalid_moderation",
        "审核请求无效。",
      );
      validateIdentity(v);
      requireValue(v.client_failure === undefined ||
        (["text_too_long", "empty_text", "unsupported_content"].includes(v.client_failure) && v.text === ""),
        "invalid_moderation", "无效的未检测原因。");
      requireValue(
        typeof v.text === "string" &&
          (v.text.length > 0 || v.client_failure !== undefined) &&
          v.text.length <= 16000,
        "invalid_moderation",
        "审核文本无效。",
      );
      requireValue(v.expected_policy_version === undefined || v.expected_policy_version === null ||
        (typeof v.expected_policy_version === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(v.expected_policy_version)),
        "invalid_moderation", "审核策略版本无效。");
      await ready();
      res.json({ code: "ok", data: await service.check(v as ModerationInput) });
    },
  );
}
