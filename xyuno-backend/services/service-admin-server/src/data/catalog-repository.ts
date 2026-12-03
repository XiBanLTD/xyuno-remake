import { parseLegacyJson } from '../infrastructure/legacy-json.js';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import type { CatalogRepository, CatalogOwner, CatalogDraft } from '../ports/catalog.js';
import { ManagementFailure } from '../business/errors.js';
function parsed(value: string): unknown { try {
    return parseLegacyJson(value);
}
catch {
    throw new ManagementFailure('invalid', '请求格式不正确。');
} }
export class PgCatalogRepository implements CatalogRepository {
    private readonly orm;
    constructor(pool: Pool, private readonly namespace: string, private readonly draftsEnabled = true) { this.orm = drizzle({ client: pool }); }
    async owners(creatorId?: string): Promise<CatalogOwner[]> {
        const where = creatorId === undefined ? sql `true` : sql `creator_id=${creatorId}`;
        const result = await this.orm.execute<{
            sn: string;
            code: string;
            config: string;
        } & Record<string, unknown>>(sql `SELECT sn,code,config FROM platform.app_owners WHERE ${where}`);
        return result.rows.map(row => ({ ...row, config: parsed(row.config) }));
    }
    async draft(sn: string, code: string): Promise<CatalogDraft | null> {
        if (!this.draftsEnabled) return null;
        const result = await this.orm.execute<{
            revision: string;
            fields: string;
            state: string;
            message: string;
        } & Record<string, unknown>>(sql `SELECT revision::text,fields,state,message FROM platform.app_drafts WHERE namespace=${this.namespace} AND sn=${sn} AND code=${code}`);
        const row = result.rows[0];
        if (!row)
            return null;
        const number = Number(row.revision);
        const revision = Number.isSafeInteger(number) ? number : BigInt(row.revision);
        const fields = parsed(row.fields);
        if (!fields || typeof fields !== 'object' || Array.isArray(fields))
            throw new ManagementFailure('invalid', '请求格式不正确。');
        return { revision, fields: fields as Record<string, unknown>, state: row.state, message: row.message };
    }
}
