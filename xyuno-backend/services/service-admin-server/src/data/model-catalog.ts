import type { Pool } from "pg";
import type {
  ModelCatalogStore,
  ModelCatalogItem,
  ModelCatalogVersion,
  ModelProvider,
} from "../ports/model-catalog.js";
import { ManagementFailure } from "../business/errors.js";
export class PgModelCatalogStore implements ModelCatalogStore {
  constructor(private readonly pool: Pool) {}
  async initialize() {
    await this.pool.query(
      `CREATE TABLE IF NOT EXISTS platform_model_catalog(id text PRIMARY KEY, body jsonb NOT NULL); CREATE TABLE IF NOT EXISTS platform_model_versions(id text NOT NULL, version integer NOT NULL, body jsonb NOT NULL, PRIMARY KEY(id,version));
       CREATE TABLE IF NOT EXISTS platform_model_providers(id text PRIMARY KEY, body jsonb NOT NULL);
       CREATE TABLE IF NOT EXISTS platform_model_provider_audit(id text NOT NULL, revision integer NOT NULL, body jsonb NOT NULL, PRIMARY KEY(id,revision));
       CREATE TABLE IF NOT EXISTS platform_model_draft_audit(id text NOT NULL, revision integer NOT NULL, body jsonb NOT NULL, PRIMARY KEY(id,revision));
       CREATE SEQUENCE IF NOT EXISTS platform_model_sequence;
       CREATE TABLE IF NOT EXISTS platform_model_outbox(
         event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         tenant_id text NOT NULL, node_id text NOT NULL, sequence bigint NOT NULL,
         digest text NOT NULL, payload text NOT NULL, emergency boolean NOT NULL,
         created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz,
         UNIQUE(tenant_id,node_id,sequence)
       ); ALTER TABLE platform_model_outbox ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz; ALTER TABLE platform_model_outbox ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz; ALTER TABLE platform_model_outbox ADD COLUMN IF NOT EXISTS failure_code text`,
    );
  }
  async deliveryStatus() {
    return (
      await this.pool
        .query(`SELECT t.tenant_id,t.node_id,t.sequence::text AS target_sequence,
      a.sequence::text AS applied_sequence,a.acknowledged_at,a.lease_expires_at,t.emergency,t.failure_code,
      CASE WHEN t.failure_code IS NOT NULL THEN 'failed'
        WHEN t.acknowledged_at IS NULL THEN 'pending'
        WHEN t.lease_expires_at > now() THEN 'confirmed' ELSE 'expired' END AS state
      FROM (SELECT DISTINCT ON (tenant_id,node_id)
        tenant_id,node_id,sequence,emergency,failure_code,acknowledged_at,lease_expires_at
        FROM platform_model_outbox
        ORDER BY tenant_id,node_id,sequence DESC) t
      LEFT JOIN LATERAL (SELECT sequence,acknowledged_at,lease_expires_at FROM platform_model_outbox
        WHERE tenant_id=t.tenant_id AND node_id=t.node_id AND acknowledged_at IS NOT NULL
        ORDER BY sequence DESC LIMIT 1) a ON true ORDER BY t.tenant_id,t.node_id`)
    ).rows.map((row) => ({
      ...row,
      acknowledged_at: row.acknowledged_at?.toISOString() ?? null,
      lease_expires_at: row.lease_expires_at?.toISOString() ?? null,
    }));
  }
  async list() {
    return (
      await this.pool.query(
        "SELECT body FROM platform_model_catalog ORDER BY id",
      )
    ).rows.map((r) => r.body as ModelCatalogItem);
  }
  async read(id: string) {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const r = await c.query(
        "SELECT body FROM platform_model_catalog WHERE id=$1",
        [id],
      );
      const versions = await c.query(
        "SELECT body FROM platform_model_versions WHERE id=$1 ORDER BY version DESC",
        [id],
      );
      const draftHistory = await c.query<{
        revision: number;
        actor_id: string;
        reason: string;
        created_at: string;
      }>(
        "SELECT revision,body->>'actor_id' AS actor_id,body->>'reason' AS reason,body->>'created_at' AS created_at FROM platform_model_draft_audit WHERE id=$1 ORDER BY revision DESC",
        [id],
      );
      await c.query("COMMIT");
      return r.rows[0]
        ? {
            item: r.rows[0].body as ModelCatalogItem,
            draft_history: draftHistory.rows,
            versions: versions.rows.map((r) => r.body as ModelCatalogVersion),
          }
        : null;
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
  async providerList(): Promise<ModelProvider[]> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const providers = (
        await c.query("SELECT body FROM platform_model_providers ORDER BY id")
      ).rows.map((r) => r.body);
      const active = (
        await c.query(
          `SELECT m.id,v.version,v.body->'model'->>'provider_id' AS provider_id,v.body->'model'->>'display_name' AS display_name FROM platform_model_catalog m JOIN platform_model_versions v ON m.id=v.id AND (m.body->>'published_version')::integer=v.version WHERE m.body->>'status'='published' ORDER BY m.id`,
        )
      ).rows;
      await c.query("COMMIT");
      const known = new Set(providers.map((p) => p.id));
      const affectedByProvider = new Map<
        string,
        ModelProvider["affected_models"]
      >();
      for (const row of active) {
        const id = row.provider_id;
        if (id) {
          const models = affectedByProvider.get(id) ?? [];
          models.push({
            id: row.id,
            version: row.version,
            display_name: row.display_name,
          });
          affectedByProvider.set(id, models);
        }
        if (id && !known.has(id)) {
          providers.push({
            id,
            display_name: id,
            credential_ref: "",
            enabled: false,
            revision: 0,
            actor_id: "",
            reason: "",
            created_at: "",
          });
          known.add(id);
        }
      }
      return providers
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((provider) => ({
          ...provider,
          affected_models: affectedByProvider.get(provider.id) ?? [],
        }));
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
  async changeProvider(
    id: string,
    revision: number,
    change: Parameters<ModelCatalogStore["changeProvider"]>[2],
  ) {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('platform-model-distribution',0))",
      );
      const old =
        (
          await c.query(
            "SELECT body FROM platform_model_providers WHERE id=$1 FOR UPDATE",
            [id],
          )
        ).rows[0]?.body ?? null;
      if ((old?.revision ?? 0) !== revision)
        throw new ManagementFailure(
          "conflict",
          "供应商已被修改，请刷新后重试。",
          "revision_conflict",
        );
      const affected = (
        await c.query(
          `SELECT m.body AS item,v.body AS version FROM platform_model_catalog m JOIN platform_model_versions v ON m.id=v.id AND (m.body->>'published_version')::integer=v.version WHERE m.body->>'status'='published' AND v.body->'model'->>'provider_id'=$1 ORDER BY m.id`,
          [id],
        )
      ).rows;
      const result = await change(old, affected);
      const { affected_models: _affected, ...provider } = result.provider;
      await c.query(
        "INSERT INTO platform_model_providers(id,body) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
        [id, provider],
      );
      await c.query(
        "INSERT INTO platform_model_provider_audit(id,revision,body) VALUES($1,$2,$3)",
        [
          id,
          provider.revision,
          {
            ...provider,
            affected_models: affected.map((row) => ({
              id: row.item.id,
              version: row.version.version,
            })),
          },
        ],
      );
      for (const entry of result.versions) {
        await c.query("UPDATE platform_model_catalog SET body=$2 WHERE id=$1", [
          entry.item.id,
          entry.item,
        ]);
        await c.query(
          "INSERT INTO platform_model_versions(id,version,body) VALUES($1,$2,$3)",
          [entry.item.id, entry.version.version, entry.version],
        );
      }
      if (result.snapshots) {
        const active = (
          await c.query(
            `SELECT v.body FROM platform_model_catalog m JOIN platform_model_versions v ON m.id=v.id AND (m.body->>'published_version')::integer=v.version WHERE m.body->>'status'='published' ORDER BY m.id`,
          )
        ).rows.map((r) => r.body);
        const sequence = (
          await c.query(
            "SELECT nextval('platform_model_sequence')::text AS seq",
          )
        ).rows[0].seq;
        const snapshots = result.snapshots(active, sequence);
        await c.query(
          `INSERT INTO platform_model_outbox(tenant_id,node_id,sequence,digest,payload,emergency) SELECT tenant_id,node_id,$1,digest,payload,$2 FROM jsonb_to_recordset($3::jsonb) AS s(tenant_id text,node_id text,digest text,payload text)`,
          [sequence, !provider.enabled, JSON.stringify(snapshots)],
        );
      }
      await c.query("COMMIT");
      return result.provider;
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
  async change(
    id: string,
    revision: number,
    change: Parameters<ModelCatalogStore["change"]>[2],
  ) {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('platform-model-distribution',0))",
      );
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        "platform-model:" + id,
      ]);
      const r = await c.query(
        "SELECT body FROM platform_model_catalog WHERE id=$1 FOR UPDATE",
        [id],
      );
      const old = r.rows[0]?.body as ModelCatalogItem | undefined;
      if ((old?.revision ?? 0) !== revision)
        throw new ManagementFailure(
          "conflict",
          "模型已被修改，请刷新后重试。",
          "revision_conflict",
        );
      const versions = await c.query(
        "SELECT body FROM platform_model_versions WHERE id=$1 ORDER BY version DESC",
        [id],
      );
      const result = await change(
        old ?? null,
        versions.rows.map((r) => r.body),
        {
          providers: (
            await c.query(
              "SELECT body FROM platform_model_providers ORDER BY id",
            )
          ).rows.map((r) => ({ ...r.body, affected_models: [] })),
        },
      );
      await c.query(
        "INSERT INTO platform_model_catalog(id,body) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
        [id, result.item],
      );
      if (result.draftAudit) {
        await c.query(
          "INSERT INTO platform_model_draft_audit(id,revision,body) VALUES($1,$2,$3)",
          [
            id,
            result.item.revision,
            { ...result.draftAudit, model: result.item.draft },
          ],
        );
      }
      if (result.version) {
        if (!result.snapshots)
          throw new Error("Missing model distribution projection");
        // Distribution lock is acquired before the model lock so provider changes
        // and releases share one lock order and one authoritative provider snapshot.
        await c.query(
          "INSERT INTO platform_model_versions(id,version,body) VALUES($1,$2,$3)",
          [id, result.version.version, result.version],
        );
        const { rows } = await c.query(`
          SELECT v.body FROM platform_model_catalog m JOIN platform_model_versions v
            ON m.id=v.id AND (m.body->>'published_version')::integer=v.version
          WHERE m.body->>'status'='published' ORDER BY m.id`);
        const sequence = (
          await c.query(
            "SELECT nextval('platform_model_sequence')::text AS seq",
          )
        ).rows[0].seq;
        const snapshots = result.snapshots(
          rows.map((r) => r.body),
          sequence,
        );
        await c.query(
          `INSERT INTO platform_model_outbox
          (tenant_id,node_id,sequence,digest,payload,emergency)
          SELECT tenant_id,node_id,$1,digest,payload,$2 FROM jsonb_to_recordset($3::jsonb)
            AS s(tenant_id text,node_id text,digest text,payload text)`,
          [
            sequence,
            result.version.action === "emergency_disable",
            JSON.stringify(snapshots),
          ],
        );
      }
      await c.query("COMMIT");
      return result.item;
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
}
