import { bigint, jsonb, pgSchema, text, timestamp } from 'drizzle-orm/pg-core';
import type { CaseDomain, JsonObject } from '../../business/ports/case-archive.js';
import type { ModerationRoute } from '../../business/ports/moderation-routing.js';
const archive = pgSchema('business_archive');
export const caseFiles = archive.table('case_files', {
    domain: text().$type<CaseDomain>().notNull(), case_id: text().notNull(), attempt_id: text().notNull(),
    tenant_id: text().notNull(), account_id: text().notNull(),
    submitted_at: timestamp({withTimezone:true,mode:'string'}).notNull(),
    recorded_at: timestamp({withTimezone:true,mode:'string'}).notNull(),
    evidence: jsonb().$type<JsonObject>().notNull(), outcome: jsonb().$type<JsonObject>().notNull(),
    status: text().notNull(), source_version: bigint({mode:'bigint'}).notNull(),
});
export const received = archive.table('received_events', {
    event_id: text().primaryKey(), digest: text().notNull(), domain: text().notNull(),
    case_id: text().notNull(), attempt_id: text().notNull(), source_version: bigint({mode:'bigint'}).notNull(),
    ai_evidence: jsonb().$type<{recorded_at:string; evidence:JsonObject; routing?:(ModerationRoute & {mode:"observe"|"enforce"})}>(),
});
export const decisions = archive.table('case_decisions', {
    id: bigint({mode:'bigint'}).generatedAlwaysAsIdentity().primaryKey(),
    domain: text().$type<CaseDomain>().notNull(), case_id: text().notNull(), attempt_id: text().notNull(),
    actor_id: text().notNull(), actor_role: text().notNull(), tenant_scope: text(), request_key: text().notNull(),
    fingerprint: text().notNull(), operation: text().notNull(), method: text().notNull(), path: text().notNull(), instruction: jsonb().notNull(),
    state: text().$type<'sending'|'unknown'|'applied'|'refused'>().notNull(), result: jsonb(),
    updated_at: timestamp({withTimezone:true,mode:'string'}).notNull().defaultNow(),
});
