import type {Database} from '../database.js';
import type {GenerationNotificationExchange, GenerationResultNotice} from '../../shared/generation-notifications.js';

export function pgGenerationNotifications(db: Database): GenerationNotificationExchange {
    return (tenant, node, {ids, acknowledge}) => db.transaction(async client => {
        if (acknowledge.length) {
            await client.query(`INSERT INTO business_archive.generation_result_receipts(event_id,node_id)
                SELECT event_id,$2 FROM business_archive.generation_result_outbox
                WHERE tenant_id=$1 AND case_id=ANY($3::text[]) AND event_id=ANY($4::uuid[])
                ON CONFLICT DO NOTHING`, [tenant, node, ids, acknowledge]);
        }
        const {rows: items} = await client.query<GenerationResultNotice>(`SELECT o.event_id,o.case_id,o.attempt_id,o.order_revision
            FROM business_archive.generation_result_outbox o
            WHERE o.tenant_id=$1 AND o.case_id=ANY($3::text[]) AND NOT EXISTS (
                SELECT 1 FROM business_archive.generation_result_receipts r WHERE r.event_id=o.event_id AND r.node_id=$2
            ) ORDER BY o.recorded_at,o.order_revision,o.event_id LIMIT 100`, [tenant, node, ids]);
        return {items};
    });
}
