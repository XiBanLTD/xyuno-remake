import type {PoolClient} from 'pg';
import type {Database} from '../database.js';
import type {AuditDashboard,AuditDashboardFilter,AuditDimension,AuditPeriod,AuditScenario,AuditScope} from '../../business/ports/security-audit.js';
import {DashboardAccumulator,dashboardSeqStride,type DashboardAggregates} from './dashboard-accumulator.js';
import {countUnprojected,dashboardIndexServes,indexFrom,indexFromRanges,indexScope,queryUnprojected,type FallbackReason} from './dashboard-records.js';
import {planDashboardHours,readRollupSummary,rollupUsersSql,type HourPlan,type HourRanges,type RollupSummary} from './dashboard-rollup-summary.js';
import {DashboardEvidenceProjection} from './dashboard-projection.js';

export interface DashboardSummaryOptions {
 /** Largest unprojected set merged in memory; more records send the whole request to the legacy path. */
 unprojectedLimit:number;
 readTimeoutMs?:number;
 /** Cache write-back of parsed evidence, as the legacy path does for the business-admin database. */
 persistProjection:boolean;
}

/** Output of the aggregate statement; one jsonb document. Counts are exact integers (bigint counts fit a JS number far below 2^53). */
interface SqlSummary {
 scalars:{card_review:number;work_check:number;work_detection:number;work_risk:number;total:number;risk_count:number;linked:number;card_context:number;conversation:number;with_content:number;invalid_scan_result:number;failed:number;unknown:number;confirmed:number;categorized:number;uncategorized:number;multi:number};
 dimensions:{id:string;total:number;risk_count:number}[];
 stages:{id:string;total:number;risk_count:number}[];
 daily:{date:string;total:number;risk_count:number}[];
 services:{name:string;count:number;risk_count:number;first:string}[];
 risks:{name:string;count:number;first:string}[];
 categories:{id:string;severity:string;count:number;first:string}[];
 labels:{label:string;count:number}[];
 users:{n:number;overlap:number};
 observed:{start:{time:string;id:string}|null;end:{time:string;id:string}|null};
}

/**
 * Index-side rows of the summary as the legacy loop sees them, as a pair of CTEs: f classifies each in-scope index row, base keeps what the
 * statements below need. The classification follows DashboardAccumulator.add step by step (design C4, stage table):
 *  - is_work / manual: counted before any dimension or scenario filter (work_check_count, cardReviewCount).
 *  - in_card: card publication reviews, which only count into total, linked, content, observed range and daily when scenario=card, dimension=all.
 *  - in_dim: records whose dimension presence is counted (work detections only past the card/modality filter, every other non-review record).
 *  - in_stage: non-work records of the selected dimension, counted per stage whatever the scenario.
 *  - in_main: records that reach the main statistics (total, technical state, users, risk, labels, ...).
 * risk_eff is the risk of the record under the selected dimension, as add() computes it.
 */
function baseCte(scope:AuditScope,period:AuditPeriod,filter:AuditDashboardFilter,dimension:AuditDimension,scenario:AuditScenario,live?:HourRanges){
 const {conditions,args,param}=indexScope(scope,period,filter);
 // With a pre-aggregation in use the index is read only inside the live hours; the available hours come from the rollup.
 const from=live?indexFromRanges(param(live.lo,'timestamptz[]'),param(live.hi,'timestamptz[]')):indexFrom;
 return classifiedCte({from,conditions,args,param},dimension,scenario);
}

/** Index columns the hourly pre-aggregation groups by, in addition to the columns the classification keeps. */
export const rollupCellColumns=['r4','source','match_model_id','match_model_version','match_policy_ref','match_policy_version'] as const;

/**
 * The classification itself, over any source of index rows (the index joined to the audit records, or the rows of one hour copied by the
 * Rollup_Builder). Both the summary statements and the Rollup_Builder use this one text, so the pre-aggregation cannot classify differently.
 * `extra` lists index columns the caller needs besides the ones the summary statements use.
 */
