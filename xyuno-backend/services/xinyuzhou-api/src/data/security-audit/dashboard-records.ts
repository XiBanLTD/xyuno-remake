import type {PoolClient} from 'pg';
import type {Database} from '../database.js';
import type {AuditDashboardFilter,AuditDashboardRecord,AuditDashboardRecordFilter,AuditDashboardRecords,AuditPeriod,AuditScope} from '../../business/ports/security-audit.js';
import {matchesDashboardRecord} from './dashboard-accumulator.js';
import {dashboardSource} from './dashboard-filter.js';
import {PROJECTOR_VERSION} from './dashboard-index.js';
import type {HourRanges} from './dashboard-rollup-summary.js';
import {DashboardEvidenceProjection,dashboardProjectionColumns,dashboardProjectionJoin,type DashboardProjectionRow} from './dashboard-projection.js';
import {attachRiskReviews} from './risk-reviews.js';

export const detectionVisibility = "reconciled_to IS NULL AND coalesce(raw->>'source','') NOT IN ('case_moderation_routing','frozen_work_coverage')";
/** Unprojected records merged in memory before the request falls back to the legacy path (design K4). */
export const unprojectedMergeLimit = 10000;

export interface DashboardRecordsOptions {
 /** 0 keeps the legacy response shape; N>0 counts exactly up to N and reports total_capped and has_next. */
 totalCap:number;
 /** Largest unprojected set merged in memory; more records send the whole request to the legacy path. */
 unprojectedLimit:number;
 readTimeoutMs?:number;
 /** Cache write-back of parsed evidence, as the legacy path does for the business-admin database. */
 persistProjection:boolean;
}

export const indexFrom='FROM business_archive.security_audit_dashboard_index i JOIN business_archive.security_audit_records r ON r.id=i.record_id AND r.dashboard_revision=i.revision';
/**
 * indexFrom restricted to the given hour ranges (Live_Hours of the summary), one index range scan per range. The ranges must not overlap.
 * Each range is a branch of a UNION ALL with its own pair of parameters: the planner estimates a range from the parameter values it is
 * planned with, and only then does it take security_audit_dashboard_index_time as a range scan and look the records up by primary key.
 * With the ranges as the rows of unnest(...) joined or laterally joined to the index (the previous form), the bounds are columns of another
 * relation, the estimate is a fixed fraction of the table, and the plan reads the whole index and joins it to a scan of the audit table.
 * The conditions of indexScope that follow (i.visible among them) are pushed into every branch, so they match the partial index.
 * A 30-day period has 720 hours, so at most 360 ranges (every other hour). Up to MAX_LIVE_RANGE_BRANCHES ranges the statement stays a
 * UNION ALL (measured at 360 ranges on 1 million records: 10 ms planning, 726 parameters, faster than the array form). Only a period far
 * longer than 30 days can exceed it; then the statement size and its parameter count (2 per branch, 65,535 at most) are bounded by passing
 * the ranges as two arrays instead, which reads the same rows.
 */
