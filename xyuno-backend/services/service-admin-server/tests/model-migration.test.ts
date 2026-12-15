import test from "node:test";
import assert from "node:assert/strict";
import {
  migrateDrafts,
  withMigrationDatabase,
  migrationActor,
  migrationDraft,
  builtinRehearsalRoute,
} from "./helpers/model-migration.js";
import type { MigrationRoute } from "./helpers/model-migration.js";
const routes: MigrationRoute[] = [
  {
    id: "synthetic",
    display_name: "Synthetic",
    provider_id: "synthetic-provider",
    upstream_model: "upstream",
    context_tokens: 12000,
    output_tokens: 4000,
    enabled: true,
  },
];
async function verify(pool: import("pg").Pool, source: MigrationRoute[]) {
  const { store, service } = await migrateDrafts(pool, source);
  const providers = await store.providerList();
  assert.equal(
    providers.length,
    new Set([...source, builtinRehearsalRoute].map((r) => r.provider_id)).size,
  );
  for (const provider of providers) {
    assert.equal(provider.enabled, false);
    assert.equal(provider.credential_ref, `synthetic/m03/${provider.id}`);
    assert.equal(provider.revision, 1);
    assert.deepEqual(provider.affected_models, []);
  }
  assert.equal((await store.list()).length, source.length + 1);
  const readback: MigrationRoute[] = [];
  for (const route of [...source, builtinRehearsalRoute]) {
    const result = await store.read(route.id);
    assert.ok(result);
    assert.deepEqual(
      await service.handle(migrationActor, "GET", [route.id], undefined),
      result,
    );
    assert.deepEqual(result.item.draft, migrationDraft(route));
    assert.equal(result.item.status, "draft");
    assert.equal(result.item.published_version, 0);
    assert.equal(result.versions.length, 0);
    assert.equal(result.draft_history.length, 1);
    assert.equal(result.draft_history[0]?.actor_id, migrationActor.id);
    const draft = result.item.draft;
    for (const key of [
      "id",
      "display_name",
      "provider_id",
      "upstream_model",
    ] as const)
      assert.equal(typeof draft[key], "string");
    if (route.id !== builtinRehearsalRoute.id)
      readback.push({
        id: String(draft.id),
        display_name: String(draft.display_name),
        provider_id: String(draft.provider_id),
        upstream_model: String(draft.upstream_model),
        context_tokens: Number(draft.context_tokens),
        output_tokens: Number(draft.output_tokens),
        enabled: route.enabled,
      });
  }
  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM platform_model_outbox"))
      .rows[0].n,
    0,
  );
  await migrateDrafts(pool, source);
  for (const route of [...source, { id: "qwen3.7-plus" }]) {
    const result = await store.read(route.id);
    assert.equal(result?.item.revision, 1);
    assert.equal(result?.draft_history.length, 1);
  }
  return readback;
}
test("M03 synthetic isolated migration is repeatable and preserves conflicts", async () =>
  withMigrationDatabase(async (pool) => {
    await verify(pool, routes);
    const { store } = await migrateDrafts(pool, routes);
    await assert.rejects(
      migrateDrafts(pool, [{ ...routes[0]!, upstream_model: "changed" }]),
      /conflict/,
    );
    assert.equal(
      (await store.read("synthetic"))?.item.draft.upstream_model,
      "upstream",
    );
  }));
test("M03 failed isolated rehearsal removes only its created database", async () => {
  let name = "";
  await assert.rejects(
    withMigrationDatabase(async (pool) => {
      name = (await pool.query("SELECT current_database() AS name")).rows[0]
        .name;
      throw new Error("injected failure");
    }),
    /injected failure/,
  );
  const pg = await import("pg");
  const admin = new pg.default.Pool({
    host: "127.0.0.1",
    database: "postgres",
  });
  try {
    assert.equal(
      (await admin.query("SELECT 1 FROM pg_database WHERE datname=$1", [name]))
        .rowCount,
      0,
    );
  } finally {
    await admin.end();
  }
});
if (process.env.XYUNO_MODEL_HISTORY_REHEARSAL === "1")
  test("M03 read-only historical local rehearsal", async () => {
    const { verifyModelHistory } = await import("./helpers/model-history.js");
    const report = await verifyModelHistory((source) =>
      withMigrationDatabase((pool) => verify(pool, source)),
    );
    console.log(JSON.stringify(report));
  });
