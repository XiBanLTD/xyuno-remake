import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import type { SyncJob, SyncRepository } from '../ports/inspection.js';
export class PgSyncRepository implements SyncRepository {
    private readonly orm;
    constructor(pool: Pool) { this.orm = drizzle({ client: pool }); }
    async latest(jobId: string | undefined, actorId: string | undefined): Promise<SyncJob | undefined> {
        const clauses = [jobId ? sql `id=${jobId}` : sql `1=1`];
        if (actorId !== undefined)
            clauses.push(sql `actor_id=${actorId}`);
        // The old PG adapter translates SQLite rowid to id. Preserve that ordering.
        const result = await this.orm.execute<SyncJob>(sql `SELECT * FROM platform.sync_jobs
      WHERE ${sql.join(clauses, sql ` AND `)} ORDER BY id DESC LIMIT 1`);
        return result.rows[0];
    }
}
