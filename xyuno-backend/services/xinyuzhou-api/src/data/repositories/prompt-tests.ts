import { sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { withOrm } from '../orm.js';
import * as tables from '../schema/tables.js';
import type { PromptTestRepository, PromptTestRow } from '../../business/ports/prompt-tests.js';
import { PgJobsRepository } from './jobs.js';
export class PgPromptTestRepository implements PromptTestRepository {
    private readonly jobs: PgJobsRepository;
    constructor(private readonly client: PoolClient) { this.jobs = new PgJobsRepository(client); }
    async insert(row: Parameters<PromptTestRepository['insert']>[0]) {
        await this.jobs.insertAssistJob([row.id, row.account_id, row.request_id, 'prompt_test', row.fingerprint, JSON.stringify(row.input), row.credential, null]);
    }
    async find(id: string): Promise<PromptTestRow | undefined> {
        const rows = await withOrm(this.client, orm => orm.select({ id: tables.generationJobs.id, status: tables.generationJobs.status, result: tables.generationJobs.result, error: tables.generationJobs.error,
            input: tables.generationJobs.input, created_at: tables.generationJobs.created_at, updated_at: tables.generationJobs.updated_at })
            .from(tables.generationJobs).where(sql`${tables.generationJobs.id}=${id} AND ${tables.generationJobs.kind}='prompt_test'`));
        return rows[0] as unknown as PromptTestRow | undefined;
    }
}
