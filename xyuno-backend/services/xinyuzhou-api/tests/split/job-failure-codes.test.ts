import assert from "node:assert/strict";
import test from "node:test";
import { BusinessError as HttpError } from "../../src/shared/errors.js";
import { JobsService } from "../../src/business/jobs/service.js";
import { jobAsync, jobHttpAsync } from "../../src/api/jobs/errors.js";
import type { Job } from "../../src/business/ports/jobs.js";

// D3 用户 2026-12-28 授权修复（Q2）。1212（fddef8b7）的任务失败记录在任何 BusinessError 上都保留真实 code/message；
// remake 把 HTTP 版错误按状态表转为业务错误，402、413、504 与非标准状态码不在表内而原样抛出，被记成 generation_failed。
async function failedWith(status: number) {
  let failure: any;
  const service = new JobsService({
    algorithms: {},
    unit: {
      jobs: { failJob: async (values: any[]) => { failure = JSON.parse(values[2]); }, jobOutcome: async () => ({ rows: [] }) },
      actions: { update: async () => {} },
    },
    // The runtime wraps the same call with jobAsync (src/runtime/jobs.ts).
    identity: { authenticateCredential: () => jobAsync(async () => { throw new HttpError(status, `upstream_${status}`, `上游返回 ${status}`, { reason: "x" }); }) },
    credential: { open: () => "credential" },
  } as any);
  const job = { id: "job", account_id: "a", request_id: "request", kind: "turn", input: { conversation: { configuration_id: "app" } } } as Job;
  await service.execute(job, { account: null, controller: new AbortController(), accountId: "a" } as any);
  return failure;
}
test("failJob keeps the real code, message and details for 402, 413, 504 and non-standard statuses", async () => {
  for (const status of [402, 413, 504, 418, 500]) {
    const failure = await failedWith(status);
    assert.deepEqual({ code: failure.code, message: failure.message, details: failure.details },
      { code: `upstream_${status}`, message: `上游返回 ${status}`, details: { reason: "x" } }, String(status));
  }
});
test("failJob still records generation_failed for errors that carry no code", async () => {
  let failure: any;
  const service = new JobsService({
    algorithms: {},
    unit: { jobs: { failJob: async (values: any[]) => { failure = JSON.parse(values[2]); }, jobOutcome: async () => ({ rows: [] }) }, actions: { update: async () => {} } },
    identity: { authenticateCredential: () => jobAsync(async () => { throw new Error("boom"); }) },
    credential: { open: () => "credential" },
  } as any);
  const job = { id: "job", account_id: "a", request_id: "request", kind: "turn", input: { conversation: { configuration_id: "app" } } } as Job;
  await service.execute(job, { account: null, controller: new AbortController(), accountId: "a" } as any);
  assert.equal(failure.code, "generation_failed");
});
test("the request path still answers with the original HTTP status and code", async () => {
  for (const status of [400, 402, 404, 413, 418, 500, 502, 503, 504]) {
    const thrown = await jobHttpAsync(() => jobAsync(async () => { throw new HttpError(status, `code_${status}`, `message ${status}`, { n: status }); })).catch(error => error);
    assert.ok(thrown instanceof HttpError, String(status));
    assert.deepEqual({ status: thrown.status, code: thrown.code, message: thrown.message, details: thrown.details },
      { status, code: `code_${status}`, message: `message ${status}`, details: { n: status } }, String(status));
  }
  const plain = new Error("boom");
  assert.equal(await jobHttpAsync(async () => { throw plain; }).catch(error => error), plain);
});
