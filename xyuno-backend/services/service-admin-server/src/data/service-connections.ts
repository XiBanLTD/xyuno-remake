import { ConnectionError } from '../business/connection-profiles.js';
import type { Pool } from 'pg';
import type {
  Connection,
  ConnectionRepository,
  ConnectionTransaction
} from '../ports/service-connections.js';

export class PgConnections implements ConnectionRepository {
  constructor(private readonly pool: Pool) {}
  async list(): Promise<Connection[]> {
    return (
      await this.pool.query('SELECT state FROM platform.service_connections ORDER BY environment,direction')
    ).rows.map((r) => r.state);
  }
  async transaction<T>(fn: (tx: ConnectionTransaction) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      // Serialize short control-plane transitions, including first create and idempotency lookup.
      // No remote work is performed while this lock is held.
      await db.query("SELECT pg_advisory_xact_lock(hashtext('platform.service_connections'))");
      const value = await fn({
        async assets(kind) {
          return (await db.query('SELECT id,kind,environment,node_id,actor,created_at,state FROM platform.service_connection_assets WHERE ($1::text IS NULL OR kind=$1) ORDER BY created_at DESC,id DESC', [kind ?? null])).rows.map((a) => ({ ...a, created_at: a.created_at.toISOString() }));
        },
        async assetPage(kind, cursor, limit) {
          const rows = (await db.query(`SELECT id,kind,environment,node_id,actor,created_at,state FROM platform.service_connection_assets WHERE kind=$1
            AND ($2::text IS NULL OR (created_at,id) < (SELECT b.created_at,b.id FROM platform.service_connection_assets b WHERE b.id::text=$2 AND b.kind=$1))
            ORDER BY created_at DESC,id DESC LIMIT $3`, [kind, cursor, limit])).rows;
          return rows.map((a) => ({ ...a, created_at: a.created_at.toISOString() }));
        },
        async asset(id) {
          const a = (await db.query('SELECT id,kind,environment,node_id,actor,created_at,state FROM platform.service_connection_assets WHERE id::text=$1', [id])).rows[0];
          return a ? { ...a, created_at: a.created_at.toISOString() } : undefined;
        },
        async saveAsset(a) {
          await db.query('INSERT INTO platform.service_connection_assets(id,kind,environment,node_id,actor,created_at,state) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO UPDATE SET state=excluded.state', [a.id,a.kind,a.environment,a.node_id,a.actor,a.created_at,a.state]);
        },
        async authorizations(environment) {
          return (await db.query('SELECT environment,direction,revision,apis,updated_by,updated_at FROM platform.service_connection_authorizations WHERE environment=$1 ORDER BY direction', [environment]))
            .rows.map((r) => ({ ...r, updated_at: r.updated_at.toISOString() }));
        },
        async saveAuthorization(environment, direction, apis, revision, actor) {
          const row = revision === 0
            ? (await db.query('INSERT INTO platform.service_connection_authorizations(environment,direction,revision,apis,updated_by) VALUES($1,$2,1,$3,$4) ON CONFLICT DO NOTHING RETURNING environment,direction,revision,apis,updated_by,updated_at', [environment, direction, JSON.stringify(apis), actor])).rows[0]
            : (await db.query('UPDATE platform.service_connection_authorizations SET apis=$3,revision=revision+1,updated_by=$4,updated_at=now() WHERE environment=$1 AND direction=$2 AND revision=$5 RETURNING environment,direction,revision,apis,updated_by,updated_at', [environment, direction, JSON.stringify(apis), actor, revision])).rows[0];
          return row ? { ...row, updated_at: row.updated_at.toISOString() } : undefined;
        },
        async completeRequest(actor,environment,kind,key,v) {
          await db.query('UPDATE platform.service_connection_requests SET fingerprint=$5,response=$6 WHERE actor=$1 AND environment=$2 AND kind=$3 AND request_key=$4', [actor,environment,kind,key,v.fingerprint,v.response]);
        },
        async online(nodes) {
          return (
            await db.query(
              "SELECT node_id FROM platform.service_connection_agents WHERE node_id=ANY($1::text[]) AND seen_at > now()-interval '30 seconds'",
              [nodes]
            )
          ).rows.map((r) => r.node_id);
        },
        async agent(node) {
          const row=(await db.query('SELECT seen_at,control_fingerprint256 FROM platform.service_connection_agents WHERE node_id=$1',[node])).rows[0];
          return row ? {seen_at:row.seen_at.toISOString(),control_fingerprint256:row.control_fingerprint256} : undefined;
        },
        async heartbeat(node,controlFingerprint) {
          await db.query(
            'INSERT INTO platform.service_connection_agents(node_id,seen_at,control_fingerprint256) VALUES ($1,now(),$2) ON CONFLICT(node_id) DO UPDATE SET seen_at=now(),control_fingerprint256=excluded.control_fingerprint256',
            [node,controlFingerprint ?? null]
          );
        },
        async environment(id) {
          return (
            await db.query('SELECT state FROM platform.service_connections WHERE environment=$1', [id])
          ).rows.map((row) => row.state);
        },
        async denied(actor, method) {
          await db.query('INSERT INTO platform.service_connection_denials(actor,method) VALUES ($1,$2)', [
            actor,
            method
          ]);
        },
        async get(id) {
          return (await db.query('SELECT state FROM platform.service_connections WHERE id::text=$1', [id]))
            .rows[0]?.state;
        },
        async save(c) {
          await db.query(
            'INSERT INTO platform.service_connections(id,environment,direction,state) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO UPDATE SET state=excluded.state',
            [c.id, c.environment, c.direction, c]
          );
        },
        async request(actor, env, kind, key) {
          return (
            await db.query(
              'SELECT fingerprint,response FROM platform.service_connection_requests WHERE actor=$1 AND environment=$2 AND kind=$3 AND request_key=$4',
              [actor, env, kind, key]
            )
          ).rows[0] as { fingerprint: string; response: unknown } | undefined;
        },
        async record(actor, env, kind, key, v) {
          await db.query('INSERT INTO platform.service_connection_requests VALUES ($1,$2,$3,$4,$5,$6)', [
            actor,
            env,
            kind,
            key,
            v.fingerprint,
            v.response
          ]);
        },
        async authorized(actor) {
          return Boolean(
            (
              await db.query(
                "SELECT 1 FROM platform.accounts WHERE id=$1 AND role='superadmin' AND disabled=0",
                [actor]
              )
            ).rowCount
          );
        }
      });
      await db.query('COMMIT');
      return value;
    } catch (e) {
      await db.query('ROLLBACK');
      if (
        e instanceof Error &&
        'code' in e &&
        e.code === '23505' &&
        'constraint' in e &&
        e.constraint === 'service_connections_environment_direction_key'
      )
        throw new ConnectionError(409, 'REVISION_CONFLICT', '此环境和方向已经存在连接。');
      throw e;
    } finally {
      db.release();
    }
  }
}
