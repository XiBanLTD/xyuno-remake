import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import type { BindingHistoryRow, BindingPurpose, BindingRow, BindingText, PromptBindingRepository } from '../../business/ports/prompt-bindings.js';
const statement = (source: string, values: readonly unknown[] = []) => sql.join(source.split(/(\$\d+)/g).map(part => /^\$\d+$/.test(part) ? sql`${sql.param(values[Number(part.slice(1)) - 1])}` : sql.raw(part)), sql``);
type Connection = Database | PoolClient;
async function run<T extends Record<string, unknown>>(connection: Connection, query: SQL) {
    if (connection instanceof Database) {
        const client = await connection.connect();
        try { return pgResult(await drizzle({ client }).execute<T>(query)); }
        catch (error) { throw databaseError(error, 'query'); }
        finally { client.release(); }
    }
    return pgResult(await drizzle({ client: connection }).execute<T>(query));
}
const columns = "purpose,tenant_id,prompt_id,version,checksum,revision,updated_by,updated_at::text AS updated_at,length(content) AS length";
export class PgPromptBindingRepository implements PromptBindingRepository {
    constructor(private readonly connection: Connection) { }
    private async rows<T extends Record<string, unknown>>(source: string, values: readonly unknown[] = []) { return (await run<T>(this.connection, statement(source, values))).rows as unknown as T[]; }
    list(tenant: string | null) {
        return this.rows<BindingRow>(`SELECT ${columns} FROM prompt_bindings WHERE $1::text IS NULL OR tenant_id IN ('',$1) ORDER BY purpose,tenant_id`, [tenant]);
    }
    history(tenant: string | null, limit: number) {
        return this.rows<BindingHistoryRow>(`SELECT id::text,purpose,tenant_id,action,prompt_id,version,revision,actor_id,created_at::text AS created_at FROM prompt_binding_history
      WHERE $1::text IS NULL OR tenant_id IN ('',$1) ORDER BY id DESC LIMIT $2`, [tenant, limit]);
    }
    async lock(purpose: BindingPurpose, tenant: string) {
        // The scope has no row to lock while it is unbound; the advisory lock serialises writers of the scope either way.
        await this.rows('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`prompt-binding:${purpose}:${tenant}`]);
        return (await this.rows<BindingRow>(`SELECT ${columns} FROM prompt_bindings WHERE purpose=$1 AND tenant_id=$2 FOR UPDATE`, [purpose, tenant]))[0];
    }
    async resolve(purpose: BindingPurpose, tenant: string) {
        return (await this.rows<BindingText>(`SELECT ${columns},content FROM prompt_bindings WHERE purpose=$1 AND tenant_id IN ('',$2) ORDER BY tenant_id DESC LIMIT 1`, [purpose, tenant]))[0];
    }
    async save(row: { purpose: BindingPurpose; tenant: string; prompt_id: string; version: number; checksum: string; content: string; revision: number; actor: string }) {
        await this.rows(`INSERT INTO prompt_bindings(purpose,tenant_id,prompt_id,version,checksum,content,revision,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT(purpose,tenant_id) DO UPDATE SET prompt_id=$3,version=$4,checksum=$5,content=$6,revision=$7,updated_by=$8,updated_at=now()`,
            [row.purpose, row.tenant, row.prompt_id, row.version, row.checksum, row.content, row.revision, row.actor]);
    }
    async remove(purpose: BindingPurpose, tenant: string) { await this.rows('DELETE FROM prompt_bindings WHERE purpose=$1 AND tenant_id=$2', [purpose, tenant]); }
    async append(entry: { purpose: BindingPurpose; tenant: string; action: 'bind' | 'unbind'; prompt_id: string; version: number; checksum: string; revision: number; actor: string }) {
        await this.rows('INSERT INTO prompt_binding_history(purpose,tenant_id,action,prompt_id,version,checksum,revision,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
            [entry.purpose, entry.tenant, entry.action, entry.prompt_id, entry.version, entry.checksum, entry.revision, entry.actor]);
    }
}
