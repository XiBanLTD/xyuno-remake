import type { Database } from "../database.js";
import type { AuditPeriod } from "../../business/ports/security-audit.js";
import type { AlertStatus, AlertSubscription, ModerationAlert, ModerationOperationsStore, ReviewQualityRow } from "../../business/ports/moderation-operations.js";
const subscriptions="business_archive.moderation_alert_subscriptions";

const table="business_archive.moderation_alerts";
const columns="id,tenant_id,kind,level,status,revision,count,first_at::text,last_at::text,claimed_by,closed_at::text,risk_review_id";
export class PgModerationOperations implements ModerationOperationsStore {
  constructor(private readonly db:Database){}
  async subscription(admin:string) {
    return (await this.db.query<AlertSubscription>(`SELECT kinds,levels,seen_at::text FROM ${subscriptions} WHERE admin_id=$1`,[admin])).rows[0];
  }
  async saveSubscription(admin:string,kinds:string[],levels:string[]) {
    await this.db.query(`INSERT INTO ${subscriptions}(admin_id,kinds,levels) VALUES($1,$2,$3)
      ON CONFLICT(admin_id) DO UPDATE SET kinds=excluded.kinds,levels=excluded.levels,updated_at=clock_timestamp()`,[admin,kinds,levels]);
  }
  async alertNotices(tenant:string|null,subscription:AlertSubscription,limit:number) {
    const where=`($1::text IS NULL OR tenant_id=$1) AND kind=ANY($2::text[]) AND level=ANY($3::text[]) AND status<>'closed'`;
    const args=[tenant,subscription.kinds,subscription.levels,subscription.seen_at];
    // Order by the timestamp column, not the last_at::text output column of the same name,
    // so the order is chronological and can use an index.
    const items=(await this.db.query<ModerationAlert & {read:boolean}>(`SELECT ${columns},($4::timestamptz IS NOT NULL AND last_at<=$4::timestamptz) AS read
      FROM ${table} WHERE ${where} ORDER BY ${table}.last_at DESC,id DESC LIMIT $5`,[...args,limit])).rows;
    const {rows:[count]}=await this.db.query<{n:number}>(`SELECT count(*)::int AS n FROM ${table}
      WHERE ${where} AND ($4::timestamptz IS NULL OR last_at>$4::timestamptz)`,args);
    return {items,unread_count:count!.n};
  }
  async markAlertsSeen(admin:string,before:string,defaults:AlertSubscription) {
    await this.db.query(`INSERT INTO ${subscriptions}(admin_id,kinds,levels,seen_at) VALUES($1,$2,$3,$4)
      ON CONFLICT(admin_id) DO UPDATE SET seen_at=greatest(${subscriptions}.seen_at,excluded.seen_at)`,[admin,defaults.kinds,defaults.levels,before]);
  }
  async alert(id:string,tenant:string|null) {
    return (await this.db.query<ModerationAlert>(`SELECT ${columns} FROM ${table}
      WHERE id=$1::uuid AND ($2::text IS NULL OR tenant_id=$2)`,[id,tenant])).rows[0];
  }
  async alerts(tenant:string|null,status:AlertStatus|null,limit:number,offset:number) {
    return (await this.db.query<ModerationAlert>(`SELECT ${columns} FROM ${table}
      WHERE ($1::text IS NULL OR tenant_id=$1) AND ($2::text IS NULL OR status=$2)
      ORDER BY ${table}.last_at DESC,id DESC LIMIT $3 OFFSET $4`,[tenant,status,limit,offset])).rows;
  }
  async changeAlert(id:string,tenant:string|null,rev:number,actor:string,action:"claim"|"close",reason:string|null) {
    const assignments=action==="claim"
      ? "status='claimed',claimed_by=$4"
      : "status='closed',closed_by=$4,reason=$5,closed_at=clock_timestamp()";
    return (await this.db.query<ModerationAlert>(`UPDATE ${table} SET ${assignments},revision=revision+1
      WHERE id=$1::uuid AND ($2::text IS NULL OR tenant_id=$2) AND revision=$3
      AND ${action==="claim"?"status='open'":"status='claimed' AND claimed_by=$4"}
      RETURNING ${columns}`,action==="claim"?[id,tenant,rev,actor]:[id,tenant,rev,actor,reason])).rows[0];
  }
  async scanOutages(windowMinutes:number,minimum:number,spanSeconds:number) {
    await this.db.query(`WITH observations AS (
      SELECT tenant_id,raw->>'policy_ref' policy_ref,raw->>'model_id' model_id,raw->>'direction' direction,
        date_bin(make_interval(mins=>$1),request_time,'2000-01-01'::timestamptz) AS bucket,request_time,
        COALESCE(raw->>'request_id',id) request_key
      FROM business_archive.security_audit_records
      WHERE tenant_id IS NOT NULL AND reconciled_to IS NULL
        AND (raw->>'mode'='enforce' OR raw->>'failure_reason'='moderation_peer_unavailable')
        AND raw->>'source'='realtime_guardrail' AND raw->>'moderation_disposition'='unconfirmed'
        AND raw->>'failure_reason' IN ('moderation_timeout','moderation_transport_failed','moderation_upstream_failed',
          'moderation_rate_limited','moderation_not_configured','moderation_permission_denied','policy_unavailable',
          'business_moderation_unavailable','inference_moderation_unavailable','moderation_peer_unavailable','moderation_invalid_response')
        AND request_time >= clock_timestamp()-make_interval(mins=>2*$1)
    )
    INSERT INTO ${table} AS current_alert(tenant_id,kind,object_key,level,count,first_at,last_at)
      SELECT tenant_id,'guardrail_unavailable',jsonb_build_array(policy_ref,model_id,direction,bucket)::text,'R3',
        count(DISTINCT request_key)::integer,min(request_time),max(request_time)
      FROM observations GROUP BY tenant_id,policy_ref,model_id,direction,bucket
      HAVING count(DISTINCT request_key)>=$2 AND EXTRACT(epoch FROM max(request_time)-min(request_time))>=$3
    ON CONFLICT(tenant_id,kind,object_key) DO UPDATE SET count=greatest(current_alert.count,excluded.count),
      first_at=least(current_alert.first_at,excluded.first_at),last_at=greatest(current_alert.last_at,excluded.last_at)`,
      [windowMinutes,minimum,spanSeconds]);
  }
  async quality(tenant:string|null,period:AuditPeriod) {
    return (await this.db.query<ReviewQualityRow>(`WITH ordinary AS (
      SELECT o.*, f.status AS case_status, decision.decided_time,
        (SELECT CASE WHEN bool_or(r.ai_evidence#>>'{routing,level}'='R4') THEN 'restricted'
                       WHEN bool_or(r.ai_evidence#>>'{routing,review}'='priority') THEN 'priority'
                       WHEN bool_or(r.ai_evidence#>>'{routing,review}'='focused') THEN 'focused' ELSE 'standard' END
          FROM business_archive.received_events r WHERE r.domain=o.domain AND r.case_id=o.case_id AND r.attempt_id=o.attempt_id
            AND r.ai_evidence ? 'routing' AND (r.ai_evidence->>'recorded_at')::timestamptz<=COALESCE(decision.decided_time,clock_timestamp())) queue
      FROM business_archive.work_orders o JOIN business_archive.case_files f USING(domain,case_id,attempt_id)
      LEFT JOIN LATERAL (SELECT (e->>'at')::timestamptz AS decided_time
        FROM jsonb_array_elements(o.history) WITH ORDINALITY h(e,n) WHERE e->>'event'='decide'
        ORDER BY n DESC LIMIT 1) decision ON true
      WHERE o.domain='review' AND ($1::text IS NULL OR o.tenant_id=$1)
    ), cases AS (
      SELECT queue,created_at,decided_time,
        case_status='pending' AND state IN ('unconfigured','available','assigned','executing','unknown','failed','insufficient') AS pending,
        state='completed' AND decided_time >= $2 AND decided_time < $3 AS reviewed,
        CASE WHEN queue='priority' THEN conclusion='rejected'
          WHEN queue='standard' AND EXISTS(
            SELECT 1 FROM business_archive.received_events e WHERE e.domain='review' AND e.case_id=ordinary.case_id AND e.attempt_id=ordinary.attempt_id
              AND e.ai_evidence#>>'{routing,review}'='standard'
              AND (e.ai_evidence->>'recorded_at')::timestamptz<=ordinary.decided_time) THEN conclusion='approved' END AS agrees,
        false AS appeal_reverse,false AS risk_confirmed,conclusion='approved' AS approved,conclusion='rejected' AS rejected
      FROM ordinary WHERE queue<>'restricted'
      UNION ALL
      SELECT 'restricted',r.created_at,r.decided_at,r.state='pending',r.decided_at >= $2 AND r.decided_at < $3,
        CASE WHEN r.state<>'pending' THEN r.state='confirmed' END,
        (SELECT h.prior_decision->>'state'<>r.state FROM business_archive.risk_review_appeals h
          WHERE h.review_id=r.id ORDER BY h.linked_at DESC LIMIT 1),r.state='confirmed',false,false
      FROM business_archive.risk_reviews r WHERE ($1::text IS NULL OR r.tenant_id=$1)
    ), queues(queue) AS (VALUES('standard'),('focused'),('priority'),('restricted'))
    SELECT q.queue,
      count(*) FILTER(WHERE c.pending)::integer pending,count(*) FILTER(WHERE c.reviewed)::integer reviewed,
      count(*) FILTER(WHERE c.reviewed AND c.risk_confirmed)::integer confirmed,
      count(*) FILTER(WHERE c.reviewed AND c.agrees)::integer agreed,
      count(*) FILTER(WHERE c.reviewed AND c.approved)::integer approved,
      count(*) FILTER(WHERE c.reviewed AND c.rejected)::integer rejected,
      count(*) FILTER(WHERE c.reviewed AND c.agrees=false)::integer overturned,
      count(*) FILTER(WHERE c.reviewed AND c.appeal_reverse)::integer appeal_reversals,
      count(*) FILTER(WHERE c.reviewed AND c.agrees IS NOT NULL)::integer comparisons,
      max(EXTRACT(epoch FROM clock_timestamp()-c.created_at)) FILTER(WHERE c.pending)::float8 oldest_pending_seconds,
      percentile_cont(.95) WITHIN GROUP(ORDER BY EXTRACT(epoch FROM c.decided_time-c.created_at)::float8)
        FILTER(WHERE c.reviewed) review_p95_seconds
    FROM queues q LEFT JOIN cases c USING(queue) GROUP BY q.queue
    ORDER BY array_position(ARRAY['standard','focused','priority','restricted'],q.queue)`,
    [tenant,period.start_at,period.end_at])).rows;
  }
  async samples(tenant:string|null,period:AuditPeriod) {
    return (await this.db.query<{sampled:number;found:number}>(`SELECT count(*)::integer sampled,
       count(*) FILTER(WHERE s.evidence_id='confirmed')::integer found FROM business_archive.moderation_outcome_evidence s
       WHERE s.kind='spotcheck' AND ($1::text IS NULL OR s.tenant_id=$1) AND s.occurred_at >= $2 AND s.occurred_at < $3`,
    [tenant,period.start_at,period.end_at])).rows[0];
  }
  spotcheck(tenant:string|null,actor:string,id:string,attempt:string,conclusion:"cleared"|"confirmed") {
    return this.db.transaction(async c=>{
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["spotcheck:"+JSON.stringify([id,attempt])]);
      const row=(await c.query<{tenant_id:string}>(`SELECT f.tenant_id FROM business_archive.case_files f
        WHERE f.domain='review' AND f.case_id=$2 AND f.attempt_id=$3 AND f.status='approved'
          AND f.evidence->>'requested_visibility'='public' AND ($1::text IS NULL OR f.tenant_id=$1)
          AND EXISTS (SELECT 1 FROM business_archive.received_events r WHERE r.domain='review'
            AND r.case_id=f.case_id AND r.attempt_id=f.attempt_id AND r.ai_evidence#>>'{routing,coverage}'='complete'
            AND r.ai_evidence#>>'{routing,level}' IN ('R0','R1'))
          AND NOT EXISTS (SELECT 1 FROM business_archive.received_events r WHERE r.domain='review'
            AND r.case_id=f.case_id AND r.attempt_id=f.attempt_id AND r.ai_evidence#>>'{routing,level}' IN ('R2','R3','R4'))`,
        [tenant,id,attempt])).rows[0];
      if(!row) return false;
      const prior=(await c.query<{evidence_id:string}>(`SELECT evidence_id FROM business_archive.moderation_outcome_evidence
        WHERE tenant_id=$1 AND case_id=$2 AND attempt_id=$3 AND kind='spotcheck'`,[row.tenant_id,id,attempt])).rows[0];
      if(prior) return prior.evidence_id===conclusion;
      await c.query(`INSERT INTO business_archive.moderation_outcome_evidence VALUES($1,$2,$3,'spotcheck',clock_timestamp(),$4)`,
        [row.tenant_id,id,attempt,conclusion]);
      if(conclusion==="confirmed") await c.query(`INSERT INTO business_archive.moderation_outcome_evidence
        VALUES($1,$2,$3,'confirmed_violation',clock_timestamp(),'spotcheck') ON CONFLICT DO NOTHING`,[row.tenant_id,id,attempt]);
      await c.query(`INSERT INTO business_archive.moderation_audit_access(actor_id,tenant_id,access_kind,target,row_count)
        VALUES($1,$2,'spotcheck',$3,1)`,[actor,row.tenant_id,JSON.stringify([id,attempt])]);
      return true;
    });
  }
}
