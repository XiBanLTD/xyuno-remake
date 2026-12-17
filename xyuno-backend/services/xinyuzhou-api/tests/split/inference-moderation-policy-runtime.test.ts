import { test, expect } from "bun:test";
import { moderatedInference } from "../../src/runtime/inference-moderation.js";
import { ModelAdmission } from "../../src/business/inference/model-admission.js";

const account = { id: "a", tenant_id: "t" };
const options = { requestId: "policy-runtime", configuration: "c", signal: new AbortController().signal };
const admission = new ModelAdmission(async () => ({ tenant_id: "t", models: [
  { id: "qwen3.7-plus", version: 1, guardrail_policy_ref: "default-policy", provider_id: "p", upstream_model: "default", permissions: [] },
  { id: "explicit", version: 2, guardrail_policy_ref: "explicit-policy", provider_id: "p", upstream_model: "explicit", permissions: [] },
] }));

test("model selection binds both directions to published policy; missing models cannot bypass default", async () => {
  const bodies: any[] = [];
  let calls = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const body = await req.json(); bodies.push(body);
    return Response.json({ code: "ok", data: { policy_version: null, allowed: true, operation_id: body.operation_id, direction: body.direction } });
  } });
  try {
    const executor = moderatedInference({ budget: async () => ({}), cancel: async () => {}, generate: async () => { calls++; return { text: "safe" }; } } as any, admission, { origin: server.url.toString(), token: "x".repeat(32) });
    for (const model of [undefined, "explicit"]) {
      await executor.generate(account, { model, policy_ref: "forged", messages: [{ role: "user", content: "hello" }] }, options);
    }
    expect(bodies.map(b => [b.model_id, b.policy_ref, b.direction])).toEqual([
      ["qwen3.7-plus", "default-policy", "input"], ["qwen3.7-plus", "default-policy", "output"],
      ["explicit", "explicit-policy", "input"], ["explicit", "explicit-policy", "output"],
    ]);
    await expect(executor.generate(account, { model: "missing", messages: [{ role: "user", content: "hello" }] }, options)).rejects.toThrow();
    expect(calls).toBe(2); expect(bodies.length).toBe(4);
  } finally { server.stop(true); }
});

test("wrong moderation direction and denied output never release buffered stream events", async () => {
  let wrongDirection = true, calls = 0;
  const exposed: unknown[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const body = await req.json();
    return Response.json({ code: "ok", data: { policy_version: null, allowed: body.direction === "input", operation_id: body.operation_id, direction: wrongDirection ? "output" : body.direction } });
  } });
  try {
    const executor = moderatedInference({ budget: async () => ({}), cancel: async () => {}, generate: async (_a: unknown, _r: unknown, o: any) => {
      calls++; await o.onEvent({ type: "response.text.delta", delta: "secret" }); return { text: "secret" };
    } } as any, admission, { origin: server.url.toString(), token: "x".repeat(32) });
    const request = { messages: [{ role: "user", content: "hello" }] };
    const streamOptions = { ...options, onEvent: async (event: unknown) => { exposed.push(event); } };
    await expect(executor.generate(account, request, streamOptions)).rejects.toThrow();
    expect(calls).toBe(0);
    wrongDirection = false;
    await expect(executor.generate(account, request, streamOptions)).rejects.toThrow();
    expect(calls).toBe(1); expect(exposed).toEqual([]);
  } finally { server.stop(true); }
});

test("missing published policy refuses inference before any moderation or model call", async () => {
  let calls = 0;
  const emptyPolicy = new ModelAdmission(async () => ({ tenant_id: "t", models: [{ id: "qwen3.7-plus", version: 1, provider_id: "p", upstream_model: "m", permissions: [] }] }));
  const executor = moderatedInference({ generate: async () => { calls++; return { text: "safe" }; } } as any, emptyPolicy, { origin: "http://127.0.0.1:1", token: "x".repeat(32) });
  await expect(executor.generate(account, { messages: [{ role: "user", content: "hello" }] }, options)).rejects.toThrow();
  expect(calls).toBe(0);
});

test("policy reply changes and unchecked extra event text never escape", async () => {
  let changed = true;
  const bodies: any[] = [], exposed: unknown[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const body = await req.json(); bodies.push(body);
    return Response.json({code: "ok", data: {allowed: true, operation_id: body.operation_id,
      direction: body.direction, policy_version: changed && body.direction === "output" ? "v2" : "v1"}});
  }});
  try {
    const executor = moderatedInference({budget: async () => ({}), cancel: async () => {},
      generate: async (_a: unknown, _v: unknown, o: any) => {
        await o.onEvent({type: "response.text.delta", delta: "safe", text: "unchecked"});
        return {text: "safe"};
      }} as any, admission, {origin: server.url.toString(), token: "x".repeat(32)});
    for (const drift of [true, false]) {
      changed = drift;
      await expect(executor.generate(account, {messages: [{role: "user", content: "hi"}]},
        {...options, onEvent: async e => {exposed.push(e);}})).rejects.toThrow();
    }
    expect(bodies[0].expected_policy_version).toBeUndefined();
    expect(bodies[1].expected_policy_version).toBe("v1");
    expect(exposed).toEqual([]);
  } finally {server.stop(true);}
});