export function classifiedCte(source:{from:string;conditions:string[];args:unknown[];param:(value:unknown,type?:string)=>string},dimension:AuditDimension,scenario:AuditScenario,extra:readonly string[]=[]){
 const {from,conditions,args,param}=source;
 const d=dimension==='all'?null:param(dimension);
 const work='(i.work AND NOT i.manual)',nonwork='(NOT i.work AND NOT i.manual)';
 const present=d?`${d}=ANY(i.dims_present)`:'true';
 const workPasses=scenario!=='card'?'false':d?`i.modality=${d}`:'true';
 const stage=scenario==='all'||scenario==='card'?'true':`i.stage=${param(scenario)}`;
 const riskEff=d?`CASE WHEN ${work} THEN i.risk ELSE ${d}=ANY(i.dims_risk) END`:'i.risk';
 const inMain=`(${work} AND ${workPasses}) OR (${scenario==='card'?'false':`${nonwork} AND ${present} AND ${stage}`})`;
 const selectedLabels=d?`ARRAY(SELECT jsonb_array_elements_text(coalesce(f.dim_labels->${d},'[]'::jsonb)))`:'f.labels';
 const selectedCategories=d?`ARRAY(SELECT jsonb_array_elements_text(coalesce(f.dim_categories->${d},'[]'::jsonb)))`:'f.categories';
 // Selected-dimension distribution reports risk/none, not the unrelated overall severity (as add()).
 const severity=d?"CASE WHEN f.risk_eff THEN 'risk' ELSE 'none' END":"coalesce(f.risk_level,'unknown')";
 const sql=`f AS (
   SELECT i.record_id,i.request_time,i.tenant_id,i.account_id,i.manual,${work} AS is_work,i.status_detected,i.stage,i.service_code,i.risk_level,i.risk,i.technical,
    i.linked,i.card_context,i.conversation,i.with_content,i.invalid_scan_result,i.dims_present,i.dims_risk,i.labels,i.categories,i.dim_labels,i.dim_categories,
    ${extra.map(column=>`i.${column},`).join('')}
    coalesce(${riskEff},false) AS risk_eff,
    coalesce(${inMain},false) AS in_main,
    coalesce(${scenario==='card'&&!d?'i.manual':'false'},false) AS in_card,
    coalesce((${work} AND ${workPasses}) OR ${nonwork},false) AS in_dim,
    coalesce(${nonwork} AND ${present},false) AS in_stage
   ${from} WHERE ${conditions.join(' AND ')}
  ),
  base AS MATERIALIZED (
   SELECT f.record_id,f.request_time,f.tenant_id,f.account_id,f.manual,f.is_work,f.status_detected,f.stage,f.service_code,f.risk,f.risk_eff,f.technical,
    f.linked,f.card_context,f.conversation,f.with_content,f.invalid_scan_result,f.in_main,f.in_card,f.in_dim,f.in_stage,
    ${extra.map(column=>`f.${column},`).join('')}
    ${severity} AS sev,
    to_char(f.request_time AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') AS day,
    CASE WHEN f.in_dim THEN f.dims_present END AS dims_present,CASE WHEN f.in_dim THEN f.dims_risk END AS dims_risk,
    CASE WHEN f.in_main THEN ${selectedLabels} END AS sel_labels,
    CASE WHEN f.in_main AND f.risk_eff THEN ${selectedCategories} END AS sel_cats
   FROM f
  )`;
 return {sql,args};
}

/** Per key, the id of the earliest record in (request_time, id) order. A hash join on the per-key minimum time; no sort of the record set. */
const firstOf=(name:string,rows:string,keys:string[])=>{
 const list=keys.join(',');
 const same=keys.map(key=>`m.${key}=r.${key}`).join(' AND ');
 return `${name}_first AS (
   SELECT ${keys.map(key=>'r.'+key).join(',')},min(r.record_id) AS first
   FROM ${rows} r JOIN (SELECT ${list},min(request_time) AS t FROM ${rows} GROUP BY ${list}) m ON ${same} AND m.t=r.request_time
   GROUP BY ${keys.map(key=>'r.'+key).join(',')})`;
};

