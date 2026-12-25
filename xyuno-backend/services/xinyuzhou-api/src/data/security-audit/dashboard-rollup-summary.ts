import type {PoolClient} from 'pg';
import type {AuditDashboardFilter,AuditDimension,AuditPeriod,AuditScenario,AuditScope} from '../../business/ports/security-audit.js';
import {PROJECTOR_VERSION,ROLLUP_VERSION,USER_ROLLUP_VERSION} from './dashboard-index.js';
import {rollupMainSegments,rollupViewMask,type RollupSegment} from './dashboard-rollup-format.js';
/**
 * Read side of the hourly pre-aggregation (design C21, "Query"). Layout of the stored documents: dashboard-rollup-format.ts.
 * The summary splits its period into Rollup_Hours that can be read from the pre-aggregation (available) and Live_Hours that are
 * computed on the index as before; the unprojected records (queue) are merged in memory by the caller.
 */
/** Disjoint, ascending hour ranges [lo, hi) as UTC ISO text, ready to be passed back as timestamptz[] parameters. */
export interface HourRanges{lo:string[];hi:string[]}
/** Disjoint, ascending ranges [lo, hi) of Beijing days as YYYY-MM-DD text, ready to be passed back as date[] parameters. */
export interface DayRanges{lo:string[];hi:string[]}
/**
 * available: hours read from the pre-aggregation; live: hours computed on the index. The users of the available hours come from two
 * places that together cover each of them once: days, the Beijing days whose 24 hours are all available (security_audit_dashboard_user_days),
 * and hourly, the other available hours (security_audit_dashboard_rollup_users).
 */
