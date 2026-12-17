import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { test } from "bun:test";
import { AliyunActiveGuard, aliyunActiveGuardFromEnv, aliyunTextDetector } from "../../src/infrastructure/security-audit/aliyun-active.js";
import type { ModerationInput } from "../../src/business/moderation/service.js";

const config = {region: "cn-beijing", accountId: "synthetic-account",
  accessKeyId: "SyntheticId", accessKeySecret: "synthetic key", securityToken: "synthetic sts"};
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const context: ModerationInput = {
  direction: "input", operation_id: "operation/private", request_id: "request", tenant_id: "tenant",
  model_id: "model", model_version: "1", account_id: "personal account", policy_ref: "policy",
  input_attribution: "current_user", text: "synthetic text",
};

test("signed Green HTTP sync and asynchronous audio preserve provider identity and never forward account IDs", async () => {
  const calls: string[] = [];
  const mock = Bun.serve({port: 0, hostname: "127.0.0.1", fetch: async request => {
    const auth = request.headers.get("authorization");
    const [, names, signature] = /^ACS3-HMAC-SHA256 Credential=SyntheticId,SignedHeaders=(.+),Signature=([a-f0-9]{64})$/.exec(auth!)!;
    const body = await request.text();
    assert.equal(request.headers.get("x-acs-content-sha256"), hash(body));
    assert.equal(request.headers.get("x-acs-security-token"), "synthetic sts");
    assert.equal(request.headers.get("x-acs-version"), "2022-03-02");
    assert.equal(request.method, "POST");
    const canonical = names.split(";").map(name => name + ":" + request.headers.get(name)).join("\n");
    const signed = hash(["POST", "/", "", canonical + "\n", names, hash(body)].join("\n"));
    assert.equal(signature, createHmac("sha256", config.accessKeySecret).update("ACS3-HMAC-SHA256\n" + signed).digest("hex"));
    const form = new URLSearchParams(body);
    const params = JSON.parse(form.get("ServiceParameters")!);
    assert.ok(!Object.hasOwn(params, "accountId"));
    const action = request.headers.get("x-acs-action")!;
    calls.push(action);
    switch (action) {
      case "MultiModalGuard":
        assert.equal(form.get("Service"), "query_security_check_pro");
        assert.deepEqual(params, {dataId: hash(JSON.stringify([context.tenant_id, context.account_id, context.operation_id])), content: context.text});
        return Response.json({Code: 200, RequestId: "scan-sync", Data: {DataId: params.dataId, Suggestion: "Block",
          Detail: [{Level: "high", Result: [{Label: "political_entity", Level: "high",
            Ext: {RiskWords: "never persist raw content"}}]}]}});
      case "MultiModalGuardAsync":
        assert.equal(form.get("Service"), "audio_security_check");
        assert.deepEqual(params, {dataId: hash("audio-operation"), url: "https://assets.example.test/signed.wav"});
        return Response.json({Code: 200, RequestId: "submit-audio", Data: {TaskId: "task-1", DataId: params.dataId}});
      default:
        assert.deepEqual(params, {taskId: "task-1"});
        if (calls.length === 3)
          return Response.json({Code: 200, RequestId: "poll-pending", Data: {TaskId: "task-1"}});
        return Response.json({code: 200, requestId: "poll-completed", data: {TaskId: "task-1", DataId: hash("audio-operation"),
          Suggestion: "pass", AudioResult: {SliceNum: 1, sliceDetails: [{Text: "private transcript",
            Detail: [{level: "none", result: [{label: "nonLabel"}]}]}]}}});
    }
  }});
  try {
    const guard = new AliyunActiveGuard(config, (url, options) => {
      assert.equal(url, "https://green-cip.cn-beijing.aliyuncs.com/");
      assert.equal(options.redirect, "error");
      return fetch(mock.url, options);
    });
    const detector = aliyunTextDetector(guard, new Set());
    assert.equal((await detector.check({...context, input_attribution: "mixed_context"})).failure_reason, "moderation_context_not_authorized");
    assert.equal(calls.length, 0);
    const sync = await detector.check(context);
    assert.equal(sync.provider, "aliyun_green");
    assert.equal(sync.provider_account_id, "synthetic-account");
    assert.equal(sync.region, "cn-beijing");
    assert.equal(sync.request_id, "scan-sync");
    assert.equal(sync.provider_data_id, hash(JSON.stringify([context.tenant_id, context.account_id, context.operation_id])));
    assert.equal(sync.original_suggestion, "Block");
    assert.deepEqual(sync.labels, ["political_entity"]);
    assert.ok(!JSON.stringify(sync).includes("never persist"));
    const audio = await guard.submitAudio({dataId: "audio-operation", audioUrl: "https://assets.example.test/signed.wav"});
    assert.equal(audio.taskId, "task-1");
    assert.equal(audio.result.request_id, "submit-audio");
    assert.equal((await guard.audioResult({taskId: audio.taskId!})).pending, true);
    const finished = await guard.audioResult({taskId: audio.taskId!});
    assert.equal(finished.suggestion, "pass");
    assert.equal(finished.request_id, "poll-completed");
    assert.ok(!JSON.stringify(finished).includes("private transcript"));
    assert.deepEqual(calls, ["MultiModalGuard", "MultiModalGuardAsync", "MultiModalGuardAsyncResult", "MultiModalGuardAsyncResult"]);
  } finally {mock.stop(true);}
});

test("active Green validates region and permissions assumptions and classifies failures without retry", async () => {
  const env = {GUARDRAIL_ACTIVE_PROVIDER: "aliyun", GUARDRAIL_ALIYUN_REGION: config.region, GUARDRAIL_ALIYUN_ACCOUNT_ID: config.accountId,
    GUARDRAIL_ALIYUN_ACCESS_KEY_ID: config.accessKeyId, GUARDRAIL_ALIYUN_ACCESS_KEY_SECRET: config.accessKeySecret};
  assert.equal(aliyunActiveGuardFromEnv({}), undefined);
  assert.throws(() => aliyunActiveGuardFromEnv(env), /provider_selection/);
  assert.throws(() => aliyunActiveGuardFromEnv({...env, GUARDRAIL_BAILIAN_NATIVE_ENABLED: "0", ALIBABA_CLOUD_ACCESS_KEY_ID: config.accessKeyId}), /separate_credentials/);
  assert.throws(() => new AliyunActiveGuard({...config, region: "cn-chengdu", network: "vpc"}), /invalid_aliyun/);
  const faultResponses = [
    [Response.json({Code: "NoPermission", RequestId: "permission"}, {status: 403}), "moderation_permission_denied"],
    [Response.json({Code: 588, RequestId: "capacity"}), "moderation_rate_limited"],
    [Response.json({Code: 581, RequestId: "timeout"}), "moderation_timeout"],
    [Response.json({Code: 200, RequestId: "malformed", Data: {Suggestion: "pass"}}), "moderation_invalid_response"],
    [Response.json({Code: 200, RequestId: "mismatch", Data: {DataId: "other", Suggestion: "pass", Detail: []}}), "moderation_invalid_response"],
    [Response.json(null), "moderation_invalid_response"],
  ] as const;
  for (const [response, expected] of faultResponses) {
    let calls = 0;
    const guard = new AliyunActiveGuard(config, async () => {calls++; return response;});
    const result = await guard.check({serviceCode: "response_security_check_pro", dataId: "reply", content: {text: "synthetic"}});
    assert.equal(result.suggestion, "unconfirmed");
    assert.equal(result.failure_reason, expected);
    assert.equal(calls, 1);
  }
});
