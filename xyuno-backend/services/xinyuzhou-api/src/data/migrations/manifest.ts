import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {controlSchema} from '../repositories/admin-control-schema.js';
import type {Catalog} from './catalog.js';
export type Component='core'|'email'|'billing'|'product'|'sessions'|'control';
export interface Migration { component:string; version:number; checksum:string; statements:readonly string[]; baseline?:{catalog:Catalog;sourceSchema:string;tables:readonly string[]} }
const read=(file:string)=>readFileSync(new URL('../../../backend/'+file,import.meta.url),'utf8');
// Intentionally frozen legacy DDL and catalog. Add a new migration; never edit an applied version.
const catalog=JSON.parse(read('migrations/0001-catalog.json')) as Catalog;
export const components:readonly Component[]=['core','email','billing','product','sessions','control'];
const source:Record<Component,string>={core:read('db/schema.sql'),email:read('auth/email-schema.sql'),billing:read('billing/002_billing.sql'),product:read('product/schema.sql'),sessions:read('migrations/0001-browser-sessions.sql'),control:controlSchema.join(';\n')};
// Register real future SQL files here in version order; no schema push or implicit DDL diff.
const increments:Partial<Record<Component,readonly {version:number;file:string}[]>>={
 billing:[
  {version:2,file:'migrations/0002-managed-model-prices.sql'},
  {version:3,file:'migrations/0003-managed-price-snapshot-reference.sql'},
  {version:4,file:'migrations/0004-execution-model-version.sql'},
  {version:5,file:'migrations/0005-entries-user-index.sql'},
  {version:6,file:'migrations/0006-free-balance.sql'},
  {version:7,file:'migrations/0007-timed-grants.sql'},
  {version:8,file:'migrations/0008-turn-orders.sql'},
  {version:9,file:'migrations/0009-benefit-policies.sql'},
  {version:10,file:'migrations/0010-creator-charge-day.sql'},
 ],
 email:[
  {version:2,file:'migrations/0002-local-email-accounts.sql'},
  {version:3,file:'migrations/0003-registration-invite-content.sql'},
  {version:4,file:'migrations/0004-email-sk-rotations.sql'},
  {version:5,file:'migrations/0005-managed-account-sk.sql'},
  {version:6,file:'migrations/0006-client-reporting-email.sql'},
 {version:7,file:'migrations/0007-email-delivery-attempts.sql'},
 ],
 sessions:[
  {version:2,file:'migrations/0002-local-browser-sessions.sql'},
 ],
 product:[
  {version:2,file:'migrations/0002-local-account-ownership.sql'},
  {version:3,file:'migrations/0003-case-archive.sql'},
  {version:4,file:'migrations/0004-workflow-actions.sql'},
  {version:5,file:'migrations/0005-dashboard-snapshots.sql'},
  {version:6,file:'migrations/0006-content-measurements.sql'},
  {version:7,file:'migrations/0007-content-measurement-dimensions.sql'},
  {version:8,file:'migrations/0008-support-reviews.sql'},
  {version:9,file:'migrations/0009-support-operators.sql'},
  {version:10,file:'migrations/0010-announcements.sql'},
  {version:11,file:'migrations/0011-product-likes-target-cover.sql'},
  {version:12,file:'migrations/0012-case-outbox-lease.sql'},
  {version:13,file:'migrations/0013-generation-audio.sql'},
  {version:14,file:'migrations/0014-case-exposure-receipts.sql'},
  {version:15,file:'migrations/0015-cdk-administration.sql'},
  {version:16,file:'migrations/0016-account-listing-indexes.sql'},
  {version:17,file:'migrations/0017-support-events-index.sql'},
  {version:18,file:'migrations/0018-collection-album-fk-index.sql'},
  {version:19,file:'migrations/0019-growing-collection-indexes.sql'},
  {version:20,file:'migrations/0020-generation-inbox-cursor-index.sql'},
  {version:21,file:'migrations/0021-invite-payouts.sql'},
  {version:22,file:'migrations/0022-payments.sql'},
  {version:23,file:'migrations/0023-comment-replies-likes.sql'},
  {version:24,file:'migrations/0024-event-reads.sql'},
  {version:25,file:'migrations/0025-badges.sql'},
  {version:26,file:'migrations/0026-notice-batches.sql'},
  {version:27,file:'migrations/0027-ticket-context.sql'},
  {version:28,file:'migrations/0028-creator-revenue.sql'},
  {version:29,file:'migrations/0029-creator-adjustments.sql'},
  {version:30,file:'migrations/0030-prompt-bindings.sql'},
  {version:31,file:'migrations/0031-memory-blocks.sql'},
  {version:32,file:'migrations/0032-guardrail-label-prompts.sql'},
  {version:33,file:'migrations/0033-conversation-media.sql'},
  {version:34,file:'migrations/0034-apple-iap.sql'},
 ],
 core:[
  {version:2,file:'migrations/0002-account-contact-phones.sql'},
  {version:3,file:'migrations/0003-provider-observed-usage.sql'},
  {version:4,file:'migrations/0004-procurement.sql'},
  {version:5,file:'migrations/0005-account-beta.sql'},
  {version:6,file:'migrations/0006-gateway-token-observations.sql'},
  {version:7,file:'migrations/0007-kimi-procurement.sql'},
  {version:8,file:'migrations/0008-client-reporting.sql'},
  {version:9,file:'migrations/0009-provider-audit-identifiers.sql'},
  {version:10,file:'migrations/0010-content-provenance.sql'},
  {version:11,file:'migrations/0011-content-provenance-supplements.sql'},
  {version:12,file:'migrations/0012-content-output-assets.sql'},
  {version:13,file:'migrations/0013-content-output-provenance.sql'},
  {version:14,file:'migrations/0014-content-asset-registration.sql'},
  {version:15,file:'migrations/0015-content-provenance-filing.sql'},
  {version:16,file:'migrations/0016-moderation-unavailable-outbox.sql'},
 ],
};
for(const [component,steps] of Object.entries(increments))for(const step of steps){
 const prefix=/^migrations\/(\d{4})-/.exec(step.file)?.[1];
 if(Number(prefix)!==step.version)throw Error(`Migration ${component} v${step.version} file ${step.file} prefix does not match version`);
}
const expected=(component:Component):Catalog=>{
 const schema=component==='billing'?'billing':'inventory',ddl=source[component];
 const names=new Set([...ddl.matchAll(/(?:CREATE TABLE IF NOT EXISTS|ALTER TABLE)\s+(?:billing\.)?([a-z_][a-z0-9_]*)/g)].map(m=>m[1]));
 const tables=catalog.tables.filter(t=>t.schema===schema&&names.has(t.name));
 const fn=new Set([...ddl.matchAll(/CREATE(?: OR REPLACE)? FUNCTION\s+(?:billing\.)?([a-z_][a-z0-9_]*)/g)].map(m=>m[1]));
 const sequences=catalog.sequences.filter(s=>s.schema===schema&&tables.some(t=>t.columns.some(c=>typeof c.default==='string'&&c.default.includes(String(s.name)))));
 return {tables,functions:catalog.functions.filter(f=>f.schema===schema&&fn.has(String(f.name))),sequences};
};
export function componentMigrations(component:Component,schema:string):readonly Migration[]{
 const baseline=expected(component),sourceSchema=component==='billing'?'billing':'inventory';
 const text=source[component];
 const statements=component==='control'?controlSchema: [component==='billing'&&schema!=='billing'?text.replace(/\bbilling(?=\.|;)/g,schema):text];
 const first:Migration={component,version:1,checksum:createHash('sha256').update(text).update('\0').update(JSON.stringify(baseline)).digest('hex'),statements,baseline:{catalog:baseline,sourceSchema,tables:[...new Set([...text.matchAll(/CREATE TABLE IF NOT EXISTS\s+(?:billing\.)?([a-z_][a-z0-9_]*)/g)].map(m=>m[1]))]}};
 return [first,...(increments[component]??[]).map(step=>{const text=read(step.file);return {component,version:step.version,checksum:createHash('sha256').update(text).digest('hex'),statements:[component==='billing'&&schema!=='billing'?text.replace(/\bbilling(?=\.|;)/g,schema):text]};})];
}
