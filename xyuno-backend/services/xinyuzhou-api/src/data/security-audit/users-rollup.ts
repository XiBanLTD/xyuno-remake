import type {PoolClient} from 'pg';
import type {Database} from '../database.js';
import type {AuditPeriod,AuditRecord,AuditScope,AuditUserExport,AuditUserFilter,AuditUsers} from '../../business/ports/security-audit.js';
import {auditResultEvidence} from '../../shared/security-audit-results.js';
import {dashboardIndexServes,MAX_LIVE_RANGE_BRANCHES} from './dashboard-records.js';
import {planDashboardHours,type HourPlan,type HourRanges} from './dashboard-rollup-summary.js';
import {realtimeRiskEligibility,realtimeRiskUnit} from './user-risk-profile.js';
import {
 buildActivity,buildSummaryActivity,cloud,comparisonWindows,identity,input,linked,output,publication,risk,scopeQuery,top,visibility,
 type ActivityDay,type ActivityService,type AuditSettingsRange,type StatsRow,type SummaryDay,type SummaryWindow,
} from './users-sql.js';
/**
 * The user list and its export over the pre-aggregation of the user audit (PG9 design, 3.4 and 3.8; tables of migration 0049, built by
 * user-rollup-build.ts). The range R of the read is the period plus the 14 days before the end date that the comparison windows reach. Its hours are
 * split by planDashboardHours: the hours with a current pre-aggregation (the dashboard's conditions plus the user version) are read from the tables, the
 * others (Live) from the audit table with the fragments of users-sql.ts that the builder also uses. Both parts are read once, into one hash grouping per user
 * (`users`: the sums, and the days the user is active on as a bitmap), from which the list, the total and the page, the users of each day and the users of the
 * comparison windows come out, and into the same per-day cells (`cells`) of the summary, the trends and the stages. The JS post-processing is the one of the direct read (users-sql.ts). Statement by statement, each answer is the one of the direct read
 * over the same snapshot; users.ts keeps the direct read as the reference and for AUDIT_USERS_FORCE_LEGACY.
 */
const HOUR=3600000,DAY=86400000,BEIJING=8*HOUR,WINDOW_DAYS=15;
/**
 * work_mem of the transaction of the list and the export (SET LOCAL, so only these reads). The statement has no sort over the rows of the range: the users are
 * grouped by hash, which needs the hash table of the users of the period in memory (about 0.25 KB per user, 22 MB for 90,000 users); the planner takes the
 * hash only when it expects it to fit in hash_mem_multiplier (2) times work_mem, and with the default 4 MB it sorts the rows and spills 100 MB to disk instead.
 * A query uses what its nodes need, not the limit: a list of 90,000 users takes about 50 MB.
 */
const READ_WORK_MEM='64MB';
const beijingMidnight=(text:string)=>{const time=Date.parse(text);return Number.isFinite(time)&&(time+BEIJING)%DAY===0;};
/** Whether the read can use the pre-aggregation: a period of whole Beijing days (the hours are then whole UTC hours). */
export function preAggregatedPeriod(period:AuditPeriod){
 return beijingMidnight(period.start_at)&&beijingMidnight(period.end_at)&&period.days>=1&&Date.parse(period.end_at)-Date.parse(period.start_at)===period.days*DAY;
}
/** Start of the range R: the period start, or the start of the earlier comparison window when that is earlier (a period under 15 days). */
export const rangeStart=(period:AuditPeriod)=>new Date(Math.min(Date.parse(period.start_at),Date.parse(period.end_at)-WINDOW_DAYS*DAY)).toISOString();
const iso=(time:number)=>new Date(time).toISOString();
/** What can be read from the tables and what is read from the audit table, for the range R in the caller's snapshot. */
export async function planUserHours(client:PoolClient,period:AuditPeriod):Promise<HourPlan>{
 const start=rangeStart(period),range={...period,start_at:start};
 // The same judgement as the dashboard's: without a usable projection no hour is available and the whole range is Live (one pass over the audit table).
 if(!await dashboardIndexServes(client,range))return {available:{lo:[],hi:[]},live:{lo:[start],hi:[period.end_at]},hourly:{lo:[],hi:[]},days:{lo:[],hi:[]}};
 return planDashboardHours(client,range,true);
}
const clip=(ranges:HourRanges,start:string,end:string):HourRanges=>{
 const from=Date.parse(start),to=Date.parse(end),lo:string[]=[],hi:string[]=[];
 ranges.lo.forEach((value,index)=>{const a=Math.max(Date.parse(value),from),b=Math.min(Date.parse(ranges.hi[index]),to);if(a<b){lo.push(iso(a));hi.push(iso(b));}});
 return {lo,hi};
};
type Param=(value:unknown,type?:string)=>string;
function builder(){
 const args:unknown[]=[];
 const param:Param=(value,type='text')=>{args.push(value);return `$${args.length}::${type}`;};
 return {args,param};
}
const records='business_archive.security_audit_records';
/**
 * `FROM ... r` over the records of the given hour ranges, one range scan on the time index per range: a branch of a UNION ALL with its own pair of
 * parameters (the form the dashboard's Live_Hours use, see indexFromRanges), or two arrays above MAX_LIVE_RANGE_BRANCHES.
 */
