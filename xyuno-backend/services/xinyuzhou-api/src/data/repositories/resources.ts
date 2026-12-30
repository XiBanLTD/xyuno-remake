import { and, asc, eq, gt, lt, sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import type { Database } from '../database.js';
import { withOrm } from '../orm.js';
import { sharedWorks, conversationSummaries, conversationMemories, accountProfiles, conversationStates, messages, migrationImports } from '../schema/tables.js';
import { cardProjection } from './directory-projection.js';
import type { DiagnosticsRepository } from '../../business/ports/context-diagnostics.js';
export class PgResourcesRepository implements DiagnosticsRepository {
    constructor(private readonly connection: Database | PoolClient) { }
    publications(accountId: string, cursor: string, limit: number) {
        return withOrm(this.connection, async orm => orm.select().from(sharedWorks).where(and(eq(sharedWorks.account_id, accountId), gt(sharedWorks.id, cursor))).orderBy(asc(sharedWorks.id)).limit(limit));
    }
    directoryList(kind: 'works' | 'conversations' | 'publications', accountId: string, cursor: string, limit: number, workKind: string | null = null) {
        return withOrm(this.connection, async orm => {
            if (kind === 'works') return (await orm.execute<{ id: string } & Record<string, unknown>>(sql`SELECT id,client_ref,kind,name,revision,source_publication_id,created_at,updated_at,true AS directory,${cardProjection(sql`content`)} AS content FROM personal_works WHERE account_id=${accountId} AND id>${cursor} AND (${workKind}::text IS NULL OR kind=${workKind}) ORDER BY id LIMIT ${limit}`)).rows;
            if (kind === 'publications') return (await orm.execute<{ id: string } & Record<string, unknown>>(sql`SELECT id,source_work_id,revision,visibility,moderation_status,created_at,updated_at FROM shared_works WHERE account_id=${accountId} AND id>${cursor} ORDER BY id LIMIT ${limit}`)).rows;
            return (await orm.execute<{ id: string } & Record<string, unknown>>(sql`SELECT v.id,v.client_ref,v.work_id,v.kind,v.title,v.revision,v.configuration_id,v.model,v.updated_at,v.chat_options,v.persona_snapshot,
                true AS directory,jsonb_build_object('id',v.work_snapshot->'id','name',v.work_snapshot->'name','source_publication_id',v.work_snapshot->'source_publication_id','content',${cardProjection(sql`v.work_snapshot->'content'`)} || jsonb_build_object('pureChat',v.work_snapshot->'content'->'pureChat')) AS work_snapshot,
                EXISTS(SELECT 1 FROM messages m WHERE m.conversation_id=v.id AND m.active=true AND m.role='assistant' AND m.seq>COALESCE((SELECT r.through_seq FROM conversation_reads r WHERE r.account_id=${accountId} AND r.conversation_id=v.id),0)) AS unread,
                (SELECT jsonb_agg(to_jsonb(m) ORDER BY seq) FROM (SELECT id,seq,role,content,created_at,request_id FROM messages WHERE conversation_id=v.id AND active ORDER BY seq DESC LIMIT 1) m) AS recent_messages,
                NULL::jsonb AS summary,
                (SELECT jsonb_build_object('id',j.id,'request_id',j.request_id,'kind',j.kind,'status',j.status) FROM generation_jobs j WHERE j.conversation_id=v.id AND NOT COALESCE(j.input->>'automatic'='true',false) ORDER BY j.created_at DESC LIMIT 1) AS last_task,
                (SELECT jsonb_build_object('id',j.id,'request_id',j.request_id,'kind',j.kind,'status',j.status) FROM generation_jobs j WHERE j.conversation_id=v.id AND j.status IN ('pending','running') AND NOT COALESCE(j.input->>'automatic'='true',false) ORDER BY j.created_at DESC LIMIT 1) AS active_task
                FROM conversations v WHERE v.account_id=${accountId} AND v.id>${cursor} ORDER BY v.id LIMIT ${limit}`)).rows;
        });
    }
    summary(id: string) { return withOrm(this.connection, async orm => (await orm.select().from(conversationSummaries).where(eq(conversationSummaries.conversation_id, id)))[0]); }
    /** The blocks of tidied history of a conversation, oldest first; `stale` marks one whose range of messages has changed since (it is no longer used). */
    memoryBlocks(id: string) {
        return withOrm(this.connection, async orm => (await orm.execute<Record<string, unknown>>(sql`SELECT b.id,b.kind,b.from_seq,b.through_seq,b.status,b.text,b.skip_reason,b.created_at,
            b.source_hash<>coalesce((SELECT md5(string_agg(m.id||':'||md5(m.content),',' ORDER BY m.seq)) FROM messages m
              WHERE m.conversation_id=b.conversation_id AND m.active AND m.seq BETWEEN b.from_seq AND b.through_seq),'') AS stale
            FROM conversation_memory_blocks b WHERE b.conversation_id=${id} ORDER BY b.from_seq,b.kind LIMIT 500`)).rows);
    }
    memories(id: string) { return withOrm(this.connection, async orm => orm.select().from(conversationMemories).where(and(eq(conversationMemories.conversation_id, id), eq(conversationMemories.enabled, true)))); }
    profile(accountId: string) { return withOrm(this.connection, async orm => orm.select().from(accountProfiles).where(and(eq(accountProfiles.account_id, accountId), eq(accountProfiles.status, 'confirmed')))); }
    state(id: string) { return withOrm(this.connection, async orm => (await orm.select({ data: conversationStates.data, invalidated: conversationStates.invalidated }).from(conversationStates).where(eq(conversationStates.conversation_id, id)))[0]); }
    history(id: string, after: number, before: number, limit: number) {
        return withOrm(this.connection, async orm => orm.select().from(messages).where(and(eq(messages.conversation_id, id), eq(messages.active, true), gt(messages.seq, after), lt(messages.seq, before))).orderBy(asc(messages.seq)).limit(limit));
    }
    migrationReport(accountId: string, source: string) { return withOrm(this.connection, async orm => (await orm.select({ report: migrationImports.report }).from(migrationImports).where(and(eq(migrationImports.account_id, accountId), eq(migrationImports.source, source))))[0]); }
}
