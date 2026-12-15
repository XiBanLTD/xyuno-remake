import type { Pool } from "pg";
import type { ModelDeliveryStore, ModelNode, Receipt } from "../ports/model-delivery.js";

// Only the newest full snapshot is retrievable, including after a grant is removed.
const latest = `SELECT event_id FROM platform_model_outbox
  WHERE tenant_id=$1 AND node_id=$2 ORDER BY sequence DESC LIMIT 1`;

export class PgModelDelivery implements ModelDeliveryStore {
  constructor(private readonly pool: Pool) {}

  async latest({tenant_id, node_id}: ModelNode) {
    const result = await this.pool.query(`SELECT event_id, sequence::text AS sequence, digest, emergency
      FROM platform_model_outbox WHERE event_id=(${latest})`, [tenant_id, node_id]);
    return result.rows[0] ?? null;
  }

  async snapshot({tenant_id, node_id}: ModelNode, id: string) {
    const result = await this.pool.query(`SELECT payload FROM platform_model_outbox
      WHERE event_id=$3 AND event_id=(${latest})`, [tenant_id, node_id, id]);
    return result.rows[0]?.payload ?? null;
  }


  async acknowledge({tenant_id, node_id}: ModelNode, r: Receipt) {
    const result = await this.pool.query(`UPDATE platform_model_outbox
      SET sent_at=COALESCE(sent_at,now()), acknowledged_at=COALESCE(acknowledged_at,now()),
      lease_expires_at=GREATEST(lease_expires_at,clock_timestamp()+interval '30 seconds'),failure_code=NULL
      WHERE event_id=(${latest}) AND event_id=$3 AND sequence::text=$4 AND digest=$5
      RETURNING lease_expires_at`, [tenant_id,node_id,r.event_id,r.sequence,r.digest]);
    return result.rows[0]?.lease_expires_at.toISOString() ?? null;
  }

  async failure({tenant_id,node_id}: ModelNode,r: Receipt,code: string) {
    const result = await this.pool.query(`UPDATE platform_model_outbox
      SET failure_code=$6,lease_expires_at=CASE WHEN lease_expires_at IS NULL THEN NULL
        ELSE LEAST(lease_expires_at,clock_timestamp()) END
      WHERE event_id=(${latest}) AND event_id=$3 AND sequence::text=$4 AND digest=$5`,
      [tenant_id,node_id,r.event_id,r.sequence,r.digest,code]);
    return result.rowCount === 1;
  }
}