function liveFrom(ranges:HourRanges,param:Param,columns:string){
 if(ranges.lo.length>MAX_LIVE_RANGE_BRANCHES)
  return `FROM unnest(${param(ranges.lo,'timestamptz[]')},${param(ranges.hi,'timestamptz[]')}) AS lv(lo,hi) JOIN ${records} r ON r.request_time>=lv.lo AND r.request_time<lv.hi`;
 return `FROM (${ranges.lo.map((lo,index)=>`SELECT ${columns} FROM ${records} WHERE request_time>=${param(lo,'timestamptz')} AND request_time<${param(ranges.hi[index],'timestamptz')}`).join(' UNION ALL ')}) r`;
}
/**
 * `FROM ... alias` over the rows of a pre-aggregation table whose `column` lies in the given disjoint ranges, one range scan per range: a branch of a UNION ALL with its
 * own pair of parameters, like liveFrom. The conditions that follow in the caller's WHERE are pushed into every branch. Joining the table to `unnest(lo, hi)` on
 * `column >= lo AND column < hi` instead reads well with one range and, with two or more, lets the planner materialize the whole table (96 MB at 1.35 million rows,
 * measured with a dirty hour in the middle of the period) and scan it once per range; above MAX_LIVE_RANGE_BRANCHES ranges the arrays are the way to keep the statement small.
 */
function rangeFrom(table:string,column:string,ranges:{lo:string[];hi:string[]},type:string,param:Param,alias:string){
 if(ranges.lo.length>MAX_LIVE_RANGE_BRANCHES)
  return `FROM unnest(${param(ranges.lo,type+'[]')},${param(ranges.hi,type+'[]')}) AS a(lo,hi) JOIN ${table} ${alias} ON ${alias}.${column}>=a.lo AND ${alias}.${column}<a.hi`;
 return `FROM (${ranges.lo.map((lo,index)=>`SELECT * FROM ${table} WHERE ${column}>=${param(lo,type)} AND ${column}<${param(ranges.hi[index],type)}`).join(' UNION ALL ')}) ${alias}`;
}
const recordColumns='id,request_time,service_code,tenant_id,account_id,risk_level,raw,link_evidence,conversation_id,reconciled_to,labels,scan_result';
const r4Visible=(scope:AuditScope)=>scope.superadmin===true||scope.include_risk_profile===true;
/** The conditions of the direct read except the period: visibility, the tenant of a tenant role (linked records only) and the R4 rule. */
const liveWhere=(scope:AuditScope,param:Param)=>
 `${visibility}${scope.superadmin?'':` AND (r.tenant_id=${param(scope.tenant_id??null)} AND ${linked})`}${r4Visible(scope)?'':" AND r.risk_level IS DISTINCT FROM 'R4'"}`;
/** The same scope on the columns of a pre-aggregated row (tenant and R4 flag). */
const tableScope=(scope:AuditScope,alias:string,param:Param)=>
 [...(scope.superadmin?[]:[`${alias}.tenant_id=${param(scope.tenant_id??null)}`]),...(r4Visible(scope)?[]:[`NOT ${alias}.r4`])];
