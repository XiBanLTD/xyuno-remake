import {and,eq,isNull,sql} from 'drizzle-orm';
import {caseOutbox as outbox,caseSettings as settings} from '../schema/case-delivery.js';
import {withOrm} from '../orm.js';
import type { Database } from '../database.js';
import type { CaseArchiveEvent } from '../../shared/case-archive.js';
import type { CaseDeliveryRepository } from '../../business/ports/case-delivery.js';

const eventColumns = `'case:' || o.version::text AS event_id, o.operation, o.version::text, o.domain, o.case_id,
    o.attempt_id, o.status, o.outcome, o.recorded_at, s.evidence, s.account_id,s.tenant_id,s.submitted_at`;

export class PgCaseDelivery implements CaseDeliveryRepository {
    constructor(private readonly db: Database) {}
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
    async claim() {
        const {rows} = await this.db.query<CaseArchiveEvent>(`WITH pending AS (
            SELECT version FROM case_archive_outbox WHERE acknowledged_at IS NULL AND retry_after<=now()
            ORDER BY retry_after,version LIMIT 8 FOR UPDATE SKIP LOCKED
        ), claimed AS (
            UPDATE case_archive_outbox o SET retry_after=now()+interval '30 seconds'
            FROM pending WHERE o.version=pending.version RETURNING o.*
        ) SELECT ${eventColumns} FROM claimed o JOIN case_archive_submissions s
          USING(domain,case_id,attempt_id) ORDER BY o.version`);
        return rows;
    }
    async block(version: string) {
        await withOrm(this.db,orm=>orm.update(outbox).set({retry_after:sql`'infinity'::timestamptz`})
            .where(and(eq(outbox.version,version),isNull(outbox.acknowledged_at))));
    }
    async acknowledge(version: string) {
        await withOrm(this.db,orm=>orm.update(outbox).set({acknowledged_at:sql`now()`}).where(and(eq(outbox.version,version),isNull(outbox.acknowledged_at))));
    }
}