export const MAX_LIVE_RANGE_BRANCHES=512;
export const indexFromRanges=(ranges:HourRanges,param:(value:unknown,type?:string)=>string)=>{
 if(ranges.lo.length>MAX_LIVE_RANGE_BRANCHES)
  return `FROM unnest(${param(ranges.lo,'timestamptz[]')},${param(ranges.hi,'timestamptz[]')}) AS lv(lo,hi) JOIN business_archive.security_audit_dashboard_index i ON i.request_time>=lv.lo AND i.request_time<lv.hi JOIN business_archive.security_audit_records r ON r.id=i.record_id AND r.dashboard_revision=i.revision`;
 const branches=ranges.lo.map((lo,position)=>`SELECT * FROM business_archive.security_audit_dashboard_index WHERE request_time>=${param(lo,'timestamptz')} AND request_time<${param(ranges.hi[position],'timestamptz')}`);
 // No Live_Hour: no branch, no rows.
 if(!branches.length)branches.push('SELECT * FROM business_archive.security_audit_dashboard_index WHERE false');
 return `FROM (${branches.join(' UNION ALL ')}) i JOIN business_archive.security_audit_records r ON r.id=i.record_id AND r.dashboard_revision=i.revision`;
};
/**
 * `FROM ... alias` over the rows of a pre-aggregation table whose `column` lies in the given disjoint ranges, one range scan per range: a branch of a UNION ALL with its
 * own pair of parameters, like indexFromRanges. The conditions that follow in the caller's WHERE are pushed into every branch. Joining the table to `unnest(lo, hi)` on
 * `column >= lo AND column < hi` instead reads well with one range and, with two or more, lets the planner materialize the whole table (96 MB at 1.35 million rows,
 * measured with a dirty hour in the middle of the period) and scan it once per range; above MAX_LIVE_RANGE_BRANCHES ranges the arrays are the way to keep the statement small.
 */
export function rangeFrom(table:string,column:string,ranges:{lo:string[];hi:string[]},type:string,param:(value:unknown,type?:string)=>string,alias:string){
 if(ranges.lo.length>MAX_LIVE_RANGE_BRANCHES)
  return `FROM unnest(${param(ranges.lo,type+'[]')},${param(ranges.hi,type+'[]')}) AS a(lo,hi) JOIN ${table} ${alias} ON ${alias}.${column}>=a.lo AND ${alias}.${column}<a.hi`;
 return `FROM (${ranges.lo.map((lo,index)=>`SELECT * FROM ${table} WHERE ${column}>=${param(lo,type)} AND ${column}<${param(ranges.hi[index],type)}`).join(' UNION ALL ')}) ${alias}`;
}
const legacyColumns=(persisted:boolean)=>persisted?dashboardProjectionColumns
 :`id,detection_request_id,service_code,bailian_request_id,data_id,provider_account_id,request_time::text,risk_level,labels,suggestion,CASE WHEN content IS NOT NULL AND content<>'' THEN '1' END AS content,scan_result,raw,account_id,tenant_id,card_id,conversation_id,link_evidence,NULL::text dashboard_revision,NULL::jsonb dashboard_projection`;

export type FallbackReason='projector_version'|'unprojected_limit';

/**
 * Whether the index serves a request for this period. Judged in the same read-only snapshot as the reads that follow.
 * Every path relies on the queue invariant: a record without a current index row (missing, older revision or older projector
 * version) is in security_audit_dashboard_queue. The trigger queues inserts and revision changes, projectBatch deletes an item only
 * after the index row is current (or the record is gone), and the backfill queues the records it scans.
 * - Completed version equals this code's: the invariant holds for every record.
 * - Backfill running for this code's version: the backfill scans newest to oldest and publishes covered_from in the transaction that
 *   queues the page, so the invariant holds for records with request_time > covered_from. Only a period that starts strictly after
 *   covered_from reads nothing else (at covered_from itself the last page may be partly scanned).
 * - Anything else (no backfill started for this version, no covered_from yet, or a state ahead of this code after a rollback,
 *   whose rows fail the version match): false, and the request takes the legacy path.
 */
export async function dashboardIndexServes(client:PoolClient,period:AuditPeriod){
 const state=(await client.query<{projector_version:number;backfill_target:number;covered:boolean}>(
  `SELECT projector_version,backfill_target,coalesce($1::timestamptz>covered_from,false) covered
   FROM business_archive.security_audit_dashboard_state WHERE singleton`,[period.start_at])).rows[0];
 if(state.projector_version===PROJECTOR_VERSION)return true;
 return state.projector_version<PROJECTOR_VERSION&&state.backfill_target===PROJECTOR_VERSION&&state.covered;
}

