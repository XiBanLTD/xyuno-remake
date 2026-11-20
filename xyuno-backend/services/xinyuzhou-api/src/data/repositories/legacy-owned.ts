import { and, eq, sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import type { Database } from '../database.js';
import { withOrm } from '../orm.js';
import { personalWorks, sharedWorks, personas, conversations, accountProfiles, generationJobs } from '../schema/tables.js';
const tables = { personal_works: personalWorks, shared_works: sharedWorks, personas, conversations, account_profiles: accountProfiles, generation_jobs: generationJobs };
/** Retains the old exported lookup contract and exact allowlist. */
export async function legacyOwned(connection: Database | PoolClient, accountId: string, table: string, resource: unknown, lock: boolean) {
    const selected = Object.entries(tables).find(([name]) => name === table)?.[1];
    if (!selected) throw new Error('Unknown resource table');
    return withOrm(connection, async orm => {
        const query = orm.select().from(selected).where(and(eq(selected.id, sql`${sql.param(resource)}`), eq(selected.account_id, accountId)));
        return (await (lock ? query.for('update') : query))[0];
    });
}