const where=(conditions:string[])=>conditions.length?` WHERE ${conditions.join(' AND ')}`:'';
const userColumns=(alias:string)=>['record_count','risk_count','cloud_count','publication_count','rejected_count','input_count','output_count','unknown_count','realtime_count','last_time'].map(column=>`${alias}.${column}`).join(',');
const beijingDate=(expression:string)=>`(${expression} AT TIME ZONE 'Asia/Shanghai')::date`;
const statKeys=['account_id','tenant_id','cloud_record_count','publication_review_count','publication_rejected_count','record_count','risk_count','active_days','last_detected_at','input_count','output_count','unknown_count'] as const;
const orderBy='record_count DESC,risk_count DESC,tenant_id,account_id';
const rowOf=(row:Record<string,unknown>)=>Object.fromEntries(statKeys.map(key=>[key,row[key]])) as unknown as StatsRow;

interface Main{
 summary:Record<string,number>;participant_count:number;daily:ActivityDay[];daily_linked:ActivityDay[];services:ActivityService[];services_linked:ActivityService[];
 summary_daily:SummaryDay[];windows:SummaryWindow[];publication_status:{status:string;count:number}[];total:number;page:Record<string,unknown>[];
}
/** Bits of the days [from, to) of a range, counted from its first day, that fall in word `k` of 62 days (a bigint holds 62 positive bits). */
const wordMask=(k:number,from:number,to:number)=>{
 const lo=Math.max(from,62*k)-62*k,hi=Math.min(to,62*k+62)-62*k;
 return hi>lo?(1n<<BigInt(hi))-(1n<<BigInt(lo)):0n;
};
/**
 * The statement of the list: `users` (one row per user of the range: the sums over the rows of the day tables, the hour tables and the Live records, and the days
 * on which the user has a row as a bitmap of the range, one bit per Beijing day, in words of 62 bits), `pu` (the users of the period), `grouped` (the users that
 * pass the search and the risk mode), and, for the page, `cells` (counts per day, linked, service and publication status, from the overview table and the Live
 * records), all answered as one JSON row. mode 'export' needs no cells and returns every user (no page) when there are at most `limit` of them.
 */
