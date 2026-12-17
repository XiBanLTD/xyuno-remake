import type { ModerationNodeSnapshot, ModerationProviderCall } from "../../business/ports/moderation-monitor.js";
import type { Database } from "../database.js";

export type ProviderSample = ModerationProviderCall & {id: string; occurred_at: string};
const calls = "business_archive.moderation_provider_calls";
const charges = "business_archive.moderation_provider_charges";
const nodes = "business_archive.moderation_monitor_nodes";

export class PgModerationMonitor {
  constructor(private readonly db: Database) {}

  async save(node: string, snapshot: ModerationNodeSnapshot, events: ProviderSample[]) {
    await this.db.transaction(async client => {
      await client.query(`INSERT INTO ${nodes}(node_id,sampled_at,metrics)
        VALUES($1,clock_timestamp(),$2) ON CONFLICT(node_id)
        DO UPDATE SET sampled_at=excluded.sampled_at,metrics=excluded.metrics`, [node,snapshot]);
      if (events.length) await client.query(`INSERT INTO ${calls}
        SELECT e.id,$1,e.occurred_at,e.account_id,e.region,e.service_code,e.action,e.lane,e.data_id,
          e.request_id,e.task_id,e.duration_ms,e.failure_reason
        FROM jsonb_to_recordset($2::jsonb) AS e(id uuid,occurred_at timestamptz,account_id text,region text,
          service_code text,action text,lane text,data_id text,request_id text,task_id text,
          duration_ms double precision,failure_reason text) ON CONFLICT(id) DO NOTHING`, [node,JSON.stringify(events)]);
    });
  }

  async expire() {
    await this.db.transaction(async client => {
      await client.query(`DELETE FROM ${nodes} WHERE sampled_at < clock_timestamp()-interval '1 day'`);
      await client.query(`DELETE FROM ${calls} WHERE occurred_at < clock_timestamp()-interval '30 days'`);
    });
  }