function summarySql(scope:AuditScope,period:AuditPeriod,filter:AuditDashboardFilter,dimension:AuditDimension,scenario:AuditScenario,users:{tenants:string[];accounts:string[]},hours?:HourPlan){
 const {sql:base,args}=baseCte(scope,period,filter,dimension,scenario,hours?.live);
 args.push(users.tenants,users.accounts);
 const pairs=`$${args.length-1}::text[],$${args.length}::text[]`;
 // Unique users are counted over the live hours and the available hours together, so a user active in both counts once.
 const rollupPairs=hours?`UNION ${rollupUsersSql(scope,filter,dimension,scenario,hours.available,args)}`:'';
 const sql=`WITH ${base},
  scal AS (SELECT
    count(*) FILTER (WHERE manual) AS card_review,
    count(*) FILTER (WHERE is_work) AS work_check,
    count(*) FILTER (WHERE is_work AND status_detected) AS work_detection,
    count(*) FILTER (WHERE is_work AND risk) AS work_risk,
    count(*) FILTER (WHERE in_main OR in_card) AS total,
    count(*) FILTER (WHERE in_main AND risk_eff) AS risk_count,
    count(*) FILTER (WHERE (in_main OR in_card) AND linked) AS linked,
    count(*) FILTER (WHERE in_main AND card_context) AS card_context,
    count(*) FILTER (WHERE in_main AND conversation) AS conversation,
    count(*) FILTER (WHERE (in_main OR in_card) AND with_content) AS with_content,
    count(*) FILTER (WHERE in_main AND invalid_scan_result) AS invalid_scan_result,
    count(*) FILTER (WHERE in_main AND technical='failed') AS failed,
    count(*) FILTER (WHERE in_main AND technical='unknown') AS unknown,
    count(*) FILTER (WHERE in_main AND technical NOT IN ('failed','unknown')) AS confirmed,
    count(*) FILTER (WHERE in_main AND risk_eff AND cardinality(sel_cats)>0) AS categorized,
    count(*) FILTER (WHERE in_main AND risk_eff AND cardinality(sel_cats)=0) AS uncategorized,
    count(*) FILTER (WHERE in_main AND risk_eff AND cardinality(sel_cats)>1) AS multi
   FROM base),
  dims AS (SELECT d AS id,count(*) AS total,count(*) FILTER (WHERE d=ANY(dims_risk)) AS risk_count FROM base,unnest(dims_present) AS u(d) WHERE in_dim GROUP BY d),
  stages AS (SELECT stage AS id,count(*) AS total,count(*) FILTER (WHERE risk_eff) AS risk_count FROM base WHERE in_stage GROUP BY stage),
  daily AS (SELECT day AS date,count(*) AS total,count(*) FILTER (WHERE in_main AND risk_eff) AS risk_count FROM base WHERE in_main OR in_card GROUP BY day),
  r_service AS (SELECT service_code AS k,request_time,record_id FROM base WHERE in_main),
  ${firstOf('service','r_service',['k'])},
  services AS (SELECT service_code AS name,count(*) AS count,count(*) FILTER (WHERE risk_eff) AS risk_count FROM base WHERE in_main GROUP BY service_code),
  r_risk AS (SELECT sev AS k,request_time,record_id FROM base WHERE in_main),
  ${firstOf('risk','r_risk',['k'])},
  risks AS (SELECT sev AS name,count(*) AS count FROM base WHERE in_main GROUP BY sev),
  r_cat AS (SELECT c.cat,b.sev,b.request_time,b.record_id FROM base b,unnest(b.sel_cats) AS c(cat) WHERE b.in_main AND b.risk_eff),
  ${firstOf('cat','r_cat',['cat','sev'])},
  cats AS (SELECT cat AS id,sev AS severity,count(*) AS count FROM r_cat GROUP BY cat,sev),
  labels AS (SELECT l.label,count(*) AS count FROM base b,unnest(b.sel_labels) AS l(label) WHERE b.in_main GROUP BY l.label),
  -- Unique users: only the distinct count and how many of the in-memory users are already among them leave the database.
  pairs AS (SELECT DISTINCT tenant_id,account_id FROM base WHERE in_main AND linked AND tenant_id IS NOT NULL AND tenant_id<>'' ${rollupPairs}),
  users AS (SELECT count(*) AS n,count(u.t) AS overlap FROM pairs p
    LEFT JOIN (SELECT DISTINCT x.t,x.a FROM unnest(${pairs}) AS x(t,a)) u ON u.t=p.tenant_id AND u.a=p.account_id),
  r_obs AS (SELECT request_time,record_id FROM base WHERE in_main OR in_card),
  obs AS (SELECT min(request_time) AS lo,max(request_time) AS hi FROM r_obs),
  obs_start AS (SELECT o.lo::text AS time,min(r.record_id) AS id FROM r_obs r JOIN obs o ON r.request_time=o.lo GROUP BY o.lo),
  obs_end AS (SELECT o.hi::text AS time,max(r.record_id) AS id FROM r_obs r JOIN obs o ON r.request_time=o.hi GROUP BY o.hi)
  SELECT jsonb_build_object(
   'scalars',(SELECT to_jsonb(scal) FROM scal),
   'dimensions',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM dims x),
   'stages',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM stages x),
   'daily',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM daily x),
   'services',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (SELECT s.name,s.count,s.risk_count,f.first FROM services s JOIN service_first f ON f.k=s.name) x),
   'risks',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (SELECT s.name,s.count,f.first FROM risks s JOIN risk_first f ON f.k=s.name) x),
   'categories',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (SELECT c.id,c.severity,c.count,f.first FROM cats c JOIN cat_first f ON f.cat=c.id AND f.sev=c.severity) x),
   'labels',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM labels x),
   'users',(SELECT to_jsonb(users) FROM users),
   'observed',jsonb_build_object('start',(SELECT to_jsonb(obs_start) FROM obs_start),'end',(SELECT to_jsonb(obs_end) FROM obs_end))
  ) AS summary`;
 return {sql,args};
}