function mainStatement(scope:AuditScope,period:AuditPeriod,plan:HourPlan,filter:AuditUserFilter,mode:{page:true}|{limit:number}){
 const {args,param}=builder();
 const live=plan.live.lo.length>0;
 const ctes:string[]=[];
 if(live)ctes.push(`live AS MATERIALIZED (
  SELECT ${beijingDate('r.request_time')} AS day,r.request_time,r.tenant_id,r.account_id,(${linked}) AS linked,r.service_code,
   CASE WHEN ${publication} THEN COALESCE(r.raw->>'status','unknown') END AS pub_status,coalesce((${risk}),false) AS is_risk,coalesce((${cloud}),false) AS is_cloud,
   coalesce((${publication}),false) AS is_publication,coalesce((${publication} AND r.raw->>'status'='rejected'),false) AS is_rejected,
   coalesce((${input}),false) AS is_input,coalesce((${output}),false) AS is_output,coalesce((${realtimeRiskEligibility}),false) AS is_realtime
  ${liveFrom(plan.live,param,recordColumns)} WHERE ${liveWhere(scope,param)})`);
 // The range R of the read (the period plus the days the comparison windows reach back) in days, and the offset of a time in it. R starts and ends on Beijing midnights.
 const firstDay=Date.parse(rangeStart(period)),days=Math.round((Date.parse(period.end_at)-firstDay)/DAY),words=Math.ceil(days/62);
 const offsetOf=(time:number)=>Math.round((time-firstDay)/DAY);
 const rangeDay=beijingDate(param(rangeStart(period),'timestamptz'));
 const clipped=offsetOf(Date.parse(period.start_at))>0;
 // One row per (day, user) and source, all of them summed in `users`; the Beijing days a user is active on are not counted by a weight or a distinct but kept as a bitmap
 // (bit_or is idempotent, so the R4 and the non-R4 row of a day, and the rows of the hours of a day, set the same bit), from which the active days, the users of a day
 // and the users of the comparison windows are counted afterwards. A day that is not a whole day of the day table has no row in it (planDashboardHours), so
 // the sums of the day rows and of the hour rows never count a record twice.
 const rows:string[]=[];
 if(plan.days.lo.length)rows.push(`SELECT u.day-${rangeDay} AS off,u.tenant_id,u.account_id,${userColumns('u')}
   ${rangeFrom('business_archive.security_audit_user_days','day',plan.days,'date',param,'u')}${where(tableScope(scope,'u',param))}`);
 if(plan.hourly.lo.length)rows.push(`SELECT ${beijingDate('u.hour')}-${rangeDay} AS off,u.tenant_id,u.account_id,${userColumns('u')} ${rangeFrom('business_archive.security_audit_user_hours','hour',plan.hourly,'timestamptz',param,'u')}${where(tableScope(scope,'u',param))}`);
 if(live)rows.push(`SELECT day-${rangeDay} AS off,tenant_id,account_id,1 AS record_count,is_risk::integer AS risk_count,is_cloud::integer AS cloud_count,is_publication::integer AS publication_count,
   is_rejected::integer AS rejected_count,is_input::integer AS input_count,is_output::integer AS output_count,(is_cloud AND NOT is_input AND NOT is_output)::integer AS unknown_count,
   is_realtime::integer AS realtime_count,request_time AS last_time FROM live WHERE linked`);
 // Sums over the period only: with a range longer than the period (a period under 15 days) the rows before it count for the bitmap only.
 const total=(column:string)=>`sum(${column})${clipped?` FILTER(WHERE off>=${offsetOf(Date.parse(period.start_at))})`:''}`;
 const wordColumns=Array.from({length:words},(_,k)=>`bit_or(CASE WHEN off>=${62*k} AND off<${62*k+62} THEN 1::bigint<<(off-${62*k}) ELSE 0 END) AS w${k}`).join(',');
 ctes.push(`users AS MATERIALIZED (SELECT account_id,tenant_id,${total('cloud_count')}::integer cloud_record_count,${total('publication_count')}::integer publication_review_count,
   ${total('rejected_count')}::integer publication_rejected_count,${total('record_count')}::integer record_count,${total('risk_count')}::integer risk_count,
   (max(last_time)${clipped?` FILTER(WHERE off>=${offsetOf(Date.parse(period.start_at))})`:''})::text last_detected_at,${total('input_count')}::integer input_count,${total('output_count')}::integer output_count,
   ${total('unknown_count')}::integer unknown_count,${total('realtime_count')}::integer realtime_n,${wordColumns}
   FROM (${rows.join(' UNION ALL ')}) ud GROUP BY tenant_id,account_id)`);
 // The bits of a span of days: a condition on the bitmap words of `users`.
 const bits=(from:number,to:number)=>Array.from({length:words},(_,k)=>wordMask(k,from,to)).map((mask,k)=>mask?`(w${k}&${mask})<>0`:'').filter(Boolean).join(' OR ')||'false';
 const popcount=(from:number,to:number)=>Array.from({length:words},(_,k)=>`bit_count((w${k}&${wordMask(k,from,to)})::bit(64))`).join('+');
 // The users of the period, one row each.
 ctes.push(`pu AS MATERIALIZED (SELECT account_id,tenant_id,cloud_record_count,publication_review_count,publication_rejected_count,record_count,risk_count,
   (${popcount(offsetOf(Date.parse(period.start_at)),days)})::integer active_days,last_detected_at,input_count,output_count,unknown_count,realtime_n
   FROM users${clipped?` WHERE ${bits(offsetOf(Date.parse(period.start_at)),days)}`:''})`);
 const q=param(filter.q),mode_=param(filter.risk);
 ctes.push(`grouped AS MATERIALIZED (SELECT * FROM pu WHERE (${q}='' OR strpos(lower(account_id),lower(${q}))>0)
   AND (${mode_}='all' OR (${mode_}='risk' AND risk_count>0) OR (${mode_}='realtime' AND realtime_n>0)))`);
 const columns=statKeys.join(',');
 if(!('page' in mode)){
  const limit=param(mode.limit,'bigint');
  const sql=`WITH ${ctes.join(',\n')}
   SELECT jsonb_build_object('total',(SELECT count(*) FROM grouped),
    'page',(SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.record_count DESC,p.risk_count DESC,p.tenant_id,p.account_id),'[]'::jsonb)
      FROM (SELECT ${columns} FROM grouped WHERE (SELECT count(*) FROM grouped)<=${limit} ORDER BY ${orderBy}) p)) AS result`;
  return {sql,args};
 }
 // Cells of the summary, trends, stages and publication statuses.
 const periodStart=beijingDate(param(period.start_at,'timestamptz')),periodEnd=beijingDate(param(period.end_at,'timestamptz'));
 const cells:string[]=[];
 if(plan.available.lo.length)cells.push(`SELECT ${beijingDate('o.hour')} AS day,o.linked,o.service_code,o.pub_status,o.n,o.risk_n
   ${rangeFrom('business_archive.security_audit_user_overview','hour',plan.available,'timestamptz',param,'o')}${where([`o.level='${scope.superadmin?'all':'tenant'}'`,...tableScope(scope,'o',param)])}`);
 if(live)cells.push(`SELECT day,linked,service_code,pub_status,count(*)::integer n,count(*) FILTER(WHERE is_risk)::integer risk_n FROM live GROUP BY day,linked,service_code,pub_status`);
 ctes.push(`cells AS MATERIALIZED (SELECT day,linked,service_code,pub_status,sum(n)::integer n,sum(risk_n)::integer risk_n FROM (${cells.join(' UNION ALL ')}) x GROUP BY day,linked,service_code,pub_status)`);
 // Users per Beijing day of R: for each day the number of bitmaps with its bit set, all days in one pass over `users`; the sums come back as one array and are unnested by day.
 ctes.push(`dayusers AS MATERIALIZED (SELECT ${rangeDay}+(t.idx-1)::integer AS day,t.n FROM (SELECT ARRAY[${Array.from({length:days},(_,day)=>`sum(((w${Math.floor(day/62)}>>${day%62})&1)::integer)`).join(',')}] AS counts FROM users) s,
   unnest(s.counts) WITH ORDINALITY AS t(n,idx))`);
 const inPeriod=`day>=${periodStart} AND day<${periodEnd}`;
 const {previousStart,currentStart,end:windowEnd}=comparisonWindows(period);
 const previousDay=beijingDate(param(iso(previousStart),'timestamptz')),currentDay=beijingDate(param(iso(currentStart),'timestamptz')),windowEndDay=beijingDate(param(iso(windowEnd),'timestamptz'));
 const windowKey=`CASE WHEN day>=${currentDay} THEN 'current' ELSE 'previous' END`;
 const daily=(onlyLinked:boolean)=>`(SELECT coalesce(jsonb_agg(jsonb_build_object('date',to_char(c.day,'YYYY-MM-DD'),'total',c.total,'cloud_count',c.cloud_count,'risk_count',c.risk_count,'active_users',coalesce(u.n,0))),'[]'::jsonb)
   FROM (SELECT day,sum(n) total,coalesce(sum(n) FILTER(WHERE service_code<>'card_publication_review'),0) cloud_count,sum(risk_n) risk_count FROM cells WHERE ${inPeriod}${onlyLinked?' AND linked':''} GROUP BY day) c
   LEFT JOIN dayusers u ON u.day=c.day)`;
 const services=(onlyLinked:boolean)=>`(SELECT coalesce(jsonb_agg(jsonb_build_object('service_code',service_code,'total',total,'risk_count',risk_count)),'[]'::jsonb)
   FROM (SELECT service_code,sum(n) total,sum(risk_n) risk_count FROM cells WHERE ${inPeriod}${onlyLinked?' AND linked':''} GROUP BY service_code) s)`;
 const count=(condition:string)=>`coalesce(sum(n) FILTER(WHERE ${condition}),0)`;
 const sql=`WITH ${ctes.join(',\n')}
  SELECT jsonb_build_object(
   'summary',(SELECT jsonb_build_object('cloud_record_count',${count("service_code<>'card_publication_review'")},'publication_review_count',${count("service_code='card_publication_review'")},
     'publication_rejected_count',${count("service_code='card_publication_review' AND pub_status='rejected'")},'linked_cloud_record_count',${count("linked AND service_code<>'card_publication_review'")},
     'record_count',${count('true')},'linked_count',${count('linked')},'unlinked_count',${count('NOT linked')},
     'linked_risk_count',coalesce(sum(risk_n) FILTER(WHERE linked),0)) FROM cells WHERE ${inPeriod}),
   'participant_count',(SELECT count(*) FROM pu),
   'daily',${daily(false)},'daily_linked',${daily(true)},'services',${services(false)},'services_linked',${services(true)},
   'summary_daily',(SELECT coalesce(jsonb_agg(jsonb_build_object('date',to_char(c.day,'YYYY-MM-DD'),'record_count',c.record_count,'linked_count',c.linked_count,'unlinked_count',c.unlinked_count,'participant_count',coalesce(u.n,0))),'[]'::jsonb)
     FROM (SELECT day,sum(n) record_count,${count('linked')} linked_count,${count('NOT linked')} unlinked_count FROM cells WHERE ${inPeriod} GROUP BY day) c LEFT JOIN dayusers u ON u.day=c.day),
   'windows',(SELECT coalesce(jsonb_agg(jsonb_build_object('period_key',w.k,'record_count',w.record_count,'linked_count',w.linked_count,'unlinked_count',w.unlinked_count,'participant_count',coalesce(p.n,0))),'[]'::jsonb)
     FROM (SELECT ${windowKey} AS k,sum(n) record_count,${count('linked')} linked_count,${count('NOT linked')} unlinked_count FROM cells WHERE day>=${previousDay} AND day<${windowEndDay} GROUP BY 1) w
     LEFT JOIN (SELECT 'current' AS k,count(*) FILTER(WHERE ${bits(offsetOf(currentStart),offsetOf(windowEnd))})::integer n FROM users
       UNION ALL SELECT 'previous',count(*) FILTER(WHERE ${bits(offsetOf(previousStart),offsetOf(currentStart))})::integer FROM users) p ON p.k=w.k),
   'publication_status',(SELECT coalesce(jsonb_agg(jsonb_build_object('status',status,'count',count) ORDER BY status),'[]'::jsonb)
     FROM (SELECT COALESCE(pub_status,'unknown') AS status,sum(n)::integer AS count FROM cells WHERE service_code='card_publication_review' AND ${inPeriod} GROUP BY 1) x),
   'total',(SELECT count(*) FROM grouped),
   'page',(SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.record_count DESC,p.risk_count DESC,p.tenant_id,p.account_id),'[]'::jsonb)
     FROM (SELECT ${columns} FROM grouped ORDER BY ${orderBy} LIMIT ${param(filter.page_size,'bigint')} OFFSET ${param((filter.page-1)*filter.page_size,'bigint')}) p)) AS result`;
 return {sql,args};
}

