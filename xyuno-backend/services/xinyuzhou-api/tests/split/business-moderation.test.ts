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
    false,
  );
  expect(records[0].suggestion).toBe("block");
  expect(records[0].raw.provider_suggestion).toBe("pass");
  expect(records[0].raw.routing_review).toBe("restricted");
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

test("private watch gives rewrite guidance in enforce and remains observation in observe", async () => {
  const records: any[] = [];
  for (const mode of ["enforce", "observe"] as const) {
    const service = new ModerationService([{ ref: "p", mode }], {
      async check() {
        return {suggestion: "watch", risk_level: null, request_id: "fixture", labels: ["暴恐"]};
      },
    }, { async save(record) { records.push(record); } });
    expect((await service.check(input)).allowed).toBe(mode === "observe");
  }
  expect(records.map(record => record.raw.routing_level)).toEqual(["R2", "R2"]);
  expect(records.map(record => record.raw.routing_action)).toEqual(["safe_response", "allow"]);
  expect(records.map(record => record.raw.routing_review)).toEqual(["none", "none"]);
  expect(records.map(record => record.raw.routing_categories)).toEqual([
    ["violence_or_terrorism"], ["violence_or_terrorism"],
  ]);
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

test("policy version change cannot replay an earlier allowed decision", async () => {
  const decisions = new Map<string, any>();
  const records: any[] = [];
  let calls = 0;
  const store = {
    async claim(id: string, digest: string) {
      const prior = decisions.get(id);
      if (prior) return { fresh: false, ...prior };
      decisions.set(id, { digest, allowed: false });
      return { fresh: true, digest, allowed: false };
    },
    async complete(id: string, allowed: boolean) { decisions.get(id).allowed = allowed; },
    async save(record: any) { records.push(record); },
  };
  const service = (version: string) => new ModerationService(
    [{ ref: "p", mode: "enforce", version }],
    { async check() { calls++; return { suggestion: version === "v1" ? "pass" as const : "block" as const, request_id: "r", labels: [], risk_level: null }; } }, store,
  );
  expect((await service("v1").check(input)).allowed).toBe(true);
  expect((await service("v1").check(input)).allowed).toBe(true);
  expect((await service("v2").check(input)).allowed).toBe(false);
  expect(calls).toBe(2);
  expect(records.map(record => record.raw.policy_version)).toEqual(["v1", "v2"]);
  expect(records[0].id).not.toBe(records[1].id);
});

test("gateway failures leave correlated unconfirmed audit records without raw content", async () => {
  for (const fault of ["timeout", "rate", "malformed"]) {
    const records: any[] = [];
    const detector = new GatewayTextDetector("http://127.0.0.1/check", "token", async () => {
      if (fault === "timeout") throw new DOMException("synthetic timeout", "TimeoutError");
      return fault === "rate" ? new Response("limited", { status: 429 }) : Response.json({ Code: 200, RequestId: "r", Data: { Suggestion: "invalid" } });
    });
    const service = new ModerationService([{ ref: "p", mode: "enforce", version: "v2" }], detector, { async save(record) { records.push(record); } });
    expect((await service.check(input)).allowed).toBe(false);
    expect(records.length).toBe(1);
    expect(records[0].raw.status).toBe("unconfirmed");
    expect(records[0].raw.request_id).toBe(input.request_id);
    expect(records[0].raw.policy_version).toBe("v2");
    expect(records[0].content).toBeNull();
    expect(records[0].raw.failure_reason).toBe(fault === "timeout" ? "moderation_transport_failed" : fault === "rate" ? "moderation_rate_limited" : "moderation_invalid_response");
  }
});

test("unknown gateway suggestions never clear risk and only explicit R4 goes to restricted review", async () => {
  for (const risk of ["R0", "R1", "R4"]) {
    const records: any[] = [];
    const detector = new GatewayTextDetector("http://127.0.0.1/check", "token", async () =>
      Response.json({Code: 200, RequestId: "fixture", Data: {Suggestion: "Unknown", RiskLevel: risk}}));
    const service = new ModerationService([{ref: "p", mode: "observe"}], detector, {
      async save(record) { records.push(record); },
    });
    const reply = await service.check(input);
    expect(reply.allowed).toBe(false);
    expect(records[0].raw.provider_suggestion).toBe("Unknown");
    expect(records[0].raw.provider_risk_level).toBe(risk);
    expect(records[0].raw.routing_review).toBe(risk === "R4" ? "restricted" : "none");
    expect(records[0].raw.routing_action).toBe(risk === "R4" ? "isolate" : "hold");
    expect(records[0].raw.failure_reason).toBe("moderation_invalid_response");
  }
});

test("unfinished claims return pending without detector retry or audit fabrication", async () => {
  let calls = 0, saves = 0;
  const service = new ModerationService([{ref: "p", mode: "enforce"}], {
    async check() { calls++; throw Error("unexpected retry"); },
  }, {
    async claim(_id, digest) {return {fresh: false, allowed: false, digest, completed: false};},
    async save() {saves++;},
  });
  const reply = await service.check(input);
  expect(reply.allowed).toBe(false);
  expect(reply.status).toBe("pending");
  expect(calls).toBe(0); expect(saves).toBe(0);
});

test("audit measures detector attempts and distinguishes uncertain decisions", async () => {
  const records: any[] = [];
  const service = new ModerationService([{ref: "p", mode: "observe"}], {
    async check() {throw Error("moderation_upstream_failed");},
  }, {async save(record) {records.push(record);}});
  expect((await service.check(input)).allowed).toBe(false);
  expect(records[0].raw.detector_called).toBe(true);
  expect(records[0].raw.detection_duration_ms).toBeGreaterThanOrEqual(0);
  expect(records[0].raw.moderation_disposition).toBe("unconfirmed");
  expect(records[0].raw.user_violation_confirmed).toBe(false);
  expect((await service.check({...input, text: "😀".repeat(2001)})).allowed).toBe(false);
  expect(records[1].raw.detector_called).toBe(false);
  expect(records[1].raw.detection_duration_ms).toBeNull();
});
