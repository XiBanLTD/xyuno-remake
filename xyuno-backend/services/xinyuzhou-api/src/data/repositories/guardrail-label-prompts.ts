import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import { emptyLabelPrompts } from '@xinyuzhou/contracts/guardrail-prompts';
import type { LabelPromptRepository, LabelPrompts } from '../../business/ports/guardrail-label-prompts.js';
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
export class PgLabelPromptRepository implements LabelPromptRepository {
    constructor(private readonly connection: Connection) { }
    private async rows<T extends Record<string, unknown>>(source: string, values: readonly unknown[] = []) { return (await run<T>(this.connection, statement(source, values))).rows as unknown as T[]; }
    async current(): Promise<LabelPrompts> {
        return (await this.rows<LabelPrompts & Record<string, unknown>>('SELECT revision,general_prompt,prompts,intercept FROM guardrail_label_prompts ORDER BY revision DESC LIMIT 1'))[0] ?? emptyLabelPrompts();
    }
    async lock(): Promise<LabelPrompts> {
        await this.rows("SELECT pg_advisory_xact_lock(hashtextextended('guardrail-label-prompts',0))");
        return this.current();
    }
    async save(row: LabelPrompts & { actor: string }) {
        await this.rows('INSERT INTO guardrail_label_prompts(revision,general_prompt,prompts,intercept,updated_by) VALUES($1,$2,$3::jsonb,$4::jsonb,$5)',
            [row.revision, row.general_prompt, JSON.stringify(row.prompts), JSON.stringify(row.intercept), row.actor]);
    }
}
