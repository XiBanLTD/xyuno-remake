import type {PoolClient} from 'pg';
import {auditResultEvidence} from '../../shared/security-audit-results.js';
import {PROJECTOR_VERSION,USER_ROLLUP_VERSION} from './dashboard-index.js';
import {cloud,input,linked,output,publication,risk} from './users-sql.js';
import {realtimeRiskEligibility,realtimeRiskUnit} from './user-risk-profile.js';
/**
 * The user part of an hour of the Rollup_Builder (PG9 design, 3.3): the pre-aggregation of the user audit (migration 0049), computed from the
 * rows of the hour in pg_temp.dashboard_rollup_rows (the visible, current projection rows of the hour, not queued) with the SQL fragments of
 * users.ts and user-risk-profile.ts, so a column means what the direct read of the audit table computes. The values are read back from
 * security_audit_records by id and revision: a record that changed after the projection rows were read is dropped, its change queues it and the
 * hour is not usable until it is projected again.
 */
const source=`FROM pg_temp.dashboard_rollup_rows t JOIN business_archive.security_audit_records r ON r.id=t.record_id AND r.dashboard_revision=t.revision`;
/** `risk_level IS DISTINCT FROM 'R4'` is the complement of this: a missing level is not R4. */
const r4=`coalesce(r.risk_level='R4',false)`;
const LABEL_BATCH=1000;
const INSERT_BATCH=5000;
const hourOf=(column:string)=>`to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
const counts=['record_count','risk_count','cloud_count','publication_count','rejected_count','input_count','output_count','unknown_count','realtime_count'];
interface LabelRecord{id:string;request_time:string;labels:string|null;scan_result:string|null;raw:Record<string,unknown>;risk_level:string|null;tenant_id:string;account_id:string;r4:boolean}
interface LabelTotal{tenant:string;account:string;r4:boolean;label:string;n:number;time:string;id:string;ord:number}

/** Replaces the user part of one hour; the marker row of the hour exists. The caller stores users_rollup_version. */
export async function buildUserHour(client:PoolClient,hour:string){
 for(const table of ['overview','hours','label_hours','unit_hours'])
  await client.query(`DELETE FROM business_archive.security_audit_user_${table} WHERE hour=$1::timestamptz`,[hour]);
 // level 'all': every visible record, for the superadmin; level 'tenant': the linked records per tenant.
 await client.query(
  `WITH x AS (SELECT ${r4} AS r4,(${linked}) AS linked,r.service_code,r.tenant_id,
     CASE WHEN ${publication} THEN COALESCE(r.raw->>'status','unknown') END AS pub_status,coalesce((${risk}),false) AS is_risk ${source})
   INSERT INTO business_archive.security_audit_user_overview(hour,level,tenant_id,r4,linked,service_code,pub_status,n,risk_n)
   SELECT $1::timestamptz,l.level,CASE WHEN l.level='tenant' THEN x.tenant_id END,x.r4,x.linked,x.service_code,x.pub_status,count(*)::integer,count(*) FILTER(WHERE x.is_risk)::integer
   FROM x CROSS JOIN (VALUES ('all'),('tenant')) AS l(level)
   WHERE l.level='all' OR x.linked
   GROUP BY l.level,CASE WHEN l.level='tenant' THEN x.tenant_id END,x.r4,x.linked,x.service_code,x.pub_status`,[hour]);
 await client.query(
  `INSERT INTO business_archive.security_audit_user_hours(hour,tenant_id,account_id,r4,${counts.join(',')},last_time)
   SELECT $1::timestamptz,r.tenant_id,r.account_id,${r4},count(*)::integer,count(*) FILTER(WHERE ${risk})::integer,
    count(*) FILTER(WHERE ${cloud})::integer,count(*) FILTER(WHERE ${publication})::integer,count(*) FILTER(WHERE ${publication} AND r.raw->>'status'='rejected')::integer,
    count(*) FILTER(WHERE ${input})::integer,count(*) FILTER(WHERE ${output})::integer,count(*) FILTER(WHERE ${cloud} AND NOT(${input}) AND NOT(${output}))::integer,
    count(*) FILTER(WHERE ${realtimeRiskEligibility})::integer,max(r.request_time)
   ${source} WHERE ${linked} GROUP BY r.tenant_id,r.account_id,${r4}`,[hour]);
 await client.query(
  `INSERT INTO business_archive.security_audit_user_unit_hours(hour,tenant_id,account_id,r4,unit)
   SELECT DISTINCT $1::timestamptz,r.tenant_id,r.account_id,${r4},${realtimeRiskUnit} ${source} WHERE ${linked} AND (${realtimeRiskEligibility})`,[hour]);
 await buildLabels(client,hour);
}

/**
 * Labels of the linked risk records, by the code the direct read uses (labelsFor): the records in (request_time, id) order, the labels of
 * auditResultEvidence. Per user, R4 flag and label: the number of records and the first one by (request_time, id, position of the label).
 */
async function buildLabels(client:PoolClient,hour:string){
 const totals=new Map<string,LabelTotal>();
 let cursor:string|null=null,id='';
 for(;;){
  const records:LabelRecord[]=(await client.query<LabelRecord>(
   `SELECT r.id,r.request_time::text AS request_time,r.labels,r.scan_result,r.raw,r.risk_level,r.tenant_id,r.account_id,${r4} AS r4 ${source}
    WHERE ${linked} AND (${risk}) AND ($1::timestamptz IS NULL OR (r.request_time,r.id)>($1::timestamptz,$2::text)) ORDER BY r.request_time,r.id LIMIT ${LABEL_BATCH}`,[cursor,id])).rows;
  for(const record of records)for(const [index,label] of auditResultEvidence(record).labels.entries()){
   const key=JSON.stringify([record.tenant_id,record.account_id,record.r4,label]),total=totals.get(key);
   if(total)total.n++;
   else totals.set(key,{tenant:record.tenant_id,account:record.account_id,r4:record.r4,label,n:1,time:record.request_time,id:record.id,ord:index+1});
  }
  if(records.length<LABEL_BATCH)break;
  cursor=records.at(-1)!.request_time;id=records.at(-1)!.id;
 }
 const all=[...totals.values()];
 for(let from=0;from<all.length;from+=INSERT_BATCH){
  const part=all.slice(from,from+INSERT_BATCH);
  await client.query(
   `INSERT INTO business_archive.security_audit_user_label_hours(hour,tenant_id,account_id,r4,label,n,first_time,first_id,first_ord)
    SELECT $1::timestamptz,* FROM unnest($2::text[],$3::text[],$4::boolean[],$5::text[],$6::integer[],$7::timestamptz[],$8::text[],$9::integer[])`,
   [hour,part.map(item=>item.tenant),part.map(item=>item.account),part.map(item=>item.r4),part.map(item=>item.label),part.map(item=>item.n),
    part.map(item=>item.time),part.map(item=>item.id),part.map(item=>item.ord)]);
 }
}

/** Stores the user version of the hour's marker, after buildUserHour. */
export async function markUserHour(client:PoolClient,hour:string){
 await client.query('UPDATE business_archive.security_audit_dashboard_rollup_hours SET users_rollup_version=$2 WHERE hour=$1::timestamptz',[hour,USER_ROLLUP_VERSION]);
}

/**
 * Rewrites the user rows of the Beijing day of `hour` (security_audit_user_days, security_audit_user_label_days) from its 24 hour rows once all
 * 24 hours have the current user version and projector version. The caller holds the day lock and has stored the marker of `hour` in this
 * transaction, so the transaction that stores the last of the 24 markers is one that rewrites the day (same argument as the day table of 0047).
 * Counts add up, the latest time is the maximum, the first occurrence of a label is the smallest (first_time, first_id, first_ord).
 */
export async function rewriteUserDay(client:PoolClient,hour:string){
 const day=(await client.query<{start:string;ready:string}>(
  `WITH d AS (SELECT date_trunc('day',$1::timestamptz AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' AS start)
   SELECT ${hourOf('d.start')} AS start,(SELECT count(*) FROM business_archive.security_audit_dashboard_rollup_hours h
    WHERE h.hour>=d.start AND h.hour<d.start+interval '24 hours' AND h.users_rollup_version=$2 AND h.projector_version=$3)::text AS ready FROM d`,
  [hour,USER_ROLLUP_VERSION,PROJECTOR_VERSION])).rows[0];
 if(Number(day.ready)!==24)return;
 const date=`($1::timestamptz AT TIME ZONE 'Asia/Shanghai')::date`,window=`hour>=$1::timestamptz AND hour<$1::timestamptz+interval '24 hours'`;
 await client.query(`DELETE FROM business_archive.security_audit_user_days WHERE day=${date}`,[day.start]);
 await client.query(
  `INSERT INTO business_archive.security_audit_user_days(day,tenant_id,account_id,r4,${counts.join(',')},last_time)
   SELECT ${date},tenant_id,account_id,r4,${counts.map(column=>`sum(${column})::integer`).join(',')},max(last_time)
   FROM business_archive.security_audit_user_hours WHERE ${window} GROUP BY tenant_id,account_id,r4`,[day.start]);
 await client.query(`DELETE FROM business_archive.security_audit_user_label_days WHERE day=${date}`,[day.start]);
 const first=(column:string)=>`(array_agg(${column} ORDER BY first_time,first_id,first_ord))[1]`;
 await client.query(
  `INSERT INTO business_archive.security_audit_user_label_days(day,tenant_id,account_id,r4,label,n,first_time,first_id,first_ord)
   SELECT ${date},tenant_id,account_id,r4,label,sum(n)::integer,${first('first_time')},${first('first_id')},${first('first_ord')}
   FROM business_archive.security_audit_user_label_hours WHERE ${window} GROUP BY tenant_id,account_id,r4,label`,[day.start]);
}