/** First-occurrence ids of the given labels among the main records, with each label's position inside that record's label list. */
function labelFirstSql(scope:AuditScope,period:AuditPeriod,filter:AuditDashboardFilter,dimension:AuditDimension,scenario:AuditScenario,labels:string[],live?:HourRanges){
 const {sql:base,args}=baseCte(scope,period,filter,dimension,scenario,live);
 args.push(labels);
 const sql=`WITH ${base},
  r AS (SELECT l.label,l.ord,b.request_time,b.record_id FROM base b,unnest(b.sel_labels) WITH ORDINALITY AS l(label,ord) WHERE b.in_main AND l.label=ANY($${args.length}::text[])),
  t AS (SELECT label,min(request_time) AS t FROM r GROUP BY label),
  fl AS (SELECT r.label,min(r.record_id) AS id FROM r JOIN t ON t.label=r.label AND t.t=r.request_time GROUP BY r.label)
  SELECT fl.label,fl.id,(SELECT min(r.ord) FROM r WHERE r.label=fl.label AND r.record_id=fl.id)::int AS ord FROM fl`;
 return {sql,args};
}

/** The accumulator input for one part of the summary (live hours or available hours); first occurrences become ranks through seqOf. */
function aggregatesOf(s:Omit<RollupSummary,'labels'>,labels:DashboardAggregates['labels'],externalUsers:number,seqOf:(id:string)=>number):DashboardAggregates{
 const c=s.scalars;
 const categoryIds=new Map<string,{severity:string;count:number;seq:number}[]>();
 for(const item of s.categories)categoryIds.set(item.id,[...(categoryIds.get(item.id)??[]),{severity:item.severity,count:item.count,seq:seqOf(item.first)}]);
 return {
  labels,
  categories:[...categoryIds].map(([id,by_risk])=>({id,by_risk})),
  technical:{failed:c.failed,unknown:c.unknown,confirmed:c.confirmed},
  externalUsers,
  categorized:c.categorized,uncategorized:c.uncategorized,multi:c.multi,
  dimensions:s.dimensions,stages:s.stages,daily:s.daily,
  services:s.services.map(item=>({name:item.name,count:item.count,risk_count:item.risk_count,seq:seqOf(item.first)})),
  risks:s.risks.map(item=>({name:item.name,count:item.count,seq:seqOf(item.first)})),
  cardReview:c.card_review,workCheck:c.work_check,workDetection:c.work_detection,workRisk:c.work_risk,
  total:c.total,risk_count:c.risk_count,linked:c.linked,cardContext:c.card_context,conversation:c.conversation,withContent:c.with_content,invalidScanResult:c.invalid_scan_result,
  observedStart:s.observed.start&&{time:s.observed.start.time,seq:seqOf(s.observed.start.id)},
  observedEnd:s.observed.end&&{time:s.observed.end.time,seq:seqOf(s.observed.end.id)},
 };
}
type Outcome={fallback:number;reason:FallbackReason}|{result:AuditDashboard&{unprojected_count:number}};

