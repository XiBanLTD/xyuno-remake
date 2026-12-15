import { test } from "node:test";
import assert from "node:assert/strict";
import { LingxinInference } from "../../src/business/inference/service.js";
import { BusinessError } from "../../src/business/rules.js";

test("default configuration is applied before submission", async () => {
  let actual: string | undefined;
  const service = new LingxinInference(
    {
      json: async (_p, _a, o) => {
        actual = o?.configuration;
        return {
          configuration_id: "app",
          policy_hash: "",
          request: { status: "completed" },
          status: "completed",
          choices: [{ message: { content: "ok" } }],
        };
      },
    },
    {
      generate: async () => {
        throw Error("media");
      },
    },
    3000,
    async (_a, _r, c) => {
      assert.equal(c, undefined);
      return "app";
    },
  );
  await service.generate(
    { id: "a" },
    { model: "qwen3.7-plus", messages: [] },
    { requestId: "r" },
  );
  assert.equal(actual, "app");
});
test("revocation prevents a second POST after polling reports request_not_found", async () => {
  let posts = 0,
    checks = 0;
  const service = new LingxinInference(
    {
      json: async (path) => {
        if (path === "/internal/v1/inference") {
          posts++;
          throw new BusinessError(
            "unavailable",
            "request_in_progress",
            "pending",
          );
        }
        throw new BusinessError("missing", "request_not_found", "missing");
      },
    },
    {
      generate: async () => {
        throw Error("media");
      },
    },
    4000,
    async () => {
      if (++checks > 1)
        throw new BusinessError("forbidden", "model_not_available", "revoked");
      return "app";
    },
  );
  await assert.rejects(
    service.generate(
      { id: "a" },
      { model: "qwen3.7-plus", messages: [] },
      { requestId: "r" },
    ),
    { code: "model_not_available" },
  );
  assert.equal(posts, 1);
  assert.equal(checks, 2);
});
