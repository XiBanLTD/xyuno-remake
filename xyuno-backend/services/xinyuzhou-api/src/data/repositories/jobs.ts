import * as tables from '../schema/tables.js';
import { withOrm, rowsResult } from '../orm.js';
import { asc, desc, getTableColumns } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import type { JobsRepository, Job, Message, State, Summary, Step, ModelResult, ModelRequest, JobResult, JobProblem, Empty, JobConversation, MemoryBlockRow, MemoryMessageRow } from '../../business/ports/jobs.js';
const statement = (source: string, values: readonly unknown[]): SQL => sql.join(source.split(/(\$\d+)/g).map(part => /^\$\d+$/.test(part) ? sql `${sql.param(values[Number(part.slice(1)) - 1])}` : sql.raw(part)), sql.raw(''));
export class PgJobsRepository implements JobsRepository {
    constructor(private readonly connection: Database | PoolClient) { }
    private query<T>(run: (orm: NodePgDatabase) => Promise<T>): Promise<T> { return withOrm(this.connection, run); }
    private async run<T extends Record<string, unknown>>(query: SQL) {
        if (this.connection instanceof Database) {
            const client = await this.connection.connect();
            try {
                return pgResult(await drizzle({ client }).execute<T>(query));
            }
            catch (error) {
                throw databaseError(error, 'query');
            }
            finally {
                client.release();
            }
        }
        return pgResult(await drizzle({ client: this.connection }).execute<T>(query));
    }
    claimCandidate(values: [
        runningAccountIds: unknown
    ]) {
        return this.run<Job>(statement(`SELECT j.* FROM generation_jobs j JOIN accounts a ON a.id=j.account_id
        WHERE ((j.status='pending' AND j.not_before<=now()) OR (j.status='running' AND j.lease_until<now()))
        AND NOT (j.account_id=ANY($1::text[]))
        AND NOT EXISTS(SELECT 1 FROM generation_jobs other WHERE other.account_id=j.account_id AND other.id<>j.id
          AND other.status='running' AND (other.lease_until>=now() OR j.status='pending'))
        ORDER BY CASE WHEN j.input->>'automatic'='true' THEN 2 WHEN j.kind='turn' THEN 0 ELSE 1 END,j.created_at,j.id FOR UPDATE OF a,j SKIP LOCKED LIMIT 1`, values));
    }
    checkOtherRunning(values: [
        accountId: unknown,
        jobId: unknown,
        pending: unknown
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ "?column?": sql<number>`1` }).from(tables.generationJobs).where(sql`${tables.generationJobs.account_id}=${sql.param(values[0])} AND ${tables.generationJobs.id}<>${sql.param(values[1])}
           AND ${tables.generationJobs.status}='running' AND (${tables.generationJobs.lease_until}>=now() OR ${sql.param(values[2])}::boolean)`).limit(1)));
    }
    claimLease(values: [
        jobId: unknown,
        owner: string | null
    ]) {
        return this.query(async orm => rowsResult(await orm.update(tables.generationJobs).set({ status: sql`'running'`, lease_owner: values[1], lease_until: sql`now()+interval '45 seconds'`, attempts: sql`${tables.generationJobs.attempts}+1`, updated_at: sql`now()` }).where(sql`${tables.generationJobs.id}=${sql.param(values[0])}`).returning()));
    }
    conversationConfiguration(values: [
        conversationId: unknown,
        accountId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select({ configuration_id: tables.conversations.configuration_id, model: tables.conversations.model }).from(tables.conversations).where(sql`${tables.conversations.id}=${sql.param(values[0])} AND ${tables.conversations.account_id}=${sql.param(values[1])}`))); }
    cancelAutomaticCloses(values: [
        conversationId: unknown
    ]) {
        return this.query(async orm => orm.update(tables.generationJobs).set({ status: sql`'cancelled'`, credential: sql`NULL`, updated_at: sql`now()` }).where(sql`${tables.generationJobs.conversation_id}=${sql.param(values[0])}
        AND ${tables.generationJobs.kind}='close' AND ${tables.generationJobs.status}='pending' AND ${tables.generationJobs.input}->>'automatic'='true'`).execute());
    }
    recentMessages(values: [
        conversationId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.messages).where(sql`${tables.messages.conversation_id}=${sql.param(values[0])} AND ${tables.messages.active}`).orderBy(desc(tables.messages.seq)).limit(2))); }
    preserveCandidate(values: [
        candidateId: unknown,
        conversationId: unknown,
        anchorMessageId: unknown,
        content: unknown,
        sourceRevision: unknown,
        encodedState: string | null | undefined
    ]) {
        return this.run<Empty>(statement(`INSERT INTO message_candidates(id,conversation_id,anchor_message_id,content,source_revision,state_snapshot)
          SELECT $1,$2,$3,$4,$5,$6 WHERE NOT EXISTS(SELECT 1 FROM message_candidates WHERE anchor_message_id=$3 AND content=$4)`, values));
    }
    insertConversationJob(values: [
        jobId: string,
        accountId: string,
        conversationId: string | null,
        requestId: unknown,
        kind: string,
        fingerprint: string,
        encodedInput: string | null | undefined,
        sourceRevision: number | null,
        credential: string | null,
        actionId: string | null
    ]) {
        return this.query(async orm => rowsResult(await orm.insert(tables.generationJobs).values({ id: values[0], account_id: values[1], conversation_id: values[2], request_id: sql`${sql.param(values[3])}`, kind: values[4], fingerprint: values[5], input: sql`${sql.param(values[6])}`, source_revision: values[7], status: sql`'pending'`, credential: values[8], action_id: values[9] }).returning()));
    }
    deleteExpiredEvents(values: [
    ]) { return this.query(async orm => orm.delete(tables.generationEvents).where(sql`${tables.generationEvents.created_at}<now()-interval '10 minutes' AND ${tables.generationEvents.job_id} IN (SELECT id FROM generation_jobs WHERE status IN ('completed','failed','cancelled'))`).execute()); }
    removeAudioInputs(values: [
    ]) { return this.query(async orm => orm.update(tables.generationJobs).set({ input: sql`${tables.generationJobs.input}-'audio_input'` }).where(sql`${tables.generationJobs.status} IN ('completed','failed','cancelled') AND ${tables.generationJobs.input} ? 'audio_input'`).execute()); }
    removeStepAudio(values: [
    ]) { return this.run<Empty>(statement("UPDATE generation_steps s SET request=request#-'{audio,input}' WHERE request->'audio' ? 'input' AND EXISTS(SELECT 1 FROM generation_jobs j WHERE j.id=s.job_id AND j.status IN ('completed','failed','cancelled'))", values)); }
    insertAssistJob(values: [
        jobId: string,
        accountId: string,
        requestId: unknown,
        kind: string,
        fingerprint: string,
        encodedInput: string | null | undefined,
        credential: string | null,
        actionId: string | null
    ]) {
        return this.query(async orm => rowsResult(await orm.insert(tables.generationJobs).values({ id: values[0], account_id: values[1], request_id: sql`${sql.param(values[2])}`, kind: values[3], fingerprint: values[4], input: sql`${sql.param(values[5])}`, status: sql`'pending'`, credential: values[6], action_id: values[7] }).returning()));
    }
    cancelJob(values: [
        jobId: unknown
    ]) {
        return this.query(async orm => rowsResult(await orm.update(tables.generationJobs).set({ status: sql`'cancelled'`, credential: sql`NULL`, lease_owner: sql`NULL`, lease_until: sql`NULL`, error: sql`'{"code":"cancelled","message":"任务已停止。"}'`, updated_at: sql`now()` }).where(sql`${tables.generationJobs.id}=${sql.param(values[0])}`).returning()));
    }
    unfinishedSteps(values: [
        jobId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select({ request_id: tables.generationSteps.request_id }).from(tables.generationSteps).where(sql`${tables.generationSteps.job_id}=${sql.param(values[0])} AND ${tables.generationSteps.result} IS NULL`))); }
    summary(values: [
        conversationId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.conversationSummaries).where(sql`${tables.conversationSummaries.conversation_id}=${sql.param(values[0])}`))); }
    conversationAssets(values: [
        accountId: unknown,
        conversationId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select({ asset_id: tables.assetReferences.asset_id }).from(tables.assetReferences).where(sql`${tables.assetReferences.account_id}=${sql.param(values[0])} AND ${tables.assetReferences.kind}='conversation' AND ${tables.assetReferences.resource_id}=${sql.param(values[1])}`))); }
    memories(values: [
        conversationId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.conversationMemories).where(sql`${tables.conversationMemories.conversation_id}=${sql.param(values[0])} AND ${tables.conversationMemories.enabled}`))); }
    profiles(values: [
        accountId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.accountProfiles).where(sql`${tables.accountProfiles.account_id}=${sql.param(values[0])} AND ${tables.accountProfiles.status}='confirmed'`))); }
    conversationState(values: [
        conversationId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select({ data: tables.conversationStates.data, invalidated: tables.conversationStates.invalidated }).from(tables.conversationStates).where(sql`${tables.conversationStates.conversation_id}=${sql.param(values[0])}`))); }
    anchorState(values: [
        conversationId: unknown,
        messageId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select({ state_snapshot: tables.messages.state_snapshot }).from(tables.messages).where(sql`${tables.messages.conversation_id}=${sql.param(values[0])} AND ${tables.messages.id}=${sql.param(values[1])} AND ${tables.messages.active}`))); }
    lockLease(values: [
        jobId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select({ status: tables.generationJobs.status, lease_owner: tables.generationJobs.lease_owner }).from(tables.generationJobs).where(sql`${tables.generationJobs.id}=${sql.param(values[0])}`).for("update"))); }
    reusableStep(values: [
        reuseKey: unknown,
        accountId: unknown,
        conversationId: unknown,
        sourceRevision: unknown
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ result: sql<ModelResult>`${alias(tables.generationSteps,"s").result}`, request_id: alias(tables.generationSteps,"s").request_id }).from(alias(tables.generationSteps,"s")).innerJoin(alias(tables.generationJobs,"j"), sql`${alias(tables.generationJobs,"j").id}=${alias(tables.generationSteps,"s").job_id}`).where(sql`${alias(tables.generationSteps,"s").reuse_key}=${sql.param(values[0])} AND ${alias(tables.generationSteps,"s").result} IS NOT NULL AND ${alias(tables.generationJobs,"j").account_id}=${sql.param(values[1])} AND ${alias(tables.generationJobs,"j").conversation_id}=${sql.param(values[2])}
          AND ${alias(tables.generationJobs,"j").source_revision}=${sql.param(values[3])} AND ${alias(tables.generationJobs,"j").status} IN ('completed','failed','cancelled')`).limit(1)));
    }
    insertStep(values: [
        jobId: string,
        name: string,
        requestId: string,
        encodedRequest: string | null | undefined,
        encodedMetadata: string | null | undefined,
        reuseKey: string | null,
        encodedResult: string | null | undefined
    ]) {
        return this.query(async orm => orm.insert(tables.generationSteps).values({ job_id: values[0], name: values[1], request_id: values[2], request: sql`${sql.param(values[3])}`, metadata: sql`${sql.param(values[4])}`, reuse_key: values[5], result: sql`${sql.param(values[6])}` }).onConflictDoNothing().execute());
    }
    step(values: [
        jobId: unknown,
        name: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.generationSteps).where(sql`${tables.generationSteps.job_id}=${sql.param(values[0])} AND ${tables.generationSteps.name}=${sql.param(values[1])}`))); }
    resetAudio(values: [
        jobId: unknown,
        owner: unknown
    ]) {
        return this.run<Empty>(statement(`INSERT INTO generation_events(job_id,payload)
        SELECT id,'{"type":"response.audio.reset"}' FROM generation_jobs
        WHERE id=$1 AND status='running' AND lease_owner=$2`, values));
    }
    appendEvent(values: [
        jobId: unknown,
        owner: unknown,
        encodedEvent: string | null | undefined
    ]) {
        return this.run<{
            seq: string;
        }>(statement(`INSERT INTO generation_events(job_id,payload)
          SELECT id,$3 FROM generation_jobs WHERE id=$1 AND status='running' AND lease_owner=$2 RETURNING seq`, values));
    }
    lockLeaseForRenewal(values: [
        jobId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select({ status: tables.generationJobs.status, lease_owner: tables.generationJobs.lease_owner }).from(tables.generationJobs).where(sql`${tables.generationJobs.id}=${sql.param(values[0])}`).for("update"))); }
    archiveCapacityRejection(values: [
        jobId: unknown,
        name: unknown,
        requestId: unknown
    ]) {
        return this.run<Empty>(statement(`INSERT INTO generation_steps(job_id,name,request_id,request,result)
             SELECT job_id,name||':capacity:'||request_id,request_id,request,'{"capacity_rejected":true}'::jsonb
             FROM generation_steps WHERE job_id=$1 AND name=$2 AND request_id=$3 AND result IS NULL
             ON CONFLICT DO NOTHING`, values));
    }
    rotateRejectedRequest(values: [
        jobId: unknown,
        name: unknown,
        requestId: unknown,
        replacementId: string
    ]) { return this.query(async orm => orm.update(tables.generationSteps).set({ request_id: values[3] }).where(sql`${tables.generationSteps.job_id}=${sql.param(values[0])} AND ${tables.generationSteps.name}=${sql.param(values[1])} AND ${tables.generationSteps.request_id}=${sql.param(values[2])} AND ${tables.generationSteps.result} IS NULL`).execute()); }
    saveStep(values: [
        jobId: unknown,
        name: unknown,
        encodedResult: string | null | undefined,
        owner: unknown
    ]) {
        return this.run<{job_id:string}>(statement(`WITH saved AS (
 UPDATE generation_steps SET result=$3::jsonb WHERE job_id=$1 AND name=$2 AND EXISTS
 (SELECT 1 FROM generation_jobs WHERE id=$1 AND status='running' AND lease_owner=$4) RETURNING *
 ), retained AS (
 INSERT INTO content_provenance_records(id,tenant_id,account_id,job_id,step_name,conversation_id,request_id,content,content_hash,metadata,producer_name,algorithm_name,model,configuration_status)
 SELECT s.result#>>'{provenance,id}',a.tenant_id,j.account_id,j.id,s.name,j.conversation_id,s.request_id,s.result->>'text',s.result#>>'{provenance,content_hash}',s.result#>'{provenance,metadata}',s.result#>>'{provenance,producer_name}',s.result#>>'{provenance,algorithm_name}',s.result#>>'{provenance,model}',s.result#>>'{provenance,configuration_status}'
 FROM saved s JOIN generation_jobs j ON j.id=s.job_id JOIN accounts a ON a.id=j.account_id
 WHERE s.result->'provenance' IS NOT NULL ON CONFLICT(job_id,step_name) DO NOTHING
 ) SELECT job_id FROM saved`, values));
    }
    profileWatermark(values: [
        conversationId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select({ covered_through_seq: tables.profileWatermarks.covered_through_seq }).from(tables.profileWatermarks).where(sql`${tables.profileWatermarks.conversation_id}=${sql.param(values[0])}`))); }
    profileSource(values: [
        conversationId: unknown,
        afterSequence: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.messages.id, seq: tables.messages.seq, text: sql<string>`${tables.messages.content}`.as("text") }).from(tables.messages).where(sql`${tables.messages.conversation_id}=${sql.param(values[0])} AND ${tables.messages.active} AND ${tables.messages.role}='user' AND ${tables.messages.seq}>${sql.param(values[1])}`).orderBy(asc(tables.messages.seq)).limit(100))); }
    renewLease(values: [
        jobId: unknown,
        owner: unknown
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.generationJobs).set({ lease_until: sql`now()+interval '45 seconds'` }).where(sql`${tables.generationJobs.id}=${sql.param(values[0])} AND ${tables.generationJobs.status}='running' AND ${tables.generationJobs.lease_owner}=${sql.param(values[1])}`).returning({ id: tables.generationJobs.id }))); }
    refreshAutomaticInput(values: [
        jobId: unknown,
        sourceRevision: number | null,
        encodedInput: string | null | undefined,
        owner: unknown
    ]) { return this.query(async orm => orm.update(tables.generationJobs).set({ source_revision: values[1], input: sql`${sql.param(values[2])}` }).where(sql`${tables.generationJobs.id}=${sql.param(values[0])} AND ${tables.generationJobs.lease_owner}=${sql.param(values[3])}`).execute()); }
    completeAssist(values: [
        jobId: unknown,
        owner: unknown,
        encodedResult: string | null | undefined
    ]) {
        return this.query(async orm => orm.update(tables.generationJobs).set({ status: sql`'completed'`, result: sql`${sql.param(values[2])}`, error: sql`NULL`, credential: sql`NULL`, lease_owner: sql`NULL`, lease_until: sql`NULL`, updated_at: sql`now()` }).where(sql`${tables.generationJobs.id}=${sql.param(values[0])} AND ${tables.generationJobs.status}='running' AND ${tables.generationJobs.lease_owner}=${sql.param(values[1])}`).execute());
    }
    /** Every block of the conversation; `current` compares the active messages of its range with the fingerprint taken when it was made (see `rangeHash`). */
    memoryBlocks(values: [
        conversationId: unknown
    ]) {
        return this.run<MemoryBlockRow>(statement(`SELECT b.id,b.kind,b.from_seq,b.through_seq,b.status,b.text,b.skip_reason,b.created_at::text AS created_at,
          b.source_hash=coalesce((SELECT md5(string_agg(m.id||':'||md5(m.content),',' ORDER BY m.seq)) FROM messages m
            WHERE m.conversation_id=b.conversation_id AND m.active AND m.seq BETWEEN b.from_seq AND b.through_seq),'') AS current
          FROM conversation_memory_blocks b WHERE b.conversation_id=$1 ORDER BY b.from_seq,b.kind`, values));
    }
    memoryCandidates(values: [
        conversationId: unknown,
        afterSeq: unknown
    ]) {
        return this.run<{ seq: number; role: string }>(statement(`SELECT seq,role FROM messages WHERE conversation_id=$1 AND active AND seq>$2 ORDER BY seq LIMIT 4000`, values));
    }
    memoryRange(values: [
        conversationId: unknown,
        fromSeq: unknown,
        throughSeq: unknown
    ]) {
        return this.run<MemoryMessageRow>(statement(`SELECT id,seq,role,content FROM messages WHERE conversation_id=$1 AND active AND seq BETWEEN $2 AND $3 ORDER BY seq`, values));
    }
    memoryBlockTexts(values: [
        conversationId: unknown,
        ids: unknown
    ]) {
        return this.run<MemoryBlockRow>(statement(`SELECT b.id,b.kind,b.from_seq,b.through_seq,b.status,b.text,b.skip_reason,b.created_at::text AS created_at,
          b.source_hash=coalesce((SELECT md5(string_agg(m.id||':'||md5(m.content),',' ORDER BY m.seq)) FROM messages m
            WHERE m.conversation_id=b.conversation_id AND m.active AND m.seq BETWEEN b.from_seq AND b.through_seq),'') AS current
          FROM conversation_memory_blocks b WHERE b.conversation_id=$1 AND b.id=ANY($2::text[]) ORDER BY b.from_seq`, values));
    }
    pendingMemory(values: [
        conversationId: unknown
    ]) {
        return this.run<{ id: string }>(statement(`SELECT id FROM generation_jobs WHERE conversation_id=$1 AND kind='memory' AND status IN ('pending','running') LIMIT 1`, values));
    }
    insertMemoryBlock(values: [
        id: string, conversationId: string, accountId: string, kind: string, fromSeq: number, throughSeq: number,
        sourceHash: string, text: string, status: string, skipReason: string, taskId: string, actionId: string
    ]) {
        return this.run<{ id: string }>(statement(`INSERT INTO conversation_memory_blocks(id,conversation_id,account_id,kind,from_seq,through_seq,source_hash,text,status,skip_reason,task_id,action_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(conversation_id,kind,from_seq) DO NOTHING RETURNING id`, values));
    }
    scheduleMemory(values: [
        jobId: string, accountId: string, conversationId: string, requestId: string, fingerprint: string, encodedInput: string,
        sourceRevision: number, credential: string | null
    ]) {
        return this.run<Empty>(statement(`INSERT INTO generation_jobs(id,account_id,conversation_id,request_id,kind,fingerprint,input,source_revision,status,credential)
          VALUES($1,$2,$3,$4,'memory',$5,$6::jsonb,$7,'pending',$8) ON CONFLICT(account_id,request_id) DO NOTHING`, values));
    }
    lockJob(values: [
        jobId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.generationJobs).where(sql`${tables.generationJobs.id}=${sql.param(values[0])}`).for("update"))); }
    saveSummary(values: [
        conversationId: string,
        text: unknown,
        throughSequence: number,
        sourceRevision: number | null,
        memoryNoticeId: string | null,
        compressionNoticeId: string | null,
        memoryNoticeReason: string | null
    ]) {
        return this.query(async orm => orm.insert(tables.conversationSummaries).values({ conversation_id: values[0], text: sql<string>`${sql.param(values[1])}`, covered_through_seq: values[2], source_revision: sql`${sql.param(values[3])}`, memory_notice_id: values[4], compression_notice_id: values[5], memory_notice_reason: values[6] }).onConflictDoUpdate({ target: [tables.conversationSummaries.conversation_id], set: { text: sql<string>`EXCLUDED.text`, covered_through_seq: sql`EXCLUDED.covered_through_seq`, source_revision: sql`EXCLUDED.source_revision`, memory_notice_id: sql`EXCLUDED.memory_notice_id`, compression_notice_id: sql`EXCLUDED.compression_notice_id`, memory_notice_reason: sql`EXCLUDED.memory_notice_reason`, revision: sql`conversation_summaries.revision+1`, updated_at: sql`now()` } }).execute());
    }
    advanceDiscardedWatermark(values: [
        conversationId: string,
        throughSequence: number
    ]) {
        return this.query(async orm => orm.insert(tables.profileWatermarks).values({ conversation_id: values[0], covered_through_seq: values[1] }).onConflictDoUpdate({ target: [tables.profileWatermarks.conversation_id], set: { covered_through_seq: sql`GREATEST(profile_watermarks.covered_through_seq,EXCLUDED.covered_through_seq)` } }).execute());
    }
    saveState(values: [
        conversationId: unknown,
        encodedState: string | null | undefined
    ]) { return this.query(async orm => orm.update(tables.conversationStates).set({ data: sql`${sql.param(values[1])}`, invalidated: sql`false`, revision: sql`${tables.conversationStates.revision}+1` }).where(sql`${tables.conversationStates.conversation_id}=${sql.param(values[0])}`).execute()); }
    insertCandidate(values: [
        candidateId: string,
        conversationId: string,
        anchorMessageId: string,
        content: string,
        sourceRevision: number,
        jobId: string | null,
        encodedState: string | null | undefined
    ]) {
        return this.query(async orm => rowsResult(await orm.insert(tables.messageCandidates).values({ id: values[0], conversation_id: values[1], anchor_message_id: values[2], content: values[3], source_revision: values[4], job_id: values[5], state_snapshot: sql`${sql.param(values[6])}` }).returning()));
    }
    insertTurnMessages(values: [
        userMessageId: unknown,
        conversationId: unknown,
        userSequence: unknown,
        userText: unknown,
        requestId: unknown,
        encodedUserState: string | null | undefined,
        assistantMessageId: unknown,
        assistantSequence: unknown,
        assistantText: unknown,
        encodedAssistantState: string | null | undefined
    ]) { return this.query(orm=>orm.insert(tables.messages).values([{id:sql`${sql.param(values[0])}`,conversation_id:sql`${sql.param(values[1])}`,seq:sql`${sql.param(values[2])}`,role:"user",content:sql`${sql.param(values[3])}`,request_id:sql`${sql.param(values[4])}`,state_snapshot:sql`${sql.param(values[5])}`},{id:sql`${sql.param(values[6])}`,conversation_id:sql`${sql.param(values[1])}`,seq:sql`${sql.param(values[7])}`,role:"assistant",content:sql`${sql.param(values[8])}`,request_id:sql`${sql.param(values[4])}`,state_snapshot:sql`${sql.param(values[9])}`}]).execute()); }
    advanceSequence(values: [
        conversationId: unknown
    ]) { return this.query(async orm => orm.update(tables.conversations).set({ next_seq: sql`${tables.conversations.next_seq}+2` }).where(sql`${tables.conversations.id}=${sql.param(values[0])}`).execute()); }
    lockProfileSettings(values: [
        accountId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select({ profile_settings: tables.accounts.profile_settings }).from(tables.accounts).where(sql`${tables.accounts.id}=${sql.param(values[0])}`).for("update"))); }
    insertProfile(values: [
        factId: unknown,
        accountId: unknown,
        category: unknown,
        fact: unknown,
        encodedSourceIds: string | null | undefined,
        sourceId: unknown
    ]) {
        return this.run<Empty>(statement(`INSERT INTO account_profiles(id,account_id,category,fact,source_message_ids,status)
              SELECT $1,$2,$3,$4,$5,'inferred' WHERE NOT EXISTS(SELECT 1 FROM account_profiles WHERE account_id=$2 AND
              (fact=$4 OR source_message_ids ? $6))`, values));
    }
    saveProfileWatermark(values: [
        conversationId: string,
        throughSequence: number
    ]) {
        return this.query(async orm => orm.insert(tables.profileWatermarks).values({ conversation_id: values[0], covered_through_seq: values[1] }).onConflictDoUpdate({ target: [tables.profileWatermarks.conversation_id], set: { covered_through_seq: sql`EXCLUDED.covered_through_seq` } }).execute());
    }
    completeJob(values: [
        jobId: unknown,
        encodedResult: string | null | undefined
    ]) { return this.query(async orm => orm.update(tables.generationJobs).set({ status: sql`'completed'`, result: sql`${sql.param(values[1])}`, error: sql`NULL`, credential: sql`NULL`, lease_owner: sql`NULL`, lease_until: sql`NULL`, updated_at: sql`now()` }).where(sql`${tables.generationJobs.id}=${sql.param(values[0])}`).execute()); }
    scheduleClose(values: [
        jobId: string,
        accountId: string,
        conversationId: string | null,
        requestId: string,
        fingerprint: string,
        encodedInput: string | null | undefined,
        sourceRevision: number | null | undefined,
        credential: string | null,
        delayMs: unknown
    ]) {
        return this.query(async orm => orm.insert(tables.generationJobs).values({ id: values[0], account_id: values[1], conversation_id: values[2], request_id: values[3], kind: sql`'close'`, fingerprint: values[4], input: sql`${sql.param(values[5])}`, source_revision: sql`${sql.param(values[6])}`, status: sql`'pending'`, credential: values[7], not_before: sql`now()+(${sql.param(values[8])}::double precision * interval '1 millisecond')` }).execute());
    }
    awaitConfiguration(values: [
        jobId: unknown,
        owner: unknown,
        encodedError: string | null | undefined
    ]) {
        return this.query(async orm => orm.update(tables.generationJobs).set({ status: sql`'pending'`, not_before: sql`now()+interval '3 seconds'`, lease_owner: sql`NULL`, lease_until: sql`NULL`, error: sql`${sql.param(values[2])}`, updated_at: sql`now()` }).where(sql`${tables.generationJobs.id}=${sql.param(values[0])} AND ${tables.generationJobs.status}='running' AND ${tables.generationJobs.lease_owner}=${sql.param(values[1])}`).execute());
    }
    awaitCapacity(values: [
        jobId: unknown,
        owner: unknown,
        delayMs: unknown,
        encodedError: string | null | undefined
    ]) {
        return this.query(async orm => orm.update(tables.generationJobs).set({ status: sql`'pending'`, not_before: sql`now()+(${sql.param(values[2])} * interval '1 millisecond')`, lease_owner: sql`NULL`, lease_until: sql`NULL`, error: sql`${sql.param(values[3])}`, updated_at: sql`now()` }).where(sql`${tables.generationJobs.id}=${sql.param(values[0])} AND ${tables.generationJobs.status}='running' AND ${tables.generationJobs.lease_owner}=${sql.param(values[1])}`).execute());
    }
    awaitUpstream(values: [
        jobId: unknown,
        owner: unknown,
        encodedError: string | null | undefined
    ]) {
        return this.query(async orm => orm.update(tables.generationJobs).set({ lease_until: sql`now()+interval '5 seconds'`, error: sql`${sql.param(values[2])}`, updated_at: sql`now()` }).where(sql`${tables.generationJobs.id}=${sql.param(values[0])} AND ${tables.generationJobs.status}='running' AND ${tables.generationJobs.lease_owner}=${sql.param(values[1])}`).execute());
    }
    failJob(values: [
        jobId: unknown,
        owner: unknown,
        encodedError: string | null | undefined
    ]) {
        return this.query(async orm => orm.update(tables.generationJobs).set({ status: sql`'failed'`, error: sql`${sql.param(values[2])}`, credential: sql`NULL`, lease_owner: sql`NULL`, lease_until: sql`NULL`, updated_at: sql`now()` }).where(sql`${tables.generationJobs.id}=${sql.param(values[0])} AND ${tables.generationJobs.status}='running' AND ${tables.generationJobs.lease_owner}=${sql.param(values[1])}`).execute());
    }
    jobOutcome(values: [
        jobId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select({ status: tables.generationJobs.status, result: tables.generationJobs.result, error: tables.generationJobs.error }).from(tables.generationJobs).where(sql`${tables.generationJobs.id}=${sql.param(values[0])}`))); }
    expireOwnedLeases(values: [
        owner: unknown
    ]) { return this.query(async orm => orm.update(tables.generationJobs).set({ lease_until: sql`now()` }).where(sql`${tables.generationJobs.status}='running' AND ${tables.generationJobs.lease_owner}=${sql.param(values[0])}`).execute()); }
    innerOsTarget(values: [
        conversationId: unknown,
        messageId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.messages).where(sql`${tables.messages.conversation_id}=${sql.param(values[0])} AND ${tables.messages.id}=${sql.param(values[1])} AND ${tables.messages.active} AND ${tables.messages.role}='assistant'`))); }
    innerOsPreviousUser(values: [
        conversationId: unknown,
        beforeSequence: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select({ "?column?": sql<number>`1` }).from(tables.messages).where(sql`${tables.messages.conversation_id}=${sql.param(values[0])} AND ${tables.messages.active} AND ${tables.messages.role}='user' AND ${tables.messages.seq}<${sql.param(values[1])}`).limit(1))); }
    innerOsCached(values: [
        accountId: unknown,
        conversationId: unknown,
        messageId: unknown,
        content: unknown
    ]) {
        return this.query(async orm => rowsResult(await orm.select().from(tables.generationJobs).where(sql`${tables.generationJobs.account_id}=${sql.param(values[0])} AND ${tables.generationJobs.conversation_id}=${sql.param(values[1])}
    AND ${tables.generationJobs.kind}='inner_os' AND ${tables.generationJobs.input}#>>'{target,id}'=${sql.param(values[2])} AND ${tables.generationJobs.input}#>>'{target,content}'=${sql.param(values[3])}
    AND (${tables.generationJobs.status} IN ('pending','running','completed') OR (${tables.generationJobs.status}='failed' AND ${tables.generationJobs.error}->>'code'='invalid_inner_os_output' AND ${tables.generationJobs.updated_at}>now()-interval '60 seconds'))`).orderBy(desc(tables.generationJobs.created_at)).limit(1)));
    }
    restoreInnerOs(values: [
        messageId: unknown,
        text: unknown
    ]) { return this.query(async orm => orm.update(tables.messages).set({ state_snapshot: sql`jsonb_set(${tables.messages.state_snapshot},'{inner_os}',to_jsonb(${sql.param(values[1])}::text))` }).where(sql`${tables.messages.id}=${sql.param(values[0])}`).execute()); }
    innerOsCurrent(values: [
        conversationId: unknown,
        messageId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.messages).where(sql`${tables.messages.conversation_id}=${sql.param(values[0])} AND ${tables.messages.id}=${sql.param(values[1])} AND ${tables.messages.active}`))); }
    innerOsOriginal(values: [
        accountId: unknown,
        conversationId: unknown,
        requestId: unknown
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ request: alias(tables.generationSteps,"s").request, result: alias(tables.generationSteps,"s").result, metadata: alias(tables.generationSteps,"s").metadata, job_result: alias(tables.generationJobs,"j").result }).from(alias(tables.generationSteps,"s")).innerJoin(alias(tables.generationJobs,"j"), sql`${alias(tables.generationJobs,"j").id}=${alias(tables.generationSteps,"s").job_id}`).where(sql`${alias(tables.generationJobs,"j").account_id}=${sql.param(values[0])} AND ${alias(tables.generationJobs,"j").conversation_id}=${sql.param(values[1])} AND ${alias(tables.generationJobs,"j").request_id}=${sql.param(values[2])} AND ${alias(tables.generationSteps,"s").name}='answer'`).limit(1)));
    }
    innerOsHistory(values: [
        conversationId: unknown,
        beforeSequence: unknown
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ role: tables.messages.role, content: tables.messages.content }).from(tables.messages).where(sql`${tables.messages.conversation_id}=${sql.param(values[0])} AND ${tables.messages.active} AND ${tables.messages.seq}<${sql.param(values[1])}`).orderBy(desc(tables.messages.seq)).limit(20)));
    }
    applyInnerOs(values: [
        conversationId: unknown,
        messageId: unknown,
        text: unknown,
        expectedContent: unknown
    ]) {
        return this.query(async orm => rowsResult(await orm.update(tables.messages).set({ state_snapshot: sql`jsonb_set(${tables.messages.state_snapshot},'{inner_os}',to_jsonb(${sql.param(values[2])}::text))` }).where(sql`${tables.messages.conversation_id}=${sql.param(values[0])} AND ${tables.messages.id}=${sql.param(values[1])} AND ${tables.messages.active} AND ${tables.messages.content}=${sql.param(values[3])}`).returning({ id: tables.messages.id })));
    }
    completeInnerOs(values: [
        jobId: unknown,
        encodedResult: string | null | undefined
    ]) {
        return this.query(async orm => orm.update(tables.generationJobs).set({ status: sql`'completed'`, result: sql`${sql.param(values[1])}`, error: sql`NULL`, credential: sql`NULL`, lease_owner: sql`NULL`, lease_until: sql`NULL`, updated_at: sql`now()` }).where(sql`${tables.generationJobs.id}=${sql.param(values[0])}`).execute());
    }
    async findOwnedJob(accountId: string, id: unknown, lock: boolean) { return this.query(async orm=> {const t=tables.generationJobs; const q=orm.select().from(t).where(sql`${t.id}=${sql.param(id)} AND ${t.account_id}=${accountId}`); return (await (lock?q.for("update"):q))[0];}); }
    async findOwnedConversation(accountId: string, id: unknown, lock: boolean) { return this.query(async orm=> {const t=tables.conversations; const q=orm.select().from(t).where(sql`${t.id}=${sql.param(id)} AND ${t.account_id}=${accountId}`); return (await (lock?q.for("update"):q))[0];}); }
}