const unprojectedScope=`${detectionVisibility} AND COALESCE(raw->>'excluded_test_data','false') <> 'true'
    AND request_time >= $1::timestamptz AND request_time < $2::timestamptz
    AND ($3 OR tenant_id=$4) AND ($5 OR risk_level IS DISTINCT FROM 'R4')`;
const unprojectedFrom='FROM business_archive.security_audit_dashboard_queue q JOIN business_archive.security_audit_records ON security_audit_records.id=q.record_id';
const scopeArgs=(scope:AuditScope,period:AuditPeriod)=>[period.start_at,period.end_at,scope.superadmin,scope.tenant_id??null,scope.include_risk_profile===true];

/**
 * The unprojected set U: in-scope records that are in the pending queue, at most limit rows. Valid only while dashboardIndexServes
 * holds in the same snapshot; the cost follows the queue length, not the size of the audit table.
 * Used by the detail list and the summary so both judge "unprojected" the same way. direction is the (request_time,id) order of the rows.
 */
export async function queryUnprojected(client:PoolClient,persisted:boolean,scope:AuditScope,period:AuditPeriod,limit:number,direction:'ASC'|'DESC'){
 return (await client.query<DashboardProjectionRow>(`
   SELECT ${legacyColumns(persisted)}
   ${unprojectedFrom} ${persisted?dashboardProjectionJoin:''}
   WHERE ${unprojectedScope}
   ORDER BY security_audit_records.request_time ${direction},id ${direction} LIMIT $6`,
   [...scopeArgs(scope,period),limit])).rows;
}

/** In-scope queued records, counted up to limit. Reported as unprojected_count when the request goes to the legacy path before U is read. */
export async function countUnprojected(client:PoolClient,scope:AuditScope,period:AuditPeriod,limit:number){
 return Number((await client.query<{n:string}>(
  `SELECT count(*) n FROM (SELECT 1 ${unprojectedFrom} WHERE ${unprojectedScope} LIMIT $6) u`,[...scopeArgs(scope,period),limit])).rows[0].n);
}

/** Index-side scope shared by summary and detail: visibility, period, tenant, R4, projector version and dashboardMatches. Placeholders $1-$6 are fixed; filter values are appended. */
export function indexScope(scope:AuditScope,period:AuditPeriod,filter:AuditDashboardFilter){
 const args:unknown[]=[period.start_at,period.end_at,scope.superadmin,scope.tenant_id??null,scope.include_risk_profile===true,PROJECTOR_VERSION];
 const param=(value:unknown,type='text')=>{args.push(value);return `$${args.length}::${type}`;};
 const conditions=['i.visible','i.request_time>=$1::timestamptz','i.request_time<$2::timestamptz','($3 OR i.tenant_id=$4)','($5 OR NOT i.r4)','i.projector_version=$6',
  // Records in the queue are read from the base table (U); excluding them here counts a record that is both queued and indexed once.
  'NOT EXISTS (SELECT 1 FROM business_archive.security_audit_dashboard_queue qd WHERE qd.record_id=i.record_id)'];
 // dashboardMatches treats an empty string as "no filter".
 if(filter.tenant_id)conditions.push(`i.tenant_id=${param(filter.tenant_id)}`);
 if(filter.audit_source&&filter.audit_source!=='all')conditions.push(`i.source=${param(filter.audit_source)}`);
 for(const key of ['model_id','model_version','policy_ref','policy_version'] as const)if(filter[key])conditions.push(`i.match_${key}=${param(filter[key])}`);
 return {conditions,args,param};
}

