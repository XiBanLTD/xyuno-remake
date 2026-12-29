import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { pgResult } from '../pg-results.js';
/** Facts the registration's own transaction needs about someone else's account. */
export class PgRegistrationFacts {
    constructor(private readonly client: PoolClient) { }
    /** The tenant of the active account owning this friend code, if any. A code names its owner by the same digest the invitation page shows. */
    async inviterTenant(code: string): Promise<string | undefined> {
        const rows = pgResult(await drizzle({ client: this.client }).execute<{ tenant_id: string }>(
            sql`SELECT tenant_id FROM accounts WHERE substr(md5(id),1,12)=${code} AND product_status='active'`)).rows;
        return rows.length === 1 ? rows[0].tenant_id : undefined;
    }
}
