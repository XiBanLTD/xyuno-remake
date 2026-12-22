import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { ModelAdmission } from "../../src/business/inference/model-admission.js";
import { moderatedInference, type ModerationConnectConfig } from "../../src/runtime/inference-moderation.js";

const admission = new ModelAdmission(async () => ({
  tenant_id: "t",
  models: [{ id: "m", version: 1, guardrail_policy_ref: "p", provider_id: "p", upstream_model: "m", permissions: [] }],
}));
const account = { id: "a", tenant_id: "t" };
const options = { requestId: "r", configuration: "c", signal: new AbortController().signal };
const token = "x".repeat(32);

type Handler = (body: any, req: IncomingMessage, res: ServerResponse) => void;
async function peerServer(handler: Handler) {
  const bodies: any[] = [];
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      const body = JSON.parse(text);
      bodies.push(body);
      handler(body, req, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    bodies,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
const allow: Handler = (body, _req, res) => {
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ code: "ok", data: { operation_id: body.operation_id, direction: body.direction, policy_version: null, allowed: true } }));
};
/** An origin nothing listens on: connecting is refused (ECONNREFUSED). */
async function deadOrigin() {
  const peer = await peerServer(allow);
  await peer.close();
  return peer.origin;
}
async function run(first: string, connect: ModerationConnectConfig | undefined, timeoutMs?: number) {
  let calls = 0;
  const source = { budget: async () => ({}), cancel: async () => {}, generate: async () => { calls++; return { text: "safe" }; } } as any;
  const executor = moderatedInference(source, admission, { origin: first, token, timeoutMs }, "direct", undefined, connect);
  const outcome = await executor.generate(account, { model: "m", messages: [{ role: "user", content: "hello" }] }, options).then(
    () => "allowed",
    () => "denied",
  );
  return { outcome, calls };
}

test("connection refused retries once on the next origin with the same operation_id", async () => {
  const dead = await deadOrigin();
  const live = await peerServer(allow);
  try {
    const result = await run(dead, { origins: [dead, live.origin], retry: true });
    assert.deepEqual(result, { outcome: "allowed", calls: 1 });
    assert.deepEqual(live.bodies.map((body) => body.direction), ["input", "output"]);
    assert.match(live.bodies[0].operation_id, /^r:input:current_user:[0-9a-f]{64}$/);
  } finally { await live.close(); }
});

test("a 500 response is not retried", async () => {
  const failing = await peerServer((_body, _req, res) => { res.statusCode = 500; res.end("{}"); });
  const live = await peerServer(allow);
  try {
    const result = await run(failing.origin, { origins: [failing.origin, live.origin], retry: true });
    assert.deepEqual(result, { outcome: "denied", calls: 0 });
    assert.equal(failing.bodies.length, 1);
    assert.equal(live.bodies.length, 0);
  } finally { await failing.close(); await live.close(); }
});

test("connection refused is not retried when the switch is off or no connect config is given", async () => {
  const dead = await deadOrigin();
  const live = await peerServer(allow);
  try {
    for (const connect of [{ origins: [dead, live.origin], retry: false }, undefined]) {
      assert.deepEqual(await run(dead, connect), { outcome: "denied", calls: 0 });
    }
    assert.equal(live.bodies.length, 0);
  } finally { await live.close(); }
});

test("ECONNRESET, request timeout and malformed replies are not retried", async () => {
  const live = await peerServer(allow);
  const reset = await peerServer((_body, req) => { req.socket.destroy(); });
  const slow = await peerServer(() => {});
  const malformed = await peerServer((_body, _req, res) => { res.end(JSON.stringify({ code: "ok", data: { allowed: true } })); });
  try {
    for (const [peer, timeoutMs] of [[reset, undefined], [slow, 150], [malformed, undefined]] as const) {
      const result = await run(peer.origin, { origins: [peer.origin, live.origin], retry: true }, timeoutMs);
      assert.deepEqual(result, { outcome: "denied", calls: 0 });
      assert.equal(peer.bodies.length, 1);
    }
    assert.equal(live.bodies.length, 0);
  } finally { await live.close(); await reset.close(); await slow.close(); await malformed.close(); }
});

test("an unresolvable host (ENOTFOUND) retries on the next origin", async () => {
  const live = await peerServer(allow);
  try {
    const result = await run("https://moderation.invalid", { origins: ["https://moderation.invalid", live.origin], retry: true });
    assert.deepEqual(result, { outcome: "allowed", calls: 1 });
    assert.equal(live.bodies.length, 2);
  } finally { await live.close(); }
});

test("a failed retry is logged with attempts 2 and the turn is still denied", async (t) => {
  const dead = await deadOrigin();
  const warn = t.mock.method(console, "warn", () => {});
  assert.deepEqual(await run(dead, { origins: [dead], retry: true }), { outcome: "denied", calls: 0 });
  const events = warn.mock.calls.map((call) => JSON.parse(String(call.arguments[0])));
  assert.deepEqual(events.map((event) => [event.event, event.attempts]), [["guardrail.peer_unconfirmed", 2]]);
});

test("connect settings parse and reject invalid values", async () => {
  const { moderationConnectConfig } = await import("../../src/runtime/inference-moderation.js");
  assert.equal(moderationConnectConfig({}), undefined);
  assert.equal(moderationConnectConfig({ INFERENCE_MODERATION_CONNECT_RETRY: "0" }), undefined);
  assert.deepEqual(moderationConnectConfig({ INFERENCE_MODERATION_CONNECT_RETRY: "1" }), { origins: undefined, retry: true });
  assert.deepEqual(
    moderationConnectConfig({ INFERENCE_MODERATION_ORIGINS: "https://a.example, http://127.0.0.1:9/", INFERENCE_MODERATION_CONNECT_RETRY: "1" }),
    { origins: ["https://a.example", "http://127.0.0.1:9"], retry: true },
  );
  assert.deepEqual(
    moderationConnectConfig({ INFERENCE_MODERATION_ORIGINS: "https://a.example" }),
    { origins: ["https://a.example"], retry: false },
  );
  for (const retry of [undefined, "", "0"])
    assert.throws(
      () => moderationConnectConfig({ INFERENCE_MODERATION_ORIGINS: "https://a.example,https://b.example", INFERENCE_MODERATION_CONNECT_RETRY: retry }),
      /requires INFERENCE_MODERATION_CONNECT_RETRY=1/,
    );
  for (const origins of ["http://remote.example", "ftp://a.example", "not a url", "https://a.example,", "https://a.example,https://a.example"])
    assert.throws(() => moderationConnectConfig({ INFERENCE_MODERATION_ORIGINS: origins }), /INFERENCE_MODERATION_ORIGINS/);
  assert.throws(() => moderationConnectConfig({ INFERENCE_MODERATION_CONNECT_RETRY: "true" }), /INFERENCE_MODERATION_CONNECT_RETRY/);
});