const wantedUsers=(alias:string,wanted:string)=>
 `EXISTS(SELECT FROM jsonb_to_recordset(${wanted}::jsonb) AS wanted(tenant_id text,account_id text) WHERE wanted.tenant_id=${alias}.tenant_id AND wanted.account_id=${alias}.account_id)`;
/** Distinct realtime risk units per user of the period: the unit rows of the available hours and the eligible records of the Live hours (design 3.4, 5). */
async function realtimeHits(client:PoolClient,scope:AuditScope,period:AuditPeriod,plan:HourPlan,wanted:string){
 const parts:string[]=[];
 const available=clip(plan.available,period.start_at,period.end_at),live=clip(plan.live,period.start_at,period.end_at);
 const {args,param:p}=builder();
 const json=p(wanted,'jsonb');
 if(available.lo.length)parts.push(`SELECT u.tenant_id,u.account_id,u.unit ${rangeFrom('business_archive.security_audit_user_unit_hours','hour',available,'timestamptz',p,'u')} WHERE ${wantedUsers('u',json)}`);
 if(live.lo.length)parts.push(`SELECT r.tenant_id,r.account_id,${realtimeRiskUnit} AS unit ${liveFrom(live,p,recordColumns)}
   WHERE ${liveWhere(scope,p)} AND ${linked} AND (${realtimeRiskEligibility}) AND ${wantedUsers('r',json)}`);
 if(!parts.length)return new Map<string,number>();
 const rows=(await client.query<{tenant_id:string;account_id:string;n:number}>(
  `SELECT tenant_id,account_id,count(DISTINCT unit)::integer n FROM (${parts.join(' UNION ALL ')}) x GROUP BY tenant_id,account_id`,args)).rows;
 return new Map(rows.map(row=>[identity(row.tenant_id,row.account_id),row.n]));
}
interface LabelEntry{n:number;key:string;seq:number}
const timeKey=(expression:string)=>`to_char(${expression} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US')`;
/**
 * Top labels per user of the period: the label rows of the whole days and of the other available hours, merged in the database (counts add up, the first
 * occurrence is the earliest), and the labels of the Live records, read the way the direct read does (labelsFor). Labels are put into the map by first
 * occurrence, as the direct read meets them, so that labels that compare equal in `top` keep its order. The hours of the two parts are different hours,
 * so a time never ties across them and the time key alone orders entries that come from different parts.
 */
