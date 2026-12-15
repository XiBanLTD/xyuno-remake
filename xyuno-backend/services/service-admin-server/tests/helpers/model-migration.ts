import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import pg from "pg";
import { PgModelCatalogStore } from "../../src/data/model-catalog.js";
import { ModelCatalogService } from "../../src/business/model-catalog.js";
import type { HistoryRoute } from "./model-history.js";
export type MigrationRoute = HistoryRoute;
export const migrationActor = {
  id: "migration-rehearsal",
  name: "migration-rehearsal",
  role: "superadmin" as const,
};
export async function withMigrationDatabase<T>(
  run: (pool: pg.Pool) => Promise<T>,
): Promise<T> {
  const admin = new pg.Pool({ host: "127.0.0.1", database: "postgres" });
  const database = `model_migration_${randomUUID().replaceAll("-", "")}`;
  let pool: pg.Pool | undefined;
  let created = false;
  try {
    await admin.query(`CREATE DATABASE ${database}`);
    created = true;
    pool = new pg.Pool({ host: "127.0.0.1", database });
    return await run(pool);
  } finally {
    try {
      await pool?.end();
    } finally {
      try {
        if (created) await admin.query(`DROP DATABASE ${database}`);
      } finally {
        await admin.end();
      }
    }
  }
}
// Context follows the built-in API contract; output budget is synthetic rehearsal metadata.
export const builtinRehearsalRoute: HistoryRoute = {
  id: "qwen3.7-plus",
  display_name: "qwen3.7-plus",
  provider_id: "lingxin",
  upstream_model: "qwen3.7-plus",
  context_tokens: 12000,
  output_tokens: 4000,
  enabled: false,
};
export function migrationDraft(route: HistoryRoute) {
  return {
    id: route.id,
    display_name: route.display_name,
    provider_id: route.provider_id,
    upstream_model: route.upstream_model,
    context_tokens: route.context_tokens,
    output_tokens: route.output_tokens,
    credential_ref: `synthetic/m03/${route.provider_id}`,
    capabilities: ["text"],
    thinking_levels: [],
    scopes: [],
  };
}
export async function migrateDrafts(pool: pg.Pool, routes: MigrationRoute[]) {
  const store = new PgModelCatalogStore(pool);
  await store.initialize();
  const service = new ModelCatalogService(store);
  const all = [...routes, builtinRehearsalRoute];
  if (new Set(all.map((r) => r.id)).size !== all.length)
    throw new Error("Duplicate migration model ID");
  for (const provider_id of new Set(all.map((r) => r.provider_id))) {
    const expected = {
      display_name: provider_id,
      credential_ref: `synthetic/m03/${provider_id}`,
      enabled: false,
    };
    const old = (await store.providerList()).find((p) => p.id === provider_id);
    if (old) {
      if (
        !isDeepStrictEqual(
          {
            display_name: old.display_name,
            credential_ref: old.credential_ref,
            enabled: old.enabled,
          },
          expected,
        )
      )
        throw new Error(`Migration provider conflict: ${provider_id}`);
    } else
      await service.handle(
        migrationActor,
        "POST",
        ["providers", provider_id, "changes"],
        {
          ...expected,
          revision: 0,
          reason: "M03 isolated rehearsal",
          affected_models: [],
        },
      );
  }
  for (const route of all) {
    const draft = migrationDraft(route);
    const old = await store.read(route.id);
    if (old) {
      if (
        !isDeepStrictEqual(old.item.draft, draft) ||
        old.item.published_version !== 0 ||
        old.versions.length
      )
        throw new Error(`Migration draft conflict: ${route.id}`);
    } else
      await service.handle(migrationActor, "POST", [route.id, "draft"], {
        revision: 0,
        reason: "M03 isolated rehearsal",
        model: draft,
      });
  }
  return { store, service };
}
