import { sql } from 'drizzle-orm';
import { withOrm } from '../orm.js';
import type { Database } from '../database.js';
export class PgLegacyModerationTemplates {
    constructor(private readonly db: Database) {}
    async read(key: string): Promise<{ revision: number; template: unknown } | undefined> {
        return withOrm(this.db, async orm => {
            const exists = (await orm.execute(sql`SELECT to_regclass('role_prompt_templates') AS name`)).rows[0]?.name;
            if (!exists) return undefined;
            const row = (await orm.execute(sql`SELECT revision,template FROM role_prompt_templates WHERE model_id=${key}`)).rows[0];
            return row ? { revision: Number(row.revision), template: row.template } : undefined;
        });
    }
}