async function labelsOf(client:PoolClient,scope:AuditScope,period:AuditPeriod,plan:HourPlan,wanted:string){
 const entries=new Map<string,Map<string,LabelEntry>>();
 let seq=0;
 const add=(tenant:string,account:string,label:string,n:number,key:string)=>{
  const user=identity(tenant,account),own=entries.get(user)??new Map<string,LabelEntry>(),entry=own.get(label);
  if(entry){entry.n+=n;if(key<entry.key){entry.key=key;entry.seq=seq++;}}
  else own.set(label,{n,key,seq:seq++});
  entries.set(user,own);
 };
 {
  const {args,param}=builder();
  const json=param(wanted,'jsonb'),first=(column:string)=>`(array_agg(${column} ORDER BY first_time,first_id,first_ord))[1]`;
  const parts:string[]=[];
  const hourly=clip(plan.hourly,period.start_at,period.end_at);
  if(plan.days.lo.length){
   const startDay=beijingDate(param(period.start_at,'timestamptz')),endDay=beijingDate(param(period.end_at,'timestamptz'));
   parts.push(`SELECT u.tenant_id,u.account_id,u.label,u.n,u.first_time,u.first_id,u.first_ord ${rangeFrom('business_archive.security_audit_user_label_days','day',plan.days,'date',param,'u')}${where([`u.day>=${startDay}`,`u.day<${endDay}`,wantedUsers('u',json),...(r4Visible(scope)?[]:['NOT u.r4'])])}`);
  }
  if(hourly.lo.length)parts.push(`SELECT u.tenant_id,u.account_id,u.label,u.n,u.first_time,u.first_id,u.first_ord ${rangeFrom('business_archive.security_audit_user_label_hours','hour',hourly,'timestamptz',param,'u')}${where([wantedUsers('u',json),...(r4Visible(scope)?[]:['NOT u.r4'])])}`);
  if(parts.length){
   const rows=(await client.query<{tenant_id:string;account_id:string;label:string;n:number;key:string}>(
    `SELECT tenant_id,account_id,label,sum(n)::integer n,${timeKey(first('first_time'))} AS key FROM (${parts.join(' UNION ALL ')}) x GROUP BY tenant_id,account_id,label
     ORDER BY ${first('first_time')},${first('first_id')},${first('first_ord')}`,args)).rows;
   for(const row of rows)add(row.tenant_id,row.account_id,row.label,row.n,row.key);
  }
 }
 const live=clip(plan.live,period.start_at,period.end_at);
 if(live.lo.length){
  const {args,param}=builder();
  const json=param(wanted,'jsonb'),from=liveFrom(live,param,recordColumns),condition=`${liveWhere(scope,param)} AND ${linked} AND (${risk}) AND ${wantedUsers('r',json)}`;
  const cursor=param(null,'timestamptz'),id=param('');
  const sql=`SELECT r.id,r.request_time::text AS request_time,${timeKey('r.request_time')} AS key,r.labels,r.scan_result,r.raw,r.risk_level,r.tenant_id,r.account_id ${from}
   WHERE ${condition} AND (${cursor} IS NULL OR (r.request_time,r.id)>(${cursor},${id})) ORDER BY r.request_time,r.id LIMIT 1000`;
  const at=args.length-2;
  let after:string|null=null,afterId='';
  for(;;){
   args[at]=after;args[at+1]=afterId;
   const records=(await client.query<Pick<AuditRecord,'id'|'request_time'|'labels'|'scan_result'|'raw'|'risk_level'|'tenant_id'|'account_id'>&{key:string}>(sql,args)).rows;
   // Per user, a label is entered at its first occurrence (records come in the order of the time and id).
   for(const record of records){
    const counts=new Map<string,number>();
    for(const label of auditResultEvidence(record).labels)counts.set(label,(counts.get(label)??0)+1);
    for(const [label,n] of counts)add(record.tenant_id!,record.account_id!,label,n,record.key);
   }
   if(records.length<1000)break;
   after=records.at(-1)!.request_time;afterId=records.at(-1)!.id;
  }
 }
 const topLabels=new Map<string,ReturnType<typeof top>>();
 for(const [user,own] of entries){
  const ordered=[...own].sort(([,a],[,b])=>a.key<b.key?-1:a.key>b.key?1:a.seq-b.seq);
  topLabels.set(user,top(new Map(ordered.map(([label,entry])=>[label,entry.n]))));
 }
 return topLabels;
}

