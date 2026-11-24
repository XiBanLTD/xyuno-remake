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
        async online(nodes) {
          return (
            await db.query(
              "SELECT node_id FROM platform.service_connection_agents WHERE node_id=ANY($1::text[]) AND seen_at > now()-interval '30 seconds'",
              [nodes]
            )
          ).rows.map((r) => r.node_id);
        },
        async heartbeat(node) {
          await db.query(
            'INSERT INTO platform.service_connection_agents VALUES ($1,now()) ON CONFLICT(node_id) DO UPDATE SET seen_at=now()',
            [node]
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
