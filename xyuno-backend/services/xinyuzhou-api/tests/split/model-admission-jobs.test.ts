import { test } from "node:test";
import assert from "node:assert/strict";
import { JobsService } from "../../src/business/jobs/service.js";
import type { Job, JobAccount } from "../../src/business/ports/jobs.js";

test("queued model authorization stays bound to the producing tenant and node", () => {
  const job = {
    input: { model_target: { tenant_id: "tenant", node_id: "client" } },
  } as Job;
  const account = { tenant_id: "tenant" } as JobAccount;
  const check = (
    modelTarget?: { tenant_id: string; node_id: string },
    actor = account,
  ) =>
    JobsService.prototype.assertModelTarget.call(
      { modelTarget } as JobsService,
      job,
      actor,
    );
  assert.throws(() => check(), { code: "model_not_available" });
  assert.throws(() => check({ tenant_id: "tenant", node_id: "other" }), {
    code: "model_not_available",
  });
  assert.throws(
    () =>
      check({ tenant_id: "tenant", node_id: "client" }, {
        tenant_id: "other",
      } as JobAccount),
    { code: "model_not_available" },
  );
  check({ tenant_id: "tenant", node_id: "client" });
  job.input.model_target = undefined;
  check();
});

test("real step retries retain request identity and cached completion never invokes inference again", async () => {
  const target = { tenant_id: "tenant", node_id: "client" };
  const account = { tenant_id: "tenant" } as JobAccount;
  let calls = 0;
  let row: any;
  let service: JobsService;
  const repository = {
    lockLease: async () => ({
      rows: [{ status: "running", lease_owner: service.owner }],
    }),
    insertStep: async (values: any[]) => {
      row ??= {
        request_id: values[2],
        request: JSON.parse(values[3]),
        result: null,
      };
      return { rows: [] };
    },
    step: async () => ({ rows: [row] }),
    saveStep: async (values: any[]) => {
      row.result = JSON.parse(values[2]);
      return { rows: [{ job_id: "task" }] };
    },
  };
  const scope = { jobs: repository };
  service = new JobsService({
    modelTarget: target,
    algorithms: {},
    unit: { ...scope, transaction: async (run: any) => run(scope) },
    identity: {},
    credential: {},
    inference: {
      generate: async () => {
        calls++;
        return { text: "done" };
      },
    },
  } as any);
  const job = {
    id: "task",
    account_id: "a",
    request_id: "parent",
    kind: "turn",
    input: { model_target: target, conversation: { configuration_id: "app" } },
  } as Job;
  const entry = { account, controller: new AbortController() } as any;
  const request = { model: "old-conversation-model", messages: [] };
  service.modelTarget.node_id = "wrong";
  // Use a separate persisted binding, as a database roundtrip does.
  job.input.model_target = { ...target, node_id: "client" };
  await assert.rejects(service.step(job, entry, "answer", request), {
    code: "model_not_available",
  });
  assert.equal(calls, 0);
  const requestId = row.request_id;
  service.modelTarget.node_id = "client";
  assert.equal(
    (await service.step(job, entry, "answer", request)).text,
    "done",
  );
  assert.equal(row.request_id, requestId);
  assert.equal(calls, 1);
  service.modelTarget.node_id = "wrong";
  assert.equal(
    (await service.step(job, entry, "answer", request)).text,
    "done",
  );
  assert.equal(calls, 1);
  let reviews = 0;
  service.inference.review = async () => { reviews++; throw new Error('synthetic moderation block'); };
  // Managed replay must recheck its node binding before reading cached content.
  await assert.rejects(service.step(job, entry, "answer", request), {code:"model_not_available"});
  assert.equal(reviews,0);
  service.modelTarget.node_id = "client";
  await assert.rejects(service.step(job, entry, "answer", request), /synthetic moderation block/);
  assert.equal(reviews,1);
  assert.equal(calls,1);
  // Recover the optional technical fallback without rechecking nonexistent content
  // or sending another supplier request.
  row.result = null;
  service.inference.generate = async () => {
    calls++;
    throw Object.assign(new Error("synthetic outage"), {code: "inference_unavailable"});
  };
  const optional = {optional: true};
  const fallback = await service.step(job, entry, "answer", request, optional);
  assert.deepEqual(fallback, {text: "", skipped: "inference_unavailable"});
  assert.deepEqual(await service.step(job, entry, "answer", request, optional), fallback);
  assert.equal(reviews,1);
  assert.equal(calls,2);
  row.result = null;
  job.input.model_target = undefined;
  await assert.rejects(service.step(job, entry, "answer", request), {
    code: "model_not_available",
  });
  assert.equal(calls, 2);
});

test("execute rejects unbound historical jobs on managed workers before budget or billing", async () => {
  let budgets = 0;
  let failure: any;
  const jobs = {
    failJob: async (values: any[]) => {
      failure = JSON.parse(values[2]);
    },
    jobOutcome: async () => ({ rows: [] }),
  };
  const service = new JobsService({
    modelTarget: { tenant_id: "t", node_id: "n" },
    algorithms: {},
    unit: { jobs, actions: { update: async () => {} } },
    identity: {
      authenticateCredential: async () => ({
        id: "a",
        tenant_id: "t",
        grants: ["chat:text", "history:write"],
      }),
    },
    credential: { open: () => "credential" },
    inference: {
      budget: async () => {
        budgets++;
        throw new Error("unexpected");
      },
    },
  } as any);
  const job = {
    id: "job",
    account_id: "a",
    request_id: "request",
    kind: "turn",
    input: { conversation: { model: "historical", configuration_id: "app" } },
  } as Job;
  await service.execute(job, {
    account: null,
    controller: new AbortController(),
    accountId: "a",
  } as any);
  assert.equal(budgets, 0);
  assert.equal(failure.code, "model_not_available");
});