/** SQL equivalent of matchesDashboardRecord over index rows: scope, period, R4 and the filter. */
function indexConditions(scope:AuditScope,period:AuditPeriod,filter:AuditDashboardRecordFilter){
 const {conditions,args,param}=indexScope(scope,period,filter);
 const {dimension,scenario}=filter;
 const dimensionParam=dimension==='all'?null:param(dimension);
 if(scenario==='card'){
  conditions.push('(i.manual OR i.work)');
  if(dimensionParam)conditions.push(`(NOT i.manual AND i.modality=${dimensionParam})`);
 }else{
  conditions.push('(NOT i.manual AND NOT i.work)');
  if(scenario!=='all')conditions.push(`i.stage=${param(scenario)}`);
  if(dimensionParam)conditions.push(`${dimensionParam}=ANY(i.dims_present)`);
 }
 if(filter.metric==='risk'){
  conditions.push('NOT i.manual');
  // Card rows (work detections) and the overall view use the overall risk; a selected dimension uses that dimension's own risk.
  conditions.push(scenario==='card'||!dimensionParam?'i.risk':`${dimensionParam}=ANY(i.dims_risk)`);
 }
 if(filter.risk_category){
  const category=param(filter.risk_category);
  conditions.push(dimensionParam?`jsonb_exists(i.dim_categories->${dimensionParam},${category})`:`${category}=ANY(i.categories)`);
 }
 return {where:conditions.join(' AND '),args};
}

type Outcome={fallback:number;reason:FallbackReason}|{result:AuditDashboardRecords};
type IndexDisplay={record_id:string;request_time:string;service_code:string;risk_level:string|null;tenant_id:string|null;account_id:string|null;source:string;model_id:string|null;model_version:string|null;policy_ref:string|null;policy_version:string|null};

/**
 * Detail list over the dashboard index. Records the index does not cover (missing, older revision or older projector version)
 * are the ones in the pending queue; they are read from the base table, judged by matchesDashboardRecord and merged into the SQL result by (request_time DESC, id DESC).
 * Everything runs in one read-only snapshot. The merge and the final ordering are done by the database so ids compare with the
 * same collation as the legacy ORDER BY.
 * Deep pages: the SQL side reads offset+size index entries (narrow rows, index-only order) because the unprojected records
 * can interleave anywhere; a keyset cursor would change the page-number API.
 * Export (limit set): counts at most limit+1; above the limit it returns no items and total limit+1, which is all the caller checks.
 */
