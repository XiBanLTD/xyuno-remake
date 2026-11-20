import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import type { IdempotencyRepository, StoredMutation } from '../../business/ports/idempotency.js';
import { idempotency } from '../schema/idempotency.js';

export class PgIdempotencyRepository implements IdempotencyRepository {
  private readonly orm;
  constructor(client: PoolClient) { this.orm = drizzle({ client }); }
  async lockAccount(accountId: string): Promise<void> {
    await this.orm.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`account:${accountId}`},0))`);
  }
  async find(accountId: string, key: string): Promise<StoredMutation | undefined> {
    const rows = await this.orm.select().from(idempotency)
      .where(and(eq(idempotency.account_id, accountId), eq(idempotency.key, key)));
    return rows[0];
  }
  async save(accountId: string, key: string, fingerprint: string, result: unknown): Promise<void> {
    await this.orm.insert(idempotency).values({ account_id: accountId, key, fingerprint,
      result: sql`${JSON.stringify(result)}::jsonb` });
  }
}
