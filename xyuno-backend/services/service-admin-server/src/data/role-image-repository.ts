import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import type { RoleImageRepository, RoleImageRow } from '../ports/role-images.js';
import { numericRows } from './pg-values.js';
export class PgRoleImageRepository implements RoleImageRepository {
    constructor(private readonly pool: Pool) {}
    async ready(owner: string) { return numericRows(await drizzle({ client: this.pool }).execute(sql`SELECT * FROM platform.role_images WHERE device_id=${owner} AND status='ready'`)) as unknown as RoleImageRow[]; }
    async transaction<T>(run: Parameters<RoleImageRepository['transaction']>[0]): Promise<T> {
        const client = await this.pool.connect(), db = drizzle({ client });
        try {
            await client.query('BEGIN'); await db.execute(sql`SELECT pg_advisory_xact_lock(761489302)`);
            const result = await run({
                existing: async (owner, id) => numericRows(await db.execute(sql`SELECT * FROM platform.role_images WHERE id=${id} AND device_id=${owner}`))[0] as unknown as RoleImageRow | undefined,
                count: async owner => Number((await db.execute(sql`SELECT count(*) AS n FROM platform.role_images WHERE device_id=${owner}`)).rows[0]!.n),
                insert: async row => { await db.execute(sql`INSERT INTO platform.role_images(id,device_id,object_key,status,size,width,height,created_at) VALUES(${row.id},${row.device_id},${row.object_key},'pending',${row.size},${row.width},${row.height},${row.created_at})`); },
            });
            await client.query('COMMIT'); return result as T;
        } catch (error) { await client.query('ROLLBACK'); throw error; }
        finally { client.release(); }
    }
    async finish(owner: string, id: string) { await drizzle({ client: this.pool }).execute(sql`UPDATE platform.role_images SET status='ready' WHERE id=${id} AND device_id=${owner}`); }
}