export interface HourPlan{available:HourRanges;live:HourRanges;hourly:HourRanges;days:DayRanges}
const isoText=(expression:string)=>`to_char((${expression}) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
const dayText=(expression:string)=>`to_char((${expression}) AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD')`;
/**
 * Splits the hours that overlap the period into available and live ones, judged in the caller's snapshot. An hour is available when
 * it lies entirely inside the period, ended at least two minutes ago, is built with the current rollup and projector versions, has no
 * change-log row and holds no record of the pending queue (the queue check is not scoped to the request: its cost follows the queue length).
 * Every other hour is live, including hours without any record (never built).
 * `users` plans for the user audit (PG9 design 3.4): an hour is also available only when its user part has the current user version, and the whole days
 * are those the user day tables (security_audit_user_days) hold, which the Rollup_Builder rewrites under the same conditions.
 * A Beijing day whose 24 hours are all available has its users in the day table (design C21): the Rollup_Builder rewrites the day rows in the
 * transaction of every hour build of a day with 24 built markers, so the last build before this snapshot left rows equal to the union of the
 * user rows of the 24 hours, which are the rows of this snapshot. The hours of such a day are therefore not listed in `hourly`.
 */
export async function planDashboardHours(client:PoolClient,period:AuditPeriod,users=false):Promise<HourPlan>{
 const rows=(await client.query<{kind:string;cat:string;lo:string;hi:string;lo_day:string;hi_day:string}>(
  `WITH hrs AS (
    SELECT h FROM generate_series(date_trunc('hour',$1::timestamptz,'UTC'),date_trunc('hour',$2::timestamptz-interval '1 microsecond','UTC'),interval '1 hour') AS g(h)),
   q AS MATERIALIZED (
    SELECT DISTINCT date_trunc('hour',r.request_time,'UTC') AS hour
    FROM business_archive.security_audit_dashboard_queue qd JOIN business_archive.security_audit_records r ON r.id=qd.record_id),
   s AS (
    SELECT h,(h>=$1::timestamptz AND h+interval '1 hour'<=$2::timestamptz AND h+interval '1 hour 2 minutes'<=now()
      AND EXISTS (SELECT 1 FROM business_archive.security_audit_dashboard_rollup_hours b WHERE b.hour=hrs.h AND b.rollup_version=$3 AND b.projector_version=$4${users?' AND b.users_rollup_version=$5':''})
      AND NOT EXISTS (SELECT 1 FROM business_archive.security_audit_dashboard_rollup_dirty d WHERE d.hour=hrs.h)
      AND NOT EXISTS (SELECT 1 FROM q WHERE q.hour=hrs.h)) AS ok
    FROM hrs),
   -- A Beijing day is 24 consecutive hours; it counts as whole when the period holds all of them and all are available.
   w AS (SELECT h,ok,ok AND bool_and(ok) OVER dw AND count(*) OVER dw=24 AS whole FROM s WINDOW dw AS (PARTITION BY (h AT TIME ZONE 'Asia/Shanghai')::date)),
   k AS (SELECT h,ok,CASE WHEN NOT ok THEN 'live' WHEN whole THEN 'day' ELSE 'hour' END AS cat FROM w),
   g AS (
    SELECT 'ok' AS kind,CASE WHEN ok THEN 'available' ELSE 'live' END AS cat,h,h-(row_number() OVER (PARTITION BY ok ORDER BY h))*interval '1 hour' AS grp FROM k
    UNION ALL
    SELECT 'cat',cat,h,h-(row_number() OVER (PARTITION BY cat ORDER BY h))*interval '1 hour' FROM k WHERE cat<>'live')
   SELECT kind,cat,${isoText('min(h)')} AS lo,${isoText("max(h)+interval '1 hour'")} AS hi,
    ${dayText('min(h)')} AS lo_day,${dayText("max(h)+interval '1 hour'")} AS hi_day
   FROM g GROUP BY kind,cat,grp ORDER BY min(h)`,
  [period.start_at,period.end_at,ROLLUP_VERSION,PROJECTOR_VERSION,...(users?[USER_ROLLUP_VERSION]:[])])).rows;
 const of=(kind:string,cat:string)=>rows.filter(row=>row.kind===kind&&row.cat===cat);
 const hours=(list:typeof rows):HourRanges=>({lo:list.map(row=>row.lo),hi:list.map(row=>row.hi)});
 const days=(list:typeof rows):DayRanges=>({lo:list.map(row=>row.lo_day),hi:list.map(row=>row.hi_day)});
 return {available:hours(of('ok','available')),live:hours(of('ok','live')),hourly:hours(of('cat','hour')),days:days(of('cat','day'))};
}
/** 'all' rows exist once per cell without a tenant split: they serve a superadmin who does not filter by tenant. */
const rollupLevel=(scope:AuditScope,filter:AuditDashboardFilter)=>scope.superadmin&&!filter.tenant_id?'all':'tenant';
/**
 * Conditions of indexScope that apply to the columns of a rollup or user row: tenant (not at level 'all'), R4 visibility, tenant, source
 * and the four match values of the filter. Pushes its own parameters onto args and returns the condition texts.
 */
function cellConditions(scope:AuditScope,filter:AuditDashboardFilter,alias:string,args:unknown[]){
 const param=(value:unknown,type='text')=>{args.push(value);return `$${args.length}::${type}`;};
 const conditions=[`(${param(scope.include_risk_profile===true,'boolean')} OR NOT ${alias}.r4)`];
 if(rollupLevel(scope,filter)==='tenant'){
  conditions.push(`(${param(scope.superadmin,'boolean')} OR ${alias}.tenant_id=${param(scope.tenant_id??null)})`);
  if(filter.tenant_id)conditions.push(`${alias}.tenant_id=${param(filter.tenant_id)}`);
 }
 if(filter.audit_source&&filter.audit_source!=='all')conditions.push(`${alias}.source=${param(filter.audit_source)}`);
 for(const key of ['model_id','model_version','policy_ref','policy_version'] as const)if(filter[key])conditions.push(`${alias}.match_${key}=${param(filter[key])}`);
 return conditions;
}
/**
 * (tenant, account) pairs the available hours count as users of this dimension selection and scenario, as a SELECT for a UNION with the
 * pairs of the live hours. Pushes its parameters onto the caller's args. The available hours are read from the day table for whole days
 * and from the hour user table for the rest (HourPlan), so each of them is counted once; a user in both parts is one pair.
 * The rows are grouped here, before the UNION: a UNION over the raw rows sorts all of them (an external merge sort once they exceed
 * work_mem), while the number of distinct users is small next to the rows; a hash aggregate keeps one entry per user.
 */
export function rollupUsersSql(scope:AuditScope,filter:AuditDashboardFilter,dimension:AuditDimension,scenario:AuditScenario,hourly:HourRanges,days:DayRanges,args:unknown[]){
 const mask=rollupViewMask(dimension,scenario);
 const parts:string[]=[];
 if(hourly.lo.length){
  const conditions=cellConditions(scope,filter,'u',args);
  args.push(hourly.lo,hourly.hi,mask);
  const n=args.length;
  parts.push(`SELECT u.tenant_id,u.account_id FROM unnest($${n-2}::timestamptz[],$${n-1}::timestamptz[]) AS a(lo,hi)
   JOIN business_archive.security_audit_dashboard_rollup_users u ON u.hour>=a.lo AND u.hour<a.hi
   WHERE (u.views & $${n}::integer)<>0 AND ${conditions.join(' AND ')}`);
 }
 if(days.lo.length){
  const conditions=cellConditions(scope,filter,'u',args);
  args.push(days.lo,days.hi,mask);
  const n=args.length;
  parts.push(`SELECT u.tenant_id,u.account_id FROM unnest($${n-2}::date[],$${n-1}::date[]) AS a(lo,hi)
   JOIN business_archive.security_audit_dashboard_user_days u ON u.day>=a.lo AND u.day<a.hi
   WHERE (u.views & $${n}::integer)<>0 AND ${conditions.join(' AND ')}`);
 }
 if(!parts.length)throw new Error('rollupUsersSql needs available hours');
 return `SELECT tenant_id,account_id FROM (${parts.join(' UNION ALL ')}) x GROUP BY tenant_id,account_id`;
}
/** What the pre-aggregation contributes to the summary; the shapes follow the summary statement over the index, plus ids of first occurrences. */
export interface RollupSummary{
 scalars:{card_review:number;work_check:number;work_detection:number;work_risk:number;total:number;risk_count:number;linked:number;card_context:number;conversation:number;with_content:number;invalid_scan_result:number;failed:number;unknown:number;confirmed:number;categorized:number;uncategorized:number;multi:number};
 dimensions:{id:string;total:number;risk_count:number}[];
 stages:{id:string;total:number;risk_count:number}[];
 daily:{date:string;total:number;risk_count:number}[];
 services:{name:string;count:number;risk_count:number;first:string}[];
 risks:{name:string;count:number;first:string}[];
 categories:{id:string;severity:string;count:number;first:string}[];
 labels:{label:string;count:number;first:string;ord:number}[];
 observed:{start:{time:string;id:string}|null;end:{time:string;id:string}|null};
}
/** Which stored documents (dimension selection, record segments) a part of the summary reads; see the view mapping of design C21. */
function pieces(dimension:AuditDimension,scenario:AuditScenario){
 const requestStages:RollupSegment[]=['input','output','unknown'];
 return [
  // Main statistics: the selected dimension over the segments of the scenario (work detections and card reviews for scenario card).
  {role:'main',selection:dimension,segments:rollupMainSegments(scenario,dimension)},
  // Per stage totals ignore the scenario.
  {role:'stage',selection:dimension,segments:requestStages},
  // Work detection and card review counts ignore dimension and scenario.
  {role:'card',selection:'all',segments:['work','manual'] as RollupSegment[]},
  // Dimension presence counts: every request-stage record, whatever the selection; for scenario card also the work detections of the selection.
  {role:'dimA',selection:'all',segments:requestStages},
  ...(scenario==='card'?[{role:'dimW',selection:dimension,segments:['work'] as RollupSegment[]}]:[]),
 ];
}
const sumOf=(role:string,key:string,segment?:string)=>`coalesce(sum((p->>'${key}')::bigint) FILTER (WHERE role='${role}'${segment?` AND segment='${segment}'`:''}),0)::bigint`;
/**
 * Reads the pre-aggregated part of the summary for the available hours. Every first occurrence is chosen by (time, id) as the database
 * orders records, so the caller can rank them together with those of the live hours and of the unprojected records.
 */
export async function readRollupSummary(client:PoolClient,scope:AuditScope,filter:AuditDashboardFilter,dimension:AuditDimension,scenario:AuditScenario,available:HourRanges):Promise<RollupSummary>{
 const args:unknown[]=[rollupLevel(scope,filter)];
 const conditions=cellConditions(scope,filter,'r',args);
 const list=pieces(dimension,scenario).flatMap(piece=>piece.segments.map(segment=>({role:piece.role,selection:piece.selection,segment})));
 args.push(available.lo,available.hi,list.map(item=>item.role),list.map(item=>item.selection),list.map(item=>item.segment));
 const n=args.length;
 const sql=`WITH pp AS (
   SELECT x.role,r.hour,r.segment,r.stats->x.sel AS p
   FROM unnest($${n-4}::timestamptz[],$${n-3}::timestamptz[]) AS a(lo,hi)
   JOIN business_archive.security_audit_dashboard_rollup r ON r.hour>=a.lo AND r.hour<a.hi
   JOIN unnest($${n-2}::text[],$${n-1}::text[],$${n}::text[]) AS x(role,sel,seg) ON x.seg=r.segment AND jsonb_exists(r.stats,x.sel)
   WHERE r.level=$1::text AND ${conditions.join(' AND ')}),
  scal AS (SELECT
    ${sumOf('card','n','manual')} AS card_review,
    ${sumOf('card','n','work')} AS work_check,
    ${sumOf('card','det','work')} AS work_detection,
    ${sumOf('card','r','work')} AS work_risk,
    ${sumOf('main','n')} AS total,
    ${sumOf('main','r')} AS risk_count,
    ${sumOf('main','lk')} AS linked,
    ${sumOf('main','cx')} AS card_context,
    ${sumOf('main','cv')} AS conversation,
    ${sumOf('main','ct')} AS with_content,
    ${sumOf('main','iv')} AS invalid_scan_result,
    ${sumOf('main','f')} AS failed,
    ${sumOf('main','u')} AS unknown,
    ${sumOf('main','c')} AS confirmed,
    ${sumOf('main','cg')} AS categorized,
    ${sumOf('main','uc')} AS uncategorized,
    ${sumOf('main','mu')} AS multi
   FROM pp),
  dims AS (SELECT e.key AS id,sum((e.value->>0)::bigint) AS total,sum((e.value->>1)::bigint) AS risk_count
   FROM pp,jsonb_each(p->'dm') e WHERE role IN ('dimA','dimW') GROUP BY e.key),
  stages AS (SELECT segment AS id,sum((p->>'n')::bigint) AS total,sum((p->>'r')::bigint) AS risk_count FROM pp WHERE role='stage' GROUP BY segment),
  daily AS (SELECT to_char(hour AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') AS date,sum((p->>'n')::bigint) AS total,sum((p->>'r')::bigint) AS risk_count
   FROM pp WHERE role='main' GROUP BY 1),
  sv AS (SELECT e.key AS k,(e.value->>0)::bigint AS c,(e.value->>1)::bigint AS rc,(e.value->>2)::timestamptz AS ft,e.value->>3 AS fid
   FROM pp,jsonb_each(p->'sv') e WHERE role='main'),
  services AS (SELECT k AS name,sum(c) AS count,sum(rc) AS risk_count,(array_agg(fid ORDER BY ft,fid))[1] AS first FROM sv GROUP BY k),
  rk AS (SELECT e.key AS k,(e.value->>0)::bigint AS c,(e.value->>1)::timestamptz AS ft,e.value->>2 AS fid
   FROM pp,jsonb_each(p->'rk') e WHERE role='main'),
  risks AS (SELECT k AS name,sum(c) AS count,(array_agg(fid ORDER BY ft,fid))[1] AS first FROM rk GROUP BY k),
  ca AS (SELECT c.key AS id,s.key AS severity,(s.value->>0)::bigint AS cnt,(s.value->>1)::timestamptz AS ft,s.value->>2 AS fid
   FROM pp,jsonb_each(p->'ca') c,jsonb_each(c.value) s WHERE role='main'),
  cats AS (SELECT id,severity,sum(cnt) AS count,(array_agg(fid ORDER BY ft,fid))[1] AS first FROM ca GROUP BY id,severity),
  lb AS (SELECT e.key AS label,(e.value->>0)::bigint AS c,(e.value->>1)::timestamptz AS ft,e.value->>2 AS fid,(e.value->>3)::int AS ord
   FROM pp,jsonb_each(p->'lb') e WHERE role='main'),
  labels AS (SELECT label,sum(c) AS count,(array_agg(fid ORDER BY ft,fid,ord))[1] AS first,(array_agg(ord ORDER BY ft,fid,ord))[1] AS ord FROM lb GROUP BY label),
  ob AS (SELECT (p->'ob'->>0)::timestamptz AS lo_t,p->'ob'->>1 AS lo_id,(p->'ob'->>2)::timestamptz AS hi_t,p->'ob'->>3 AS hi_id FROM pp WHERE role='main'),
  obs_start AS (SELECT lo_t::text AS time,lo_id AS id FROM ob ORDER BY lo_t,lo_id LIMIT 1),
  obs_end AS (SELECT hi_t::text AS time,hi_id AS id FROM ob ORDER BY hi_t DESC,hi_id DESC LIMIT 1)
  SELECT jsonb_build_object(
   'scalars',(SELECT to_jsonb(scal) FROM scal),
   'dimensions',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM dims x),
   'stages',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM stages x),
   'daily',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM daily x),
   'services',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM services x),
   'risks',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM risks x),
   'categories',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM cats x),
   'labels',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM labels x),
   'observed',jsonb_build_object('start',(SELECT to_jsonb(obs_start) FROM obs_start),'end',(SELECT to_jsonb(obs_end) FROM obs_end))
  ) AS summary`;
 return (await client.query<{summary:RollupSummary}>(sql,args)).rows[0].summary;
}