const wantedOf=(rows:StatsRow[])=>JSON.stringify(rows.map(row=>({tenant_id:row.tenant_id,account_id:row.account_id})));
const settingsOf=async(client:PoolClient)=>(await client.query<AuditSettingsRange>('SELECT start_at::text,watermark::text FROM business_archive.security_audit_settings WHERE singleton')).rows[0];
const riskRate=(row:StatsRow)=>row.cloud_record_count?row.risk_count/row.cloud_record_count:null;

export function readAuditUsersPreAggregated(db:Database,scope:AuditScope,period:AuditPeriod,filter:AuditUserFilter,statementTimeoutMs?:number):Promise<AuditUsers>{
 return db.transaction(async client=>{
  await client.query(`SET LOCAL work_mem='${READ_WORK_MEM}'`);
  const plan=await planUserHours(client,period);
  const range=await settingsOf(client);
  const {sql,args}=mainStatement(scope,period,plan,filter,{page:true});
  const data=(await client.query<{result:Main}>(sql,args)).rows[0].result;
  const page=data.page.map(rowOf);
  const wanted=wantedOf(page);
  const labels=page.length?await labelsOf(client,scope,period,plan,wanted):new Map<string,ReturnType<typeof top>>();
  const hits=page.length&&scope.include_risk_profile?await realtimeHits(client,scope,period,plan,wanted):new Map<string,number>();
  const items=page.map(row=>({...row,...(scope.include_risk_profile?{realtime_hit_count:hits.get(identity(row.tenant_id,row.account_id))??0}:{}),risk_rate:riskRate(row),top_labels:labels.get(identity(row.tenant_id,row.account_id))??[]}));
  const {where:unlinkedWhere,args:unlinkedArgs}=scopeQuery(scope,period);
  const unlinked_recent=scope.superadmin?(await client.query<Pick<AuditRecord,'id'|'request_time'|'service_code'|'risk_level'|'detection_request_id'>>(
   `SELECT r.id,r.request_time::text,r.service_code,r.risk_level,r.detection_request_id FROM ${records} r ${unlinkedWhere} AND NOT(${linked}) ORDER BY r.request_time DESC,r.id LIMIT 8`,unlinkedArgs)).rows:[];
  const s=data.summary;
  const summary={cloud_record_count:s.cloud_record_count,publication_review_count:s.publication_review_count,publication_rejected_count:s.publication_rejected_count,
   linked_cloud_record_count:s.linked_cloud_record_count,record_count:s.record_count,linked_count:s.linked_count,unlinked_count:s.unlinked_count,
   participant_count:data.participant_count,linked_risk_count:s.linked_risk_count};
  const overall=buildActivity(data.daily,data.services,range,period,true);
  return {
   overall_trend:overall.trend,cloud_stages:overall.stages.filter(stage=>stage.id!=='card'),
   publication_status:data.publication_status.map(({status,count})=>({status,count})),unlinked_recent,
   ...buildSummaryActivity(data.summary_daily,data.windows,range,period),
   items,total:data.total,page:filter.page,page_size:filter.page_size,
   summary:{...summary,risk_rate:summary.linked_cloud_record_count?summary.linked_risk_count/summary.linked_cloud_record_count:null},
   ...buildActivity(data.daily_linked,data.services_linked,range,period,false),
  };
 },{readOnlySnapshot:true,statementTimeoutMs});
}

export function readAuditUserExportPreAggregated(db:Database,scope:AuditScope,period:AuditPeriod,filter:AuditUserFilter,limit:number,statementTimeoutMs?:number):Promise<{items:AuditUserExport[];total:number}>{
 return db.transaction(async client=>{
  await client.query(`SET LOCAL work_mem='${READ_WORK_MEM}'`);
  const plan=await planUserHours(client,period);
  const {sql,args}=mainStatement(scope,period,plan,filter,{limit});
  const data=(await client.query<{result:{total:number;page:Record<string,unknown>[]}}>(sql,args)).rows[0].result;
  if(data.total>limit)return {items:[],total:data.total};
  const rows=data.page.map(rowOf);
  const hits=rows.length&&scope.include_risk_profile?await realtimeHits(client,scope,period,plan,wantedOf(rows)):new Map<string,number>();
  return {items:rows.map(row=>({...row,...(scope.include_risk_profile?{realtime_hit_count:hits.get(identity(row.tenant_id,row.account_id))??0}:{}),risk_rate:riskRate(row)})),total:data.total};
 },{readOnlySnapshot:true,statementTimeoutMs});
}