/**
 * Dashboard summary over the index. The records the index covers are aggregated by one statement and turned into a DashboardAccumulator;
 * the unprojected records (at most options.unprojectedLimit, else the request falls back to the legacy path) are added one by one into
 * a second accumulator; the two are merged and output. One read-only snapshot covers all statements.
 *
 * Output equality with the legacy loop includes the key order of everything the legacy loop builds in first-occurrence order
 * (by_risk of each category, tie order of labels, services and risk levels, observed start and end). The legacy loop reads records in
 * (request_time, id) order; here every first occurrence carries a rank in that order, computed by the database from the ids involved.
 * Cost of unique users: the statement hashes the distinct (tenant, account) pairs of the indexed main records once, the same work as
 * count(DISTINCT); it returns two numbers, not the pairs. The unprojected users (at most limit rows) go in as arrays and are matched by
 * a hash join, so the overlap costs nothing beyond that pass and never needs one index lookup per user.
 */
export async function readDashboardSummary(
 db:Database,options:DashboardSummaryOptions,
 legacy:(scope:AuditScope,period:AuditPeriod,dimension:AuditDimension,scenario:AuditScenario,filter:AuditDashboardFilter)=>Promise<AuditDashboard>,
 scope:AuditScope,period:AuditPeriod,dimension:AuditDimension,scenario:AuditScenario,filter:AuditDashboardFilter,
):Promise<AuditDashboard&{unprojected_count:number}>{
 const projection=new DashboardEvidenceProjection();
 const outcome=await db.transaction<Outcome>(async client=>{
  const range=(await client.query<{start_at:string;watermark:string|null}>('SELECT start_at::text,watermark::text FROM business_archive.security_audit_settings WHERE singleton')).rows[0];
  const covered={start:Date.parse(range.start_at),end:range.watermark?Date.parse(range.watermark):NaN};

  if(!await dashboardIndexServes(client,period))return {fallback:await countUnprojected(client,scope,period,options.unprojectedLimit+1),reason:'projector_version'};
  const unprojected=await queryUnprojected(client,options.persistProjection,scope,period,options.unprojectedLimit+1,'ASC');
  if(unprojected.length>options.unprojectedLimit)return {fallback:unprojected.length,reason:'unprojected_limit'};
  const memory=new DashboardAccumulator(dimension,scenario,filter);
  unprojected.forEach((row,position)=>memory.addAt(row,projection,position*dashboardSeqStride));

  const pairs=memory.userPairs();
  // Hours the pre-aggregation can serve (design C21). Without any, the statements below read the whole period from the index.
  const plan=await planDashboardHours(client,period);
  const hours=plan.available.lo.length?plan:undefined;
  const {sql,args}=summarySql(scope,period,filter,dimension,scenario,{tenants:pairs.map(pair=>pair[0]),accounts:pairs.map(pair=>pair[1])},hours);
  const sqlSummary=(await client.query<{summary:SqlSummary}>(sql,args)).rows[0].summary;
  const rollup=hours?await readRollupSummary(client,scope,filter,dimension,scenario,hours.available):undefined;
  // Labels need first-occurrence numbers only where top_labels would break a tie by insertion order. Counts of all three parts decide which.
  const sqlLabels=new Map(sqlSummary.labels.map(item=>[item.label,item.count]));
  const tied=DashboardAccumulator.tiedTopLabels(new Map((rollup?.labels??[]).map(item=>[item.label,item.count])),sqlLabels,memory.labelCounts()).filter(label=>sqlLabels.has(label));
  let labelFirst:{label:string;id:string;ord:number}[]=[];
  if(tied.length){const query=labelFirstSql(scope,period,filter,dimension,scenario,tied,hours?.live);labelFirst=(await client.query<{label:string;id:string;ord:number}>(query.sql,query.args)).rows;}
  // Rank of every record that carries a sequence number, in the legacy read order (request_time, id) as the database compares them.
  const ids=new Set<string>(unprojected.map(row=>row.id));
  for(const part of [sqlSummary,...rollup?[rollup]:[]])for(const item of [...part.services,...part.risks,...part.categories])ids.add(item.first);
  for(const item of labelFirst)ids.add(item.id);
  for(const item of rollup?.labels??[])ids.add(item.first);
  for(const part of [sqlSummary,...rollup?[rollup]:[]]){
   if(part.observed.start)ids.add(part.observed.start.id);
   if(part.observed.end)ids.add(part.observed.end.id);
  }
  const rank=new Map((await client.query<{id:string}>('SELECT id FROM business_archive.security_audit_records WHERE id=ANY($1::text[]) ORDER BY request_time,id',[[...ids]])).rows.map((row,index)=>[row.id,index]));
  const seqOf=(id:string)=>{const value=rank.get(id);if(value===undefined)throw new Error('Dashboard record disappeared inside one snapshot: '+id);return value*dashboardSeqStride;};
  memory.remapSequences(seq=>seqOf(unprojected[Math.floor(seq/dashboardSeqStride)].id)+seq%dashboardSeqStride);
  const ordOf=new Map(labelFirst.map(item=>[item.label,seqOf(item.id)+item.ord]));
  const live=DashboardAccumulator.fromAggregates(dimension,scenario,filter,aggregatesOf(sqlSummary,sqlSummary.labels.map(item=>({label:item.label,count:item.count,seq:ordOf.get(item.label)})),sqlSummary.users.n-sqlSummary.users.overlap,seqOf));
  let indexed=live;
  if(rollup){
   // The users of the available hours are counted by the statement over the live hours (one union), so this part adds none.
   indexed=DashboardAccumulator.fromAggregates(dimension,scenario,filter,aggregatesOf(rollup,rollup.labels.map(item=>({label:item.label,count:item.count,seq:seqOf(item.first)+item.ord})),0,seqOf));
   indexed.mergeOrdered(live);
  }
  indexed.mergeOrdered(memory);
  return {result:{...indexed.output(period,covered),unprojected_count:unprojected.length}};
 },{readOnlySnapshot:true,statementTimeoutMs:options.readTimeoutMs});

 if('fallback' in outcome){
  console.warn(JSON.stringify({event:'dashboard_index_fallback',reason:outcome.reason,unprojected:outcome.fallback}));
  return {...await legacy(scope,period,dimension,scenario,filter),unprojected_count:outcome.fallback};
 }
 if(options.persistProjection)await projection.persist(db);
 return outcome.result;
}