export async function readDashboardRecords(
 db:Database,options:DashboardRecordsOptions,
 legacy:(scope:AuditScope,period:AuditPeriod,filter:AuditDashboardRecordFilter,limit?:number)=>Promise<AuditDashboardRecords>,
 scope:AuditScope,period:AuditPeriod,filter:AuditDashboardRecordFilter,limit?:number,
):Promise<AuditDashboardRecords>{
 const projection=new DashboardEvidenceProjection();
 const cap=limit===undefined?options.totalCap:0;
 const outcome=await db.transaction<Outcome>(async client=>{
  if(!await dashboardIndexServes(client,period))return {fallback:await countUnprojected(client,scope,period,options.unprojectedLimit+1),reason:'projector_version'};
  const unprojected=await queryUnprojected(client,options.persistProjection,scope,period,options.unprojectedLimit+1,'DESC');
  if(unprojected.length>options.unprojectedLimit)return {fallback:unprojected.length,reason:'unprojected_limit'};
  const merged=unprojected.filter(record=>matchesDashboardRecord(record,filter,projection));
  const mergedById=new Map(merged.map(record=>[record.id,record]));

  const {where,args}=indexConditions(scope,period,filter);
  const countLimit=limit!==undefined?limit+1:cap>0?cap+1:null;
  const indexCount=Number((await client.query<{n:string}>(
   `SELECT count(*) n FROM (SELECT 1 ${indexFrom} WHERE ${where}${countLimit===null?'':` LIMIT ${countLimit}`}) q`,args)).rows[0].n);
  const matched=indexCount+merged.length;
  const unprojectedCount=unprojected.length;
  const base={page:filter.page,page_size:filter.page_size,unprojected_count:unprojectedCount};
  if(limit!==undefined&&matched>limit)return {result:{items:[],total:limit+1,...base}};

  const offset=limit===undefined?(filter.page-1)*filter.page_size:0;
  const size=limit??filter.page_size;
  const want=cap>0?size+1:size;
  const exact=countLimit===null||indexCount<countLimit;
  let ids:string[]=[];
  if(!exact||offset<matched){
   const keyArgs=[...args,merged.map(record=>record.id),offset+want,offset,want];
   const n=args.length;
   ids=(await client.query<{id:string}>(`
    SELECT m.id FROM (
     (SELECT i.record_id AS id,i.request_time ${indexFrom} WHERE ${where} ORDER BY i.request_time DESC,i.record_id DESC LIMIT $${n+2})
     UNION ALL
     SELECT a.id,a.request_time FROM business_archive.security_audit_records a WHERE a.id=ANY($${n+1}::text[])
    ) m ORDER BY m.request_time DESC,m.id DESC OFFSET $${n+3} LIMIT $${n+4}`,keyArgs)).rows.map(row=>row.id);
  }
  const hasNext=ids.length>size;
  ids=ids.slice(0,size);

  const display=new Map((await client.query<IndexDisplay>(
   `SELECT record_id,request_time::text,service_code,risk_level,tenant_id,account_id,source,model_id,model_version,policy_ref,policy_version
    FROM business_archive.security_audit_dashboard_index WHERE record_id=ANY($1::text[])`,
   [ids.filter(id=>!mergedById.has(id))])).rows.map(row=>[row.record_id,row]));
  const metadata=(record:DashboardProjectionRow,key:string)=>typeof record.raw[key]==='string'?record.raw[key] as string:
   typeof record.raw[key]==='number'?String(record.raw[key]):null;
  const items=ids.map((id):AuditDashboardRecord=>{
   const record=mergedById.get(id);
   if(record)return {
    id:record.id,request_time:record.request_time,service_code:record.service_code,
    risk_level:record.risk_level,tenant_id:record.tenant_id,account_id:record.account_id,
    audit_source:dashboardSource(record),model_id:metadata(record,'model_id'),
    model_version:metadata(record,'model_version'),policy_ref:metadata(record,'policy_ref'),
    policy_version:metadata(record,'policy_version'),review_state:null,risk_review_id:null,
   };
   const row=display.get(id);
   if(!row)throw new Error(`Dashboard index row disappeared inside one snapshot: ${id}`);
   return {
    id:row.record_id,request_time:row.request_time,service_code:row.service_code,
    risk_level:row.risk_level,tenant_id:row.tenant_id,account_id:row.account_id,
    audit_source:row.source,model_id:row.model_id,
    model_version:row.model_version,policy_ref:row.policy_ref,
    policy_version:row.policy_version,review_state:null,risk_review_id:null,
   };
  });
  if(scope.include_risk_profile&&items.length)await attachRiskReviews(client,scope,items);
  return {result:{items,total:cap>0?Math.min(matched,cap):matched,...base,...(cap>0?{total_capped:matched>cap,has_next:hasNext}:{})}};
 },{readOnlySnapshot:true,statementTimeoutMs:options.readTimeoutMs});

 if('fallback' in outcome){
  console.warn(JSON.stringify({event:'dashboard_index_fallback',reason:outcome.reason,unprojected:outcome.fallback}));
  const result=await legacy(scope,period,filter,limit);
  return {...result,unprojected_count:outcome.fallback,...(cap>0?cappedTotal(result,cap,filter):{})};
 }
 if(options.persistProjection)await projection.persist(db);
 return outcome.result;
}

/** Applies the total cap to a complete legacy result, so the response shape does not depend on which path served it. */
function cappedTotal(result:AuditDashboardRecords,cap:number,filter:AuditDashboardRecordFilter){
 return {total:Math.min(result.total,cap),total_capped:result.total>cap,has_next:(filter.page-1)*filter.page_size+result.items.length<result.total};
}
