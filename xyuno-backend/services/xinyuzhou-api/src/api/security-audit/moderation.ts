import express from "express";
import { requireValue } from "../errors.js";
import type {
  ModerationInput,
  ModerationService,
} from "../../business/moderation/service.js";
export function registerModeration(
  app: express.Express,
  service: ModerationService,
  ready: () => Promise<void>,
) {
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
      for (const field of [
        "operation_id",
        "request_id",
        "tenant_id",
        "account_id",
        "model_id",
        "model_version",
        "policy_ref",
      ])
        requireValue(
          typeof v[field] === "string" &&
            v[field].length > 0 &&
            v[field].length <= 512,
          "invalid_moderation",
          "审核标识无效。",
        );
      requireValue(
        ["input", "output"].includes(v.direction) &&
          typeof v.text === "string" &&
          v.text.length > 0 &&
          v.text.length <= 16000,
        "invalid_moderation",
        "审核文本无效。",
      );
      requireValue(
        v.input_attribution === undefined ||
          (v.direction === "output"
            ? v.input_attribution === "model_output"
            : ["current_user", "mixed_context"].includes(v.input_attribution)),
        "invalid_moderation",
        "输入归属无效。",
      );
      await ready();
      res.json({ code: "ok", data: await service.check(v as ModerationInput) });
    },
  );
}
