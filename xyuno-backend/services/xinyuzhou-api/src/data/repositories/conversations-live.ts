import { and, asc, eq, gt, sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { Database } from '../database.js';
import { withOrm } from '../orm.js';
import { conversations, generationJobs, generationEvents } from '../schema/tables.js';
import type { LiveRepository } from '../../business/ports/conversations-live.js';
export class PgConversationLiveRepository implements LiveRepository {
    constructor(private readonly connection: Database | PoolClient) { }
    conversationWork(id: unknown, accountId: string) { return withOrm(this.connection,async orm=>(await orm.select({kind:conversations.kind,work_snapshot:conversations.work_snapshot}).from(conversations).where(and(eq(conversations.id,sql`${sql.param(id)}`),eq(conversations.account_id,accountId))))[0]); }
    conversationExists(id: unknown, accountId: string) { return withOrm(this.connection,async orm=>(await orm.select({id:conversations.id}).from(conversations).where(and(eq(conversations.id,sql`${sql.param(id)}`),eq(conversations.account_id,accountId)))).length>0); }
    requestTask(accountId: string, requestId: unknown) { return withOrm(this.connection,async orm=>(await orm.select({id:generationJobs.id}).from(generationJobs).where(and(eq(generationJobs.account_id,accountId),eq(generationJobs.request_id,sql`${sql.param(requestId)}`))))[0]); }
    subscribedTask(accountId: string, requestId: string) { return withOrm(this.connection,async orm=>(await orm.select({id:generationJobs.id,status:generationJobs.status,result:generationJobs.result,error:generationJobs.error}).from(generationJobs).where(and(eq(generationJobs.account_id,accountId),eq(generationJobs.request_id,requestId))))[0]); }
    events(jobId: string, after: number) { return withOrm(this.connection,orm=>orm.select({seq:generationEvents.seq,payload:generationEvents.payload}).from(generationEvents).where(and(eq(generationEvents.job_id,jobId),gt(generationEvents.seq,sql`${after}`))).orderBy(asc(generationEvents.seq)).limit(128)); }
}
