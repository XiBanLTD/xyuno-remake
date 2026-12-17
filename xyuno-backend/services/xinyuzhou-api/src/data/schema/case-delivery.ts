import {boolean,jsonb,pgTable,primaryKey,text,timestamp} from 'drizzle-orm/pg-core';
import {int8} from './int8.js';
import type {CaseDomain} from '../../shared/case-archive.js';

export const caseSettings = pgTable('case_archive_settings',{
    singleton:boolean().primaryKey(), enabled:boolean().notNull(),
});
export const caseSubmissions = pgTable('case_archive_submissions',{
    domain:text().$type<CaseDomain>().notNull(), case_id:text().notNull(), attempt_id:text().notNull(),
    tenant_id:text().notNull(), account_id:text().notNull(),
    submitted_at:timestamp({withTimezone:true,mode:'string'}).notNull(),
    evidence:jsonb().$type<Record<string,unknown>>().notNull(),
}, t=>[primaryKey({columns:[t.domain,t.case_id,t.attempt_id]})]);
export const caseOutbox = pgTable('case_archive_outbox',{
    version:int8().primaryKey(), domain:text().$type<CaseDomain>().notNull(), case_id:text().notNull(),
    attempt_id:text().notNull(), operation:text(), status:text().notNull(), outcome:jsonb().$type<Record<string,unknown>>().notNull(),
    recorded_at:timestamp({withTimezone:true,mode:'string'}).notNull(),
    acknowledged_at:timestamp({withTimezone:true,mode:'string'}),retry_after:timestamp({withTimezone:true,mode:'string'}).notNull(),
    lease_generation:int8().notNull().default('0'),
});
export const caseAssets = pgTable('case_archive_assets',{
    review_id:text().notNull(),asset_id:text().notNull(),
},t=>[primaryKey({columns:[t.review_id,t.asset_id]})]);
