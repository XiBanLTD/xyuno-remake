import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { Database } from '../database.js';

const migrationFiles = [
    '0001-case-files.sql',
    '0002-workflows.sql',
    '0003-required-review-orders.sql',
    '0004-support-review-orders.sql',
    '0005-credit-grant-orders.sql',
    '0006-case-client-nodes.sql',
    '0007-round-robin-assignment.sql',
    '0008-client-accounts.sql',
    '0009-client-account-data.sql',
    '0010-drop-case-client-nodes.sql',
    '0011-client-account-fields.sql',
    '0012-withdraw-round-robin-assignment.sql',
    '0013-ingest-settings.sql',
    '0014-ingest-metrics.sql',
    '0015-account-discovery.sql',
    '0016-node-ingest-checkpoints.sql',
    '0017-security-audit.sql',
    '0018-security-audit-window-target.sql',
    '0019-security-audit-schedule.sql',
    '0020-content-verifications.sql',
    '0021-risk-reviews.sql',
    '0022-moderation-requests.sql',
    '0023-moderation-request-bindings.sql',
    '0024-review-ai-evidence.sql',
    '0025-generation-result-notifications.sql',
    '0026-guardrail-policies.sql',
    '0027-audit-provider-reconciliation.sql',
    '0028-frozen-work-moderation.sql',
    '0029-moderation-metrics.sql',
    '0030-moderation-operations.sql',
    '0031-provider-quota.sql',
    '0032-moderation-monitor.sql',
    '0033-late-audit-links.sql',
    '0034-work-order-notice-reads.sql',
    '0035-alert-subscriptions.sql',
    '0036-frozen-moderation-case-index.sql',
    '0037-restricted-review-index.sql',
    '0038-audit-retention-indexes.sql',
    '0039-audit-dashboard-index.sql',
    '0040-metric-rollup-retention.sql',
    '0041-risk-review-audit-record-index.sql',
    '0042-audit-retention-settings.sql',
    '0043-audit-raw-object.sql',
    '0044-audit-dashboard-time-backfill.sql',
    '0045-audit-dashboard-rollup.sql',
    '0046-audit-autovacuum.sql',
    '0047-audit-dashboard-user-days.sql',
    '0048-audit-revision-link-evidence.sql',
    '0049-audit-user-rollup.sql',
    '0050-payment-review-orders.sql',
    '0051-notice-grant-orders.sql',
    '0052-creator-settlement-orders.sql',
];
migrationFiles.forEach((name, i) => {
    if (Number(/^(\d{4})-/.exec(name)?.[1]) !== i + 1) throw Error(`Business case migration ${name} prefix does not match version ${i + 1}`);
});
const migrations = migrationFiles.map(name => {
    const source=readFileSync(new URL('../../../backend/migrations/business/'+name,import.meta.url),'utf8');
    return {source,checksum:createHash('sha256').update(source).digest('hex')};
});
const list = 'SELECT version,checksum FROM business_archive.migrations ORDER BY version';

function check(rows: {version: number; checksum: string}[], partial=false) {
    if ((!partial && rows.length!==migrations.length) || rows.some((r,i)=>r.version!==i+1 || r.checksum!==migrations[i]?.checksum))
        throw Error('Business case schema version or checksum mismatch; run the business migration');
}
export async function assertCaseSchema(db: Database) {
    check((await db.query<{version: number; checksum: string}>(list)).rows);
}
export function migrateCaseSchema(db: Database) {
    return db.transaction(async client => {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('xyuno:business-case-migrations',0))");
        await client.query('CREATE SCHEMA IF NOT EXISTS business_archive');
        await client.query('CREATE TABLE IF NOT EXISTS business_archive.migrations(version integer PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
        const current = await client.query(list);
        check(current.rows,true);
        for(let i=current.rows.length;i<migrations.length;i++){
            await client.query(migrations[i].source);
            await client.query('INSERT INTO business_archive.migrations(version,checksum) VALUES($1,$2)',[i+1,migrations[i].checksum]);
        }
    });
}

export function checkCaseRollback(db:Database) {
    return db.transaction(async client=>{
        check((await client.query(list)).rows);
        const {rows:[counts]}=await client.query<{pending:number}>(`SELECT ((SELECT count(*) FROM business_archive.case_decisions WHERE state IN ('sending','unknown')) +
            (SELECT count(*) FROM business_archive.work_orders WHERE state IN ('executing','unknown')))::integer AS pending`);
        if(counts.pending) throw Error(`Rollback blocked: ${counts.pending} Business case decision(s) without a confirmed result`);
        return counts;
    },{readOnlySnapshot:true});
}
