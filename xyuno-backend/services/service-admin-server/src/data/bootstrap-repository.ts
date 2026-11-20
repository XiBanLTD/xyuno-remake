import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import type { BootstrapRepository, OwnedApplication, Principal } from '../ports/bootstrap.js';
export class PgBootstrapRepository implements BootstrapRepository {
    private readonly orm;
    constructor(pool: Pool) { this.orm = drizzle({ client: pool }); }
    async findActiveManagementPrincipal(digest: string, nowSeconds: number): Promise<Principal | undefined> {
        const result = await this.orm.execute<Principal & Record<string, unknown>>(sql `SELECT a.id,a.name,a.role FROM platform.accounts a
      JOIN platform.access_keys k ON k.account_id=a.id
      WHERE k.digest=${digest} AND k.revoked=0 AND k.expires_at>${nowSeconds}
      AND a.disabled=0 AND a.role IN ('dealer','superadmin')`);
        return result.rows[0];
    }
    async listDealerApplications(dealerId: string): Promise<OwnedApplication[]> {
        const result = await this.orm.execute<OwnedApplication & Record<string, unknown>>(sql `SELECT sn,config FROM platform.app_owners WHERE creator_id=${dealerId}`);
        return result.rows;
    }
}
