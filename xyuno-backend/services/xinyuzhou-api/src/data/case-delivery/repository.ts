import {eq} from 'drizzle-orm';
import {caseSettings as settings} from '../schema/case-delivery.js';
import {withOrm} from '../orm.js';
import type { Database } from '../database.js';
import type { CaseArchiveEvent } from '../../shared/case-archive.js';
import type { CaseDeliveryRepository } from '../../business/ports/case-delivery.js';

const eventColumns = `'case:' || o.version::text AS event_id, o.operation, o.version::text, o.domain, o.case_id,
    o.attempt_id, o.status, o.outcome, o.recorded_at,
    CASE WHEN o.status='exposure_observed' THEN '{}'::jsonb ELSE s.evidence END AS evidence,s.account_id,s.tenant_id,s.submitted_at`;
type ClaimedRow = CaseArchiveEvent & {lease_generation: string};

export class PgCaseDelivery implements CaseDeliveryRepository {
    constructor(private readonly db: Database) {}
    async observeExposure(publication:{id:string;revision:number}|null,generatedIds:string[]) {
        await this.db.query(`WITH publication AS (
            SELECT r.id FROM shared_works p JOIN product_reviews r ON r.publication_id=p.id AND r.account_id=p.account_id
            WHERE p.id=$1 AND p.revision=$2 AND p.visibility IN ('public','unlisted') AND p.moderation_status='approved'
              AND r.status='approved' AND r.decided_at=p.published_at
              AND r.snapshot->>'name'=p.name AND r.snapshot->>'kind'=p.kind AND r.snapshot->'content'=p.content
        ), witnessed AS (
            SELECT min(id) id FROM publication HAVING count(*)=1
            UNION ALL SELECT id FROM generation_reviews WHERE id=ANY($3::text[]) AND status='approved'
        )
        INSERT INTO case_archive_outbox(domain,case_id,attempt_id,status,outcome)
        SELECT 'review',s.case_id,s.attempt_id,'exposure_observed','{"evidence":"client_http_response"}'::jsonb
        FROM witnessed w JOIN case_archive_submissions s ON s.domain='review' AND s.case_id=w.id AND s.attempt_id=w.id
        ON CONFLICT DO NOTHING`,[publication?.id??null,publication?.revision??null,generatedIds]);
    }
    async enabled() {
        const rows = await withOrm(this.db,orm=>orm.select({enabled:settings.enabled}).from(settings).where(eq(settings.singleton,true)));
        if (!rows[0]) throw Error('Case archive configuration missing');
        return rows[0].enabled;
    }
    async pending(operation: string) {
        const {rows} = await this.db.query<CaseArchiveEvent>(`SELECT ${eventColumns}
            FROM case_archive_outbox o JOIN case_archive_submissions s USING(domain,case_id,attempt_id)
            WHERE o.operation=$1 AND o.acknowledged_at IS NULL ORDER BY o.version`,[operation]);
        return rows;
    }
    async claim(limit = 8) {
        const {rows} = await this.db.query<ClaimedRow>(`WITH pending AS (
            SELECT version FROM case_archive_outbox WHERE acknowledged_at IS NULL AND retry_after<=statement_timestamp()
            ORDER BY retry_after,version LIMIT $1 FOR UPDATE SKIP LOCKED
        ), claimed AS (
            UPDATE case_archive_outbox o SET retry_after=clock_timestamp()+interval '30 seconds',
                lease_generation=o.lease_generation+1
            FROM pending WHERE o.version=pending.version RETURNING o.*
        ) SELECT ${eventColumns}, o.lease_generation::text FROM claimed o JOIN case_archive_submissions s
          USING(domain,case_id,attempt_id) ORDER BY o.version`,[limit]);
        return rows.map(({lease_generation, ...event}) => ({event, generation: lease_generation}));
    }
    async claimForConfirmation(version: string) {
        // The original request may reconcile even a blocked event or one the background relay is sending.
        const {rows: [claimed]} = await this.db.query<ClaimedRow>(`WITH claimed AS (
            UPDATE case_archive_outbox SET retry_after=clock_timestamp()+interval '30 seconds',
                lease_generation=lease_generation+1 WHERE version=$1 AND acknowledged_at IS NULL RETURNING *
        ) SELECT ${eventColumns}, o.lease_generation::text FROM claimed o JOIN case_archive_submissions s
            USING(domain,case_id,attempt_id)`, [version]);
        if (claimed) {
            const {lease_generation, ...event} = claimed;
            return {event, generation: lease_generation};
        }
    }
    private finish(version: string, generation: string, result: 'blocked' | 'acknowledged') {
        return this.db.transaction(async client => {
            // Check expiry after locking so time spent waiting on the row counts against the lease.
            await client.query('SELECT version FROM case_archive_outbox WHERE version=$1 FOR UPDATE', [version]);
            const {rowCount} = await client.query(`UPDATE case_archive_outbox SET
                retry_after=CASE WHEN $3='blocked' THEN 'infinity'::timestamptz ELSE retry_after END,
                acknowledged_at=CASE WHEN $3='acknowledged' THEN clock_timestamp() ELSE acknowledged_at END
                WHERE version=$1 AND lease_generation=$2 AND acknowledged_at IS NULL
                    AND retry_after<'infinity'::timestamptz AND retry_after>clock_timestamp()`, [version, generation, result]);
            return rowCount === 1;
        });
    }
    block(version: string, generation: string) {
        return this.finish(version, generation, 'blocked');
    }
    acknowledge(version: string, generation: string) {
        return this.finish(version, generation, 'acknowledged');
    }
}
