import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { Database } from "../../src/data/database.js";
import { migrateCaseSchema } from "../../src/data/cases/migrations.js";
import { PgModerationQuota } from "../../src/data/security-audit/provider-quota.js";
import { AliyunActiveGuard } from "../../src/infrastructure/security-audit/aliyun-active.js";
import type { ModerationProviderCall } from "../../src/business/ports/moderation-monitor.js";
import { temporaryPostgres } from "../helpers/postgres.mjs";

const config = {region: "cn-beijing", accountId: "quota-synthetic", accessKeyId: "SyntheticKey", accessKeySecret: "fixture"};
const textService = "response_security_check_pro";
const audioService = "audio_security_check";
const text = {serviceCode: textService, dataId: "sync", content: {text: "synthetic"}};
const audio = {dataId: "audio", audioUrl: "https://assets.example.test/fixture.wav"};
type Transport = NonNullable<ConstructorParameters<typeof AliyunActiveGuard>[1]>;

async function fixture(t: TestContext) {
  const postgres = temporaryPostgres();
  const first = new Database(postgres.config, "public");
  const second = new Database(postgres.config, "public");
  t.after(async () => {
    await Promise.all([first.close(), second.close()]);
    await postgres.close();
  });
  await migrateCaseSchema(first);
  async function provision(account: string, region: string, rate = 20) {
    await first.query(`
      INSERT INTO business_archive.moderation_provider_quotas
        (provider_account_id,region,service_code,lane,requests_per_second,concurrency,queue_capacity)
      SELECT $1,$2,service,lane,$3,1,1
      FROM unnest(ARRAY['*',$4,$5,'query_security_check_pro']) service
      CROSS JOIN unnest(ARRAY['realtime','async_work']) lane
    `, [account, region, rate, textService, audioService]);
  }
  await provision(config.accountId, config.region);
  const observed: ModerationProviderCall[] = [];
  const services = (transport: Transport, override?: Partial<typeof config>) => [first, second].map(db =>
    new AliyunActiveGuard({...config, ...override}, transport, {
      quota: new PgModerationQuota(db), observeProvider: row => observed.push(row),
    }),
  ) as [AliyunActiveGuard, AliyunActiveGuard];
  return {first, provision, services, observed};
}

function reply(init: RequestInit) {
  const action = new Headers(init.headers).get("x-acs-action");
  const params = JSON.parse(new URLSearchParams(String(init.body)).get("ServiceParameters")!);
  if (action === "MultiModalGuardAsync")
    return Response.json({Code: 200, RequestId: "submitted", Data: {TaskId: "task-1", DataId: params.dataId}});
  if (action === "MultiModalGuardAsyncResult")
    return Response.json({Code: 200, RequestId: "polled", Data: {TaskId: params.taskId}});
  return Response.json({Code: 200, RequestId: "checked", Data: {DataId: params.dataId, Suggestion: "Pass",
    Detail: [{Level: "none", Result: [{Label: "nonLabel"}]}]}});
}

async function waitForQueued(db: Database) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const queued = await db.query("SELECT 1 FROM business_archive.moderation_provider_tickets WHERE admitted_at IS NULL");
    if (queued.rowCount === 1) return;
    await wait(10);
  }
  assert.fail("work request never reached the shared queue");
}

