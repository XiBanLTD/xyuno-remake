import { test, expect } from "bun:test";
import {
  ModerationService,
  type ModerationInput,
} from "../../src/business/moderation/service.js";
import { GatewayTextDetector } from "../../src/infrastructure/security-audit/text-detector.js";
const input: ModerationInput = {
  operation_id: "o",
  request_id: "r",
  tenant_id: "t",
  account_id: "a",
  model_id: "m",
  model_version: "1",
  policy_ref: "p",
  direction: "output",
  text: "synthetic",
};
test("gateway validates destinations before sending credentials and disables redirects", async () => {
  for (const url of [
    "http://external.example/check",
    "https://user:pass@example.com/check",
    "file:///tmp/x",
  ])
    expect(new GatewayTextDetector(url, "token").configured()).toBe(false);
  let options: RequestInit | undefined;
  const detector = new GatewayTextDetector(
    "http://127.0.0.1/check",
    "token",
    async (_url, opts) => {
      options = opts;
      return new Response(
        JSON.stringify({
          Code: 200,
          RequestId: "r",
          Data: { Suggestion: "pass" },
        }),
      );
    },
  );
  expect((await detector.check(input)).suggestion).toBe("pass");
  expect(options?.redirect).toBe("error");
  const invalid = new GatewayTextDetector(
    "https://example.com",
    "token",
    async () => new Response("null"),
  );
  await expect(invalid.check(input)).rejects.toThrow(
    "moderation_invalid_response",
  );
});
test("observe records valid R4 but refuses failure; Unicode limit counts codepoints", async () => {
  let calls = 0;
  const records: any[] = [];
  const svc = new ModerationService(
    [{ ref: "p", mode: "observe" }],
    {
      async check() {
        calls++;
        return {
          suggestion: "pass",
          risk_level: "R4",
          request_id: "r",
          labels: [],
        };
      },
    },
    {
      async save(r) {
        records.push(r);
      },
    },
  );
  expect((await svc.check({ ...input, text: "😀".repeat(2000) })).allowed).toBe(
    true,
  );
  expect(records[0].suggestion).toBe("block");
  expect((await svc.check({ ...input, text: "😀".repeat(2001) })).allowed).toBe(
    false,
  );
  expect(calls).toBe(1);
  expect(records[1].raw.failure_reason).toBe("text_too_long");
  const failed = new ModerationService(
    [{ ref: "p", mode: "observe" }],
    {
      async check() {
        throw Error("secret");
      },
    },
    {
      async save(r) {
        records.push(r);
      },
    },
  );
  expect((await failed.check(input)).allowed).toBe(false);
  expect(JSON.stringify(records)).not.toContain("secret");
});

test("audit source derives from direction and attribution despite supplied source", async () => {
  const records: any[] = [];
  const service = new ModerationService(
    [{ ref: "p", mode: "enforce" }],
    {
      async check() {
        return { suggestion: "pass", request_id: "r", labels: [], risk_level: null };
      },
    },
    { async save(record) { records.push(record); } },
  );
  await service.check({ ...input, direction: "output", content_source: "current_user" });
  await service.check({ ...input, direction: "input", input_attribution: "current_user", content_source: "model_output" });
  await service.check({ ...input, direction: "input", input_attribution: "mixed_context", content_source: "current_user" });
  expect(records.map(record => record.raw.content_source)).toEqual([
    "model_output", "current_user", "inference_context",
  ]);
});
