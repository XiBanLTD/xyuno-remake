import test from "node:test";
import assert from "node:assert/strict";
import { endpointFixture } from "../../xyuno-backend/services/xinyuzhou-api/dist/tests/helpers/endpoint-fixture.mjs";
import { localCaseDatabase } from "../../xyuno-backend/services/xinyuzhou-api/dist/tests/helpers/case-split-postgres.js";
import { localPilotDatabase } from "../../xyuno-backend/services/xinyuzhou-api/dist/tests/helpers/local-pilot-database.mjs";
import {
  adminRequest,
  object,
  rows,
  str,
  ApiError,
  type Row,
} from "../src/live/infra/api";
import { inviteMessage } from "../src/live/domains/invitations/invite-content";
import { v1ApiPrefix, v1BackendPath } from "../src/live/infra/proxy-routes";
import { formSpec, type FormSpec } from "../src/live/shared/operations/forms";
test("18 modules: real business-admin HTTP with frontend form bodies and legacy state transitions", async (t) => {
  const emailAuth = {
    appId: "pa_fixture",
    legalVersion: "test-v1",
    publicOrigin: "http://127.0.0.1",
    mailer: async () => ({ requestId: "test" }),
    provision: async () => {
      throw Error("unused");
    },
  };
  const previousSplit = process.env.XYUNO_SPLIT_ENDPOINTS;
  process.env.XYUNO_SPLIT_ENDPOINTS = "1";
  t.after(() => {
    if (previousSplit === undefined) delete process.env.XYUNO_SPLIT_ENDPOINTS;
    else process.env.XYUNO_SPLIT_ENDPOINTS = previousSplit;
  });
  const f = await endpointFixture(t, "admin_ui", {
    config: { emailAuth },
    // Review decisions are only accepted through work orders, which need the case archive and its own Business database.
    caseArchive: true,
    clientReporting: true,
    createTestDatabase: process.env.XYUNO_PILOT_LOCAL_PG === "1" ? localPilotDatabase : localCaseDatabase,
    separateAdminDatabase: true,
  });
  const base = f.adminBase;
  const original = globalThis.fetch;
  let lose = false;
  const keys: string[] = [];
  globalThis.fetch = (async (input, init) => {
    const url = String(input),
      response = await original(
        url.startsWith(v1ApiPrefix + "/") ? base + v1BackendPath(url) : input,
        init,
      );
    if (
      url.startsWith(v1ApiPrefix + "/") &&
      init?.method === "POST" &&
      url.includes("/cdk")
    ) {
      keys.push(str(object(init.headers)["Idempotency-Key"]));
      if (lose) {
        lose = false;
        throw Error("response lost after commit");
      }
    }
    return response;
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = original; });
  const token = "mk-dealer",
    root = "mk-root-fixture";
  const read = (path: string) => adminRequest(token, "product/" + path);
  const write = (
    spec: FormSpec,
    changes: Record<string, string> = {},
    credential = token,
  ) =>
    adminRequest(
      credential,
      spec.path,
      spec.method,
      spec.body({ ...spec.initial, ...changes }),
    );
  const user = (method: string, path: string, body?: Row, actor = "alice") =>
    f.call(method, "/api/v1" + path, body, { actor });
  const alice = await f.account("alice"),
    bob = await f.account("bob"),
    carol = await f.account("carol");
  await assert.rejects(
    adminRequest("wrong-token", "product/overview"),
    (e: unknown) => e instanceof ApiError && e.status === 401,
  );
  await read("overview");
  // Creator, publication and report decisions are made on work orders by an assigned reviewer (the root operator).
  for (const [source, domain, action] of [
    ["creator", "creator", "approve"],
    ["publication", "review", "publish"],
    ["report", "report", "none"],
  ] as const) {
    const flow = await adminRequest(root, "product/workflows", "POST", {
      tenant_id: "tenant-a",
      source,
      domain,
      config: { name: source, actions: [action], reviewers: ["operator-root"], reasons: [], checks: [] },
    });
    await adminRequest(root, `product/workflows/${flow.id}/publish`, "POST", { revision: flow.revision });
  }
  // The decision form still posts to the legacy decision route, which must refuse it and point at the work order.
  const decide = async (
    kind: "creators" | "reviews" | "reports",
    spec: FormSpec,
    row: Row,
    changes: Record<string, string>,
    decision: Row,
  ) => {
    await assert.rejects(
      write(spec, changes),
      (e: unknown) => e instanceof ApiError && e.status === 409 && e.code === "workflow_decision_required",
    );
    const detail = await adminRequest(root, `product/${kind}/${str(row.id)}`);
    const order = await adminRequest(root, "product/work-orders/" + str(detail.work_order_id));
    const done = await adminRequest(root, `product/work-orders/${str(order.id)}/decide`, "POST", {
      revision: order.revision,
      ...decision,
    });
    assert.equal(done.state, "completed", str(done.error));
  };
  const application = await user("POST", "/creator/applications", {
    statement: "创作者资料",
  });
  await decide("creators", formSpec("creators", "通过审核", application), application,
    { reason: "符合要求" }, { conclusion: "approved", reason: "符合要求" });
  assert.equal((await adminRequest(root, "product/creators/" + application.id)).status, "approved");
  const credits = await write(formSpec("catalog", "新建"), {
    name: "积分包",
    credits: "100",
    price: "0",
  });
  let order = await user("POST", "/commerce/orders", {
    product_id: credits.id,
  });
  await user("POST", `/commerce/orders/${order.id}/pay-sandbox`, {});
  const member = await write(formSpec("catalog", "新建"), {
    name: "月卡",
    kind: "membership",
    days: "30",
    price: "1",
    beneficiary: alice.account_id,
    share: "50",
  });
  await write(formSpec("catalog", "编辑", member), {
    name: "新版月卡",
    label: "会员权益",
  });
  const decoration = await write(formSpec("catalog", "新建"), {
    name: "主题",
    kind: "decoration",
    value: "sky",
    slot: "theme",
    price: "0",
  });
  assert.equal(object(decoration.config).value, "sky");
  order = await user(
    "POST",
    "/commerce/orders",
    { product_id: credits.id },
    "bob",
  );
  await user("POST", `/commerce/orders/${order.id}/pay-sandbox`, {}, "bob");
  order = await user(
    "POST",
    "/commerce/orders",
    { product_id: member.id },
    "bob",
  );
  await user("POST", `/commerce/orders/${order.id}/pay-sandbox`, {}, "bob");
  const earning = rows((await read("earnings")).items)[0];
  assert.ok(earning);
  await f.db.query(
    "UPDATE product_earnings SET available_at=now()-interval '1 second' WHERE id=$1",
    [earning.id],
  );
  await write(formSpec("earnings", "确认结算", earning));
  assert.equal((await read("earnings/" + earning.id)).status, "settled");
  const withdrawal = await user("POST", "/commerce/withdrawals", {
    amount: 100000,
  });
  assert.equal(
    (await write(formSpec("withdrawals", "沙箱通过", withdrawal))).status,
    "completed",
  );
  const activity = await write(formSpec("activities", "新建"), {
    title: "推广活动",
    description: "活动条件",
    primary: "1",
    secondary: "2",
  });
  for (const [module, item] of [
    ["catalog", decoration],
    ["activities", activity],
  ] as const) {
    assert.equal((await write(formSpec(module, "下架", item))).enabled, false);
    assert.equal((await write(formSpec(module, "上架", item))).enabled, true);
  }
  const joined = await user("POST", `/growth/activities/${activity.id}/join`, {
    evidence: "参与证明",
  });
  await write(formSpec("participations", "通过审核", joined), {
    reason: "通过",
  });
  await assert.rejects(
    write(formSpec("activities", "编辑", activity), { primary: "3" }),
    (e: unknown) => e instanceof ApiError && e.code === "activity_started",
  );
  await write(formSpec("invite-policy", "编辑", await read("invite-policy")), {
    bind: "1",
    conversation: "2",
    enabled: "true",
  });
  assert.equal(Number((await read("invite-policy")).bind_reward), 1000000);
  // Model prices are managed by the superadmin only.
  const price = await write(formSpec("prices", "新建"), {
      model: "ui-model",
      mode: "per_success",
      unit: "0.000001",
      maximum: "1",
      enabled: "true",
    }, root),
    priceEdit = formSpec("prices", "编辑", price);
  await write(priceEdit, { unit: "0.000002" }, root);
  await assert.rejects(
    write(priceEdit, { unit: "0.000003" }, root),
    (e: unknown) => e instanceof ApiError && e.code === "revision_conflict",
  );
  lose = true;
  const cdkSpec = formSpec("cdk", "生成兑换码");
  await assert.rejects(
    write(cdkSpec),
    (e: unknown) => e instanceof ApiError && e.uncertain,
  );
  const cdk = await write(cdkSpec);
  assert.equal(keys.at(-1), keys.at(-2));
  await user("POST", "/commerce/cdk/redeem", { code: cdk.code });
  const work = await user("POST", "/works", {
      kind: "character",
      name: "待审核角色",
      content: { identity: "身份", opening: "你好", personality: "性格" },
    }),
    submitted = await user("POST", "/creator/reviews", {
      work_id: work.id,
      visibility: "public",
    });
  // Case-backed details of workflow sources are visible to the assigned reviewer only.
  const review = await adminRequest(root, "product/reviews/" + submitted.review_id);
  assert.equal(object(review.snapshot).name, "待审核角色");
  await decide("reviews", formSpec("reviews", "通过审核", review), review,
    { age_rating: "general" }, { conclusion: "approved", age_rating: "general" });
  const publication = await read("publications/" + submitted.id);
  await read("publications/" + submitted.id + "/stats");
  for (const view of [
    "overview",
    "realtime",
    "features",
    "works",
    "users",
    "push",
  ])
    await read("dashboard?view=" + view);
  await write(
    formSpec("dashboard", "加精作品", {}, [str(publication.id)]),
    { reason: "测试加精" },
    root,
  );
  await write(
    formSpec("dashboard", "撤销加精", {}, [str(publication.id)]),
    { reason: "撤销" },
    root,
  );
  await write(formSpec("publications", "下架作品", publication), {
    reason: "运营下架",
  });
  const report = await user("POST", "/reports", {
    target_type: "account",
    target_id: bob.account_id,
    reason: "举报原因",
  });
  await decide("reports", formSpec("reports", "处理举报", report), report,
    { resolution: "核验完成", action: "none" }, { conclusion: "upheld", action: "none", reason: "核验完成" });
  const ticket = await user("POST", "/support/tickets", {
    subject: "工单",
    text: "需要协助",
  });
  await read("tickets/" + ticket.id);
  // The conversation panel replies on the messages route (ticket-conversation-api replyPath).
  await adminRequest(token, `product/tickets/${ticket.id}/messages`, "POST", { text: "已处理" });
  assert.equal((await read("tickets/" + ticket.id)).status, "answered");
  // Business reads accounts from its local copy, which the Client reports asynchronously; wait (bounded) until all three are acknowledged.
  const reported = async () =>
    Number(
      (
        await f.db.query(
          `SELECT count(DISTINCT account_id)::int n FROM client_reporting_outbox
           WHERE stream='account.summary' AND account_id=ANY($1::text[]) AND state='acked'`,
          [[alice.account_id, bob.account_id, carol.account_id]],
        )
      ).rows[0].n,
    );
  for (const deadline = Date.now() + 8000; (await reported()) !== 3 && Date.now() < deadline; )
    await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(await reported(), 3, "Client reports all accounts before the tenant-scoped Business reads");
  await read("billing?account_id=" + alice.account_id);
  await read("accounts?q=" + encodeURIComponent(alice.account_id));
  await read("accounts/" + alice.account_id);
  assert.match(str((await read("accounts/export")).csv), /账号ID/);
  // v1 edits the customer profile (with its revision) instead of the old one-time backfill form.
  await write(formSpec("accounts", "编辑客户账号", await read("accounts/" + bob.account_id)), {
    xiaohongshu: "123456789",
  });
  assert.equal((await read("accounts/" + bob.account_id)).xiaohongshu_id, "123456789");
  assert.equal(
    (
      await write(formSpec("accounts", "批量停用", {}, [bob.account_id]), {
        reason: "测试停用",
      })
    ).succeeded,
    1,
  );
  await write(formSpec("accounts", "启用账号", { id: bob.account_id }));
  await assert.rejects(
    read("accounts/" + carol.account_id),
    (e: unknown) => e instanceof ApiError && e.status === 404,
  );
  const policyTenant = str((await read("invite-policy")).tenant_id);
  const invitePage = await adminRequest(root, "product/registration-invites");
  assert.ok(rows(invitePage.policies).some(row => row.tenant_id === policyTenant));
  const generated = await write(
    formSpec("registration-invites", "批量生成", invitePage),
    { count: "2", policy_tenant_id: policyTenant, share_text: "欢迎内测 🚀" },
    root,
  );
  const codes = rows(generated.items);
  assert.equal(new Set(codes.map(row => row.code)).size, 2);
  assert.ok(codes.every(row => row.policy_tenant_id === policyTenant && /^(?:[A-Z0-9]{4}-){4}[A-Z0-9]{4}$/.test(str(row.code))));
  let invite = await write(formSpec("registration-invites", "编辑内容", codes[0]), { share_text: "你的内测邀请 💌" }, root);
  assert.equal(inviteMessage(invite), "你的内测邀请 💌\n" + codes[0].code);
  assert.equal(rows((await adminRequest(root, "product/registration-invites")).items).find(row => row.id === invite.id)?.share_text, invite.share_text);
  invite = await write(
    formSpec("registration-invites", "暂停邀请码", invite),
    {},
    root,
  );
  assert.equal(invite.state, "paused");
  invite = await write(
    formSpec("registration-invites", "恢复邀请码", invite),
    {},
    root,
  );
  assert.equal(invite.state, "active");
  await write(formSpec("registration-invites", "删除邀请码", invite), {}, root);
  for (const resource of [
    "reviews",
    "publications",
    "creators",
    "reports",
    "tickets",
    "catalog",
    "activities",
    "participations",
    "earnings",
    "withdrawals",
    "accounts",
  ])
    await read(resource);
  await adminRequest(root, "product/prices");
  await adminRequest(root, "product/registration-invites");
  console.log(
    "18 modules accepted against actual split admin HTTP; database disposable, upstream/mail/OSS controlled.",
  );
});