test("two independent PostgreSQL pools share work concurrency and queue while realtime retains capacity", async t => {
  const {first, services, observed} = await fixture(t);
  let calls = 0;
  let announce!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => {announce = resolve;});
  const blocked = new Promise<void>(resolve => {release = resolve;});
  const [a, b] = services(async (_url, init) => {
    calls++;
    if (new Headers(init.headers).get("x-acs-action") === "MultiModalGuardAsync") {
      announce();
      await blocked;
    }
    return reply(init);
  });
  const submitting = a.submitAudio(audio);
  try {
    await started;
    const polling = b.audioResult({taskId: "task-1", signal: AbortSignal.timeout(400)});
    await waitForQueued(first);
    const overCapacity = await a.check({...text, lane: "async_work"});
    assert.equal(overCapacity.failure_reason, "moderation_rate_limited");
    assert.equal((await b.check(text)).suggestion, "pass");
    assert.equal((await polling).failure_reason, "moderation_timeout");
    assert.equal(calls, 2, "queue overflow and expired poll did not reach Aliyun");
    assert.equal((await first.query("SELECT 1 FROM business_archive.moderation_provider_tickets WHERE admitted_at IS NULL")).rowCount, 0);
  } finally {
    release();
  }
  assert.equal((await submitting).taskId, "task-1");
  assert.equal((await b.audioResult({taskId: "task-1"})).pending, true);
  assert.deepEqual(observed.map(event => [event.action, event.lane]), [
    ["MultiModalGuard", "realtime"],
    ["MultiModalGuardAsync", "async_work"],
    ["MultiModalGuardAsyncResult", "async_work"],
  ]);
});

test("aggregate rate and 429 cooldown cross replicas, RAM keys, and shared service lanes", async t => {
  const {first, provision, services, observed} = await fixture(t);
  await first.query(`
    UPDATE business_archive.moderation_provider_quotas
    SET requests_per_second=1 WHERE service_code='*' AND lane='realtime'
  `);
  const sent: string[] = [];
  let throttle = true;
  const transport: Transport = async (_url, init) => {
    const service = new URLSearchParams(String(init.body)).get("Service")!;
    sent.push(service);
    if (throttle && service === textService) {
      throttle = false;
      return new Response("temporarily unavailable", {status: 429, headers: {"Retry-After": "3"}});
    }
    return reply(init);
  };
  const [a] = services(transport);
  const [, b] = services(transport, {accessKeyId: "RotatedKey"});
  const denied = await a.check(text);
  assert.equal(denied.failure_reason, "moderation_rate_limited");
  assert.equal(denied.suggestion, "unconfirmed");
  assert.equal((await b.check({...text, lane: "async_work"})).failure_reason, "moderation_rate_limited");
  const input = {...text, serviceCode: "query_security_check_pro"};
  assert.equal((await b.check({...input, signal: AbortSignal.timeout(150)})).failure_reason, "moderation_timeout");

  await provision(config.accountId, "cn-shanghai");
  await provision("another-account", config.region);
  const [otherRegion] = services(transport, {region: "cn-shanghai"});
  const [otherAccount] = services(transport, {accountId: "another-account"});
  const [unknown] = services(transport, {accountId: "no-matching-quotas"});
  assert.equal((await otherRegion.check(text)).suggestion, "pass");
  assert.equal((await otherAccount.check(text)).suggestion, "pass");
  assert.equal((await unknown.check(text)).failure_reason, "moderation_not_configured");
  assert.deepEqual(sent, [textService, textService, textService]);
  assert.equal(observed[0].failure_reason, "moderation_rate_limited");
  const timer = await first.query(`
    SELECT min(blocked_until) > clock_timestamp() + interval '1 second' AS shared
    FROM business_archive.moderation_provider_quotas
    WHERE provider_account_id=$1 AND region=$2 AND service_code=$3
  `, [config.accountId, config.region, textService]);
  assert.equal(timer.rows[0].shared, true);
  await wait(3100);
  assert.equal((await b.check(text)).suggestion, "pass");
  assert.equal(sent.length, 4);
});

test("transport deadline keeps late success unconfirmed", async t => {
  const {services, observed} = await fixture(t);
  const [guard] = services(async (_url, init) => {
    assert.equal(init.signal?.aborted, false);
    await wait(150);
    return reply(init);
  });
  const result = await guard.check({...text, signal: AbortSignal.timeout(100)});
  assert.equal(result.suggestion, "unconfirmed");
  assert.equal(result.failure_reason, "moderation_timeout");
  assert.equal(observed[0].failure_reason, "moderation_timeout");
});
