import { test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  installModelPriceBindings,
  snapshotStore,
} from "../../src/data/model-sync.js";

test("managed ledger fences missing, disabled and changed prices and preserves replay", async () => {
  const admin = new pg.Client({ host: "127.0.0.1", database: "postgres" });
  await admin.connect();
  const database = "price_link_" + randomUUID().replaceAll("-", "");
  await admin.query(`CREATE DATABASE ${database} TEMPLATE template0`);
  const pool = new pg.Pool({ host: "127.0.0.1", database });
  try {
    await pool.query(
      readFileSync(
        new URL("../../backend/billing/002_billing.sql", import.meta.url),
        "utf8",
      ).replace(/\bbilling(?=\.|;)/g, "public_billing"),
    );
    await pool.query(
      readFileSync(
        new URL(
          "../../backend/migrations/0002-managed-model-prices.sql",
          import.meta.url,
        ),
        "utf8",
      ).replace(/\bbilling(?=\.|;)/g, "public_billing"),
    );
    await pool.query(readFileSync(new URL('../../backend/migrations/0003-managed-price-snapshot-reference.sql', import.meta.url), 'utf8').replace(/\bbilling(?=\.|;)/g, 'public_billing'));
    const store = await snapshotStore(pool, "public", {
      tenant_id: "t",
      node_id: "n",
    });
    const payload = JSON.stringify({
      models: [{ id: "m", pricing_ref: "price:m:1" }],
    });
    await pool.query(
      `INSERT INTO client_model_snapshots(tenant_id,node_id,sequence,digest,payload,acked,target_sequence,target_digest,lease_expires_at) VALUES('t','n',1,'d',$1,true,1,'d',now()+interval '20 seconds')`,
      [payload],
    );
    const reserve = async (
      id: string,
      model = "m",
      node = "n",
      reference = "price:m:1",
    ) => {
      if (node)
        await pool.query(
          `INSERT INTO public_billing.model_request_price_bindings(tenant_id,user_id,request_id,node_id,model,pricing_ref) VALUES('t','u',$1,$2,$3,$4) ON CONFLICT DO NOTHING`,
          [id, node, model, reference],
        );
      return (
        await pool.query(
          "SELECT public_billing.reserve($1,$2,$3,$4,$5,1) AS v",
          ["t", "u", id, id, model],
        )
      ).rows[0].v;
    };
    assert.equal(
      (await reserve("missing")).code,
      "managed_model_price_unavailable",
    );
    await pool.query(
      `INSERT INTO public_billing.prices(model,mode,revision) VALUES('m','free',1)`,
    );
    assert.equal((await reserve("ok")).ok, true);
    await pool.query(
      `INSERT INTO client_model_snapshots(tenant_id,node_id,sequence,digest,payload,acked,target_sequence,target_digest,lease_expires_at) VALUES('t','second',1,'d',$1,true,1,'d',now()+interval '20 seconds')`,
      [JSON.stringify({ models: [{ id: "m", pricing_ref: "price:m:999" }] })],
    );
    assert.equal((await reserve("other-node-stale")).ok, true);
    await pool.query(
      "DROP TRIGGER sync_model_prices ON client_model_snapshots; TRUNCATE public_billing.model_price_bindings",
    );
    await installModelPriceBindings(pool, "public");
    assert.equal((await reserve("migration-backfill")).ok, true);
    assert.equal(
      (
        await pool.query(
          `SELECT count(*)::int n FROM public_billing.model_price_bindings WHERE tenant_id='t' AND model='m'`,
        )
      ).rows[0].n,
      2,
    );
    await pool.query(
      `UPDATE public_billing.prices SET enabled=false WHERE model='m'`,
    );
    assert.equal(
      (await reserve("disabled")).code,
      "managed_model_price_unavailable",
    );
    assert.equal((await reserve("ok")).replay, true);
    await pool.query(
      `UPDATE public_billing.prices SET enabled=true,revision=2 WHERE model='m'`,
    );
    assert.equal(
      (await reserve("changed")).code,
      "managed_model_price_unavailable",
    );
    await pool.query(
      `UPDATE client_model_snapshots SET payload=$1 WHERE tenant_id='t' AND node_id='second'`,
      [JSON.stringify({ models: [{ id: "m", pricing_ref: "price:m:2" }] })],
    );
    assert.equal(
      (await reserve("old-node-with-new-node-valid")).code,
      "managed_model_price_unavailable",
    );
    assert.equal(
      (await reserve("new-node-valid", "m", "second", "price:m:2")).ok,
      true,
    );
    assert.equal(
      (await reserve("new-node-valid", "other")).code,
      "idempotency_conflict",
    );
    assert.equal(
      (
        await pool.query(
          "SELECT public_billing.reserve('t','other-user','new-node-valid','new-node-valid','m',1) v",
        )
      ).rows[0].v.code,
      "managed_model_price_unavailable",
    );
    assert.equal(
      (await reserve("no-ticket", "m", "")).code,
      "managed_model_price_unavailable",
    );
    assert.equal(
      (await reserve("wrong-model", "other", "n", "price:m:2")).ok,
      true,
    ); // legacy models retain default behavior

    const editor = await pool.connect();
    try {
      await editor.query("BEGIN");
      await editor.query(
        `UPDATE public_billing.prices SET revision=3 WHERE model='m'`,
      );
      const inFlight = reserve("price-update-race");
      await editor.query("COMMIT");
      assert.equal((await inFlight).code, "managed_model_price_unavailable");
    } finally {
      editor.release();
    }
    assert.equal(
      (await reserve("legacy", "unmanaged")).execution.price.mode,
      "free",
    );
    await pool.query(
      `UPDATE client_model_snapshots SET payload=$1 WHERE tenant_id='t' AND node_id='second'`,
      [JSON.stringify({ models: [{ id: "m", pricing_ref: "price:m:3" }] })],
    );
    assert.equal(
      (await reserve("ticket-before-expiry", "m", "second", "price:m:3")).ok,
      true,
    );
    const countBefore = (
      await pool.query("SELECT count(*)::int n FROM public_billing.executions")
    ).rows[0].n;
    await pool.query(
      `INSERT INTO public_billing.model_request_price_bindings(tenant_id,user_id,request_id,node_id,model,pricing_ref,expires_at) VALUES('t','u','expired','second','m','price:m:3',now()-interval '1 second')`,
    );
    assert.equal(
      (await reserve("expired")).code,
      "managed_model_price_unavailable",
    );
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int n FROM public_billing.executions",
        )
      ).rows[0].n,
      countBefore,
    );
    // Exact node adoption selects the charged price, including paid strategies.
    await pool.query("SELECT public_billing.adjust('t','u','paid-funding',1000,'fixture')");
    await pool.query("UPDATE public_billing.prices SET mode='per_success',unit_price=37,max_charge=50,revision=4 WHERE model='m'");
    assert.equal((await reserve('paid-stale', 'm', 'second', 'price:m:3')).code, 'managed_model_price_unavailable');
    await pool.query("UPDATE client_model_snapshots SET payload=$1 WHERE tenant_id='t' AND node_id='second'",
      [JSON.stringify({models: [{id: 'm', pricing_ref: 'price:m:4'}]})]);
    const paid = await reserve('paid-current', 'm', 'second', 'price:m:4');
    assert.equal(paid.ok, true);
    assert.equal(paid.execution.price.pricing_ref, 'price:m:4');
    assert.equal(paid.execution.price.revision, 4);
    assert.equal(paid.execution.price.unit_price, 37);
    assert.equal(Number(paid.execution.reserved), 37);
    await pool.query("DELETE FROM public_billing.model_request_price_bindings WHERE request_id='paid-current'");
    await pool.query("UPDATE public_billing.prices SET revision=5 WHERE model='m'");
    assert.equal((await reserve('paid-current', 'm', 'second', 'price:m:4')).execution.price.pricing_ref, 'price:m:4');
    await pool.query("DELETE FROM public_billing.prices WHERE model='m'");
    const replay = await reserve('paid-current', 'm', 'second', 'price:m:4');
    assert.equal(replay.replay, true);
    assert.equal(replay.execution.price.pricing_ref, 'price:m:4');
    assert.equal((await reserve('unmanaged-reference', 'unmanaged')).execution.price.pricing_ref, undefined);
    await store.invalidate();
    assert.equal(
      (await reserve("revoked")).code,
      "managed_model_price_unavailable",
    );
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE ${database}`);
    await admin.end();
  }
});