  async read(providerDays:1|7|30 = 1) {
    return this.db.transaction(async client => {
      const {rows:[window]} = await client.query(`SELECT now() sampled_at, now()-($1::int*interval '1 day') provider_from`,[providerDays]);
      const {rows:nodeRows} = await client.query(`WITH waits AS (
        SELECT a.application_name node_id,count(*)::integer waiting,
          max(extract(epoch FROM (clock_timestamp()-l.waitstart))*1000)::float8 longest_ms
        FROM pg_stat_activity a JOIN pg_locks l USING(pid)
        WHERE a.datname=current_database() AND NOT l.granted GROUP BY a.application_name
      ) SELECT n.*, n.sampled_at < now()-interval '45 seconds' stale,
        coalesce(w.waiting,0) lock_waiting,w.longest_ms lock_wait_max_ms
        FROM ${nodes} n LEFT JOIN waits w USING(node_id) ORDER BY n.node_id`);
      const {rows:[queue]} = await client.query(`SELECT count(*)::integer depth,
          greatest(0,extract(epoch FROM (clock_timestamp()-min(created_at))))::float8 oldest_seconds
        FROM business_archive.frozen_moderation_jobs WHERE state IN ('pending','claimed','recorded')`);
      if (!queue.depth) queue.oldest_seconds = null;
      const {rows:providers} = await client.query(`WITH observed AS (
        SELECT * FROM ${calls} WHERE occurred_at >= $1 AND occurred_at < $2
      ) SELECT c.account_id,c.region,c.service_code,count(*)::integer calls,
        count(*) FILTER(WHERE c.action <> 'MultiModalGuardAsyncResult')::integer submissions,
        count(*) FILTER(WHERE c.action = 'MultiModalGuardAsyncResult')::integer polls,
        count(*) FILTER(WHERE c.failure_reason IS NOT NULL)::integer errors,
        percentile_disc(.95) WITHIN GROUP (ORDER BY c.duration_ms) p95_ms,
        count(DISTINCT a.id)::integer linked_detections
      FROM observed c LEFT JOIN LATERAL (
        SELECT min(id) FILTER (WHERE detected) AS id FROM (
          SELECT id,raw->>'status'='detected' AS detected
          FROM business_archive.security_audit_records
          WHERE raw->>'provider'='aliyun_green' AND raw->>'provider_region'=c.region
            AND provider_account_id=c.account_id AND service_code=c.service_code AND detection_request_id=c.request_id
            AND raw->>'provider_request_id'=c.request_id AND raw->>'source' IS DISTINCT FROM 'provider_history'
            AND reconciled_to IS NULL
          LIMIT 2
        ) candidates HAVING count(*)=1
      ) a ON true GROUP BY c.account_id,c.region,c.service_code
      ORDER BY c.account_id,c.region,c.service_code`, [window.provider_from,window.sampled_at]);
      const {rows:duplicates} = await client.query(`WITH repeated AS (
        SELECT account_id,region,service_code,action,data_id,count(*)::integer calls,
          count(DISTINCT request_id)::integer request_ids,min(occurred_at) first_at,max(occurred_at) last_at
        FROM ${calls} WHERE occurred_at >= $1 AND occurred_at < $2 AND data_id IS NOT NULL
          AND action <> 'MultiModalGuardAsyncResult'
        GROUP BY account_id,region,service_code,action,data_id HAVING count(*)>1
        ORDER BY max(occurred_at) DESC,account_id,region,service_code,action,data_id LIMIT 51
      ) SELECT r.*, ARRAY(SELECT DISTINCT c.request_id FROM ${calls} c
        WHERE c.occurred_at >= $1 AND c.occurred_at < $2 AND c.account_id=r.account_id AND c.region=r.region
          AND c.service_code=r.service_code AND c.action=r.action AND c.data_id=r.data_id AND c.request_id IS NOT NULL
        ORDER BY c.request_id LIMIT 20) provider_request_ids FROM repeated r`, [window.provider_from,window.sampled_at]);
      const {rows:billing} = await client.query(`SELECT ch.account_id,ch.region,ch.service_code,ch.currency,
        count(DISTINCT ch.request_id)::integer billed_calls, count(*)::integer charge_lines,
        sum(ch.amount)::text total_cost,round(sum(ch.amount)/count(DISTINCT ch.request_id),9)::text unit_cost,
        count(DISTINCT ch.request_id) FILTER (WHERE EXISTS (
          SELECT 1 FROM ${calls} c WHERE c.occurred_at >= $1 AND c.occurred_at < $2 AND c.account_id=ch.account_id
            AND c.region=ch.region AND c.service_code=ch.service_code AND c.request_id=ch.request_id
        ))::integer linked_calls
        FROM ${charges} ch WHERE ch.billed_at >= $1 AND ch.billed_at < $2
        GROUP BY ch.account_id,ch.region,ch.service_code,ch.currency
        ORDER BY ch.account_id,ch.region,ch.service_code,ch.currency`,[window.provider_from,window.sampled_at]);
      const {rows:chargeAnomalies} = await client.query(`WITH repeated AS (
        SELECT ch.account_id,ch.region,ch.service_code,ch.request_id,ch.currency,
          count(*)::integer charge_lines,sum(ch.amount)::text total_cost,
          (array_agg(jsonb_build_object('statement_id',ch.statement_id,'line_id',ch.line_id,'amount',ch.amount::text)
            ORDER BY ch.billed_at,ch.statement_id,ch.line_id))[1:20] lines
        FROM ${charges} ch WHERE ch.billed_at >= $1 AND ch.billed_at < $2
        GROUP BY ch.account_id,ch.region,ch.service_code,ch.request_id,ch.currency HAVING count(*)>1
      ) SELECT * FROM repeated ORDER BY charge_lines DESC,account_id,region,service_code,request_id,currency LIMIT 51`,
        [window.provider_from,window.sampled_at]);
      const {rows:repeatCharges} = await client.query(`SELECT c.account_id,c.region,c.service_code,c.data_id,ch.currency,
        count(DISTINCT c.request_id)::integer billed_calls,sum(ch.amount)::text total_cost,
        (array_agg(jsonb_build_object('request_id',c.request_id,'statement_id',ch.statement_id,'line_id',ch.line_id,
          'amount',ch.amount::text) ORDER BY ch.billed_at,ch.statement_id,ch.line_id))[1:20] lines
        FROM (SELECT DISTINCT account_id,region,service_code,data_id,request_id FROM ${calls}
          WHERE occurred_at >= $1 AND occurred_at < $2 AND data_id IS NOT NULL AND request_id IS NOT NULL
            AND action <> 'MultiModalGuardAsyncResult') c JOIN ${charges} ch USING(account_id,region,service_code,request_id)
        WHERE ch.billed_at >= $1 AND ch.billed_at < $2
        GROUP BY c.account_id,c.region,c.service_code,c.data_id,ch.currency HAVING count(DISTINCT c.request_id)>1
        ORDER BY billed_calls DESC,c.account_id,c.region,c.service_code,c.data_id,ch.currency LIMIT 51`,
        [window.provider_from,window.sampled_at]);
      return {...window,nodes:nodeRows,queue,providers,billing,duplicates:duplicates.slice(0,50),
        charge_anomalies:chargeAnomalies.slice(0,50),repeat_charges:repeatCharges.slice(0,50),
        more_anomalies:[duplicates,chargeAnomalies,repeatCharges].some(rows=>rows.length>50)};
    },{readOnlySnapshot:true});
  }
}
