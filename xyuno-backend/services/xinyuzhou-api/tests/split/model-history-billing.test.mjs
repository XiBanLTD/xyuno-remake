import pg from "pg";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { endpointFixture } from "../helpers/endpoint-fixture.mjs";
// Keep a dedicated database namespace on the local TCP PostgreSQL instance.
// The shared pilot helper requires a Unix socket; this fixture uses loopback TCP.
async function tcpDatabase() {
  const admin = new pg.Client({ host: "127.0.0.1", database: "postgres" });
  await admin.connect();
  const database = "model_history_billing_" + randomUUID().replaceAll("-", "");
  try {
    await admin.query("CREATE DATABASE " + database + " TEMPLATE template0");
  } catch (error) {
    await admin.end();
    throw error;
  }
  return {
    config: { host: "127.0.0.1", database },
    close: async () => {
      try {
        await admin.query("DROP DATABASE " + database);
      } finally {
        await admin.end();
      }
    },
  };
}

test("historical model billing preserves public ID, price snapshot and tenant isolation over Business HTTP", async (t) => {
  const previous = process.env.XYUNO_SPLIT_ENDPOINTS;
  process.env.XYUNO_SPLIT_ENDPOINTS = "1";
  t.after(() => {
    if (previous === undefined) delete process.env.XYUNO_SPLIT_ENDPOINTS;
    else process.env.XYUNO_SPLIT_ENDPOINTS = previous;
  });
  assert.ok(
    !process.env.XYUNO_ENDPOINT_DATA_SEED &&
      !process.env.XYUNO_ENDPOINT_SCHEMA_ARCHIVE,
  );
  const { call, db } = await endpointFixture(t, "model_history", {
    createTestDatabase: tcpDatabase,
  });
  const s = "endpoint_model_history_billing",
    base = "/admin/v1/product/model-usage",
    dealer = { actor: "dealer" },
    root = { actor: "root" };
  const detail = (id, actor = dealer) =>
    call(
      "GET",
      "/admin/v1/product/billing/request?usage_id=" + id,
      undefined,
      actor,
    );
  await db.query(
    `INSERT INTO ${s}.prices(model,mode,input_price,output_price,max_charge) VALUES ('qwen-real','tokens',1000,2000,100),('qwen38-flash','tokens',9,9,100)`,
  );
  const request = randomUUID();
  for (const tenant of ["tenant-a", "tenant-b"]) {
    await db.query(`SELECT ${s}.adjust($1,'alice','credit',1000,'test')`, [
      tenant,
    ]);
    for (const [key, model, status] of [
      [request, "qwen-real", "success"],
      ["released", "qwen-real", "failed"],
      ["current", "qwen38-flash", "success"],
    ]) {
      assert.equal(
        (
          await db.query(
            `SELECT ${s}.reserve($1,'alice',$2,'history',$3,0) result`,
            [tenant, key, model],
          )
        ).rows[0].result.ok,
        true,
      );
      assert.equal(
        (
          await db.query(
            `SELECT ${s}.finish($1,'alice',$2,$3,0,$4,NULL,$5) result`,
            [
              tenant,
              key,
              status,
              JSON.stringify({
                prompt_tokens: 20,
                completion_tokens: 6,
                total_tokens: 26,
              }),
              status === "failed" ? "test_failure" : "",
            ],
          )
        ).rows[0].result.ok,
        true,
      );
    }
  }
  assert.equal(
    (
      await db.query(
        "SELECT count(*)::int n FROM model_routes WHERE id='qwen-real'",
      )
    ).rows[0].n,
    0,
  );
  const rows = (await call("GET", base + "?model=qwen-real", undefined, dealer))
    .items;
  assert.equal(rows.length, 2);
  const settled = rows.find((r) => r.status === "settled"),
    released = rows.find((r) => r.status === "released");
  assert.ok(settled && released);
  const snapshot = await detail(settled.id);
  assert.equal(snapshot.model, "qwen-real");
  assert.equal(Number(snapshot.charged), 32);
  assert.equal(Number(snapshot.price.input_price), 1000);
  assert.deepEqual(
    snapshot.ledger.map((r) => r.kind),
    ["reserve", "settle"],
  );
  const releasedSnapshot = await detail(released.id);
  assert.deepEqual(
    releasedSnapshot.ledger.map((r) => r.kind),
    ["reserve", "release"],
  );
  assert.equal(Number(releasedSnapshot.charged), 0);
  assert.equal(Number(releasedSnapshot.released), 100);
  await db.query(
    `UPDATE ${s}.prices SET input_price=7000000,output_price=8000000 WHERE model='qwen-real'`,
  );
  assert.deepEqual(
    await detail(settled.id),
    snapshot,
    "settled historical fields retain their reservation snapshot",
  );
  assert.deepEqual(
    await detail(released.id),
    releasedSnapshot,
    "released historical fields retain their reservation snapshot",
  );
  await db.query(`DELETE FROM ${s}.prices WHERE model='qwen-real'`);
  assert.deepEqual(
    await detail(settled.id),
    snapshot,
    "settled historical fields retain their reservation snapshot",
  );
  assert.deepEqual(
    await detail(released.id),
    releasedSnapshot,
    "released historical fields retain their reservation snapshot",
  );
  const all = (await call("GET", base, undefined, root)).items;
  assert.equal(
    all.length,
    6,
    "joins do not multiply same-user/request cross-tenant rows",
  );
  const other = all.find(
    (r) => r.tenant_id === "tenant-b" && r.request_id === request,
  );
  assert.ok(other);
  await detail(other.id, { ...dealer, status: 404 });
  await call("GET", base + "?tenant_id=tenant-b", undefined, {
    ...dealer,
    status: 403,
  });
  const summary = await call("GET", base + "/summary", undefined, dealer);
  assert.equal(Number(summary.model.request_count), 3);
  assert.deepEqual(
    summary.by_model.map((r) => [r.key, Number(r.request_count)]).sort(),
    [
      ["qwen-real", 2],
      ["qwen38-flash", 1],
    ],
  );
});
