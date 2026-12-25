import type {AuditScope,AuditPeriod,AuditUserStats,AuditUserActivity,AuditSummaryPoint,AuditSummaryComparison,AuditMetricComparison} from '../../business/ports/security-audit.js';
import {auditRequestStage,auditInputServices,auditOutputServices} from '../../shared/security-audit-results.js';
/**
 * The SQL fragments and the pure post-processing shared by the direct read of the audit table (users.ts, the legacy implementation and the detail
 * read) and by the read of the user audit pre-aggregation (users-rollup.ts, PG9 design 3.4). A fragment is part of the definition of a column of
 * the pre-aggregation (user-rollup-build.ts), so its text must not change without raising USER_ROLLUP_VERSION.
 */
export const publication="r.service_code = 'card_publication_review'";
export const cloud=`NOT(${publication})`;
export const risk=`${cloud} AND r.risk_level IN ('high','medium','low')`;
export const sourceStats=`count(*) FILTER(WHERE ${cloud})::integer cloud_record_count,
 count(*) FILTER(WHERE ${publication})::integer publication_review_count,
 count(*) FILTER(WHERE ${publication} AND r.raw->>'status'='rejected')::integer publication_rejected_count`;
export const linked='r.account_id IS NOT NULL AND r.tenant_id IS NOT NULL';
export const input=`r.service_code IN (${auditInputServices.map(code=>`'${code}'`).join(',')})`;
export const output=`r.service_code IN (${auditOutputServices.map(code=>`'${code}'`).join(',')})`;
/** The visibility conditions every read of the user audit applies (the first three of scopeQuery). */
export const visibility=`r.reconciled_to IS NULL AND coalesce(r.raw->>'source','') NOT IN ('case_moderation_routing','frozen_work_coverage') AND r.raw->>'excluded_test_data' IS DISTINCT FROM 'true'`;
export function scopeQuery(scope:AuditScope,period:AuditPeriod){
 return {args:[period.start_at,period.end_at,scope.superadmin,scope.tenant_id??null] as unknown[],where:`WHERE ${visibility} AND r.request_time >= $1::timestamptz AND r.request_time < $2::timestamptz AND ($3 OR (r.tenant_id=$4 AND ${linked}))${scope.superadmin||scope.include_risk_profile?"":" AND r.risk_level IS DISTINCT FROM 'R4'"}`};
}
export const stats=`r.account_id,r.tenant_id,${sourceStats},count(*)::integer record_count,count(*) FILTER(WHERE ${risk})::integer risk_count,
 count(DISTINCT (r.request_time AT TIME ZONE 'Asia/Shanghai')::date)::integer active_days,max(r.request_time)::text last_detected_at,
 count(*) FILTER(WHERE ${input})::integer input_count,count(*) FILTER(WHERE ${output})::integer output_count,
 count(*) FILTER(WHERE ${cloud} AND NOT(${input}) AND NOT(${output}))::integer unknown_count`;
export type StatsRow=Omit<AuditUserStats,'risk_rate'|'top_labels'>;
export const identity=(tenant:string,account:string)=>JSON.stringify([tenant,account]);
export const top=(labels:Map<string,number>)=>[...labels].map(([label,count])=>({label,count})).sort((a,b)=>b.count-a.count||a.label.localeCompare(b.label)).slice(0,5);
/** The settings row the trends read: the range of the synced records. */
export interface AuditSettingsRange{start_at:string;watermark:string|null}
export interface ActivityDay{date:string;total:number;risk_count:number;cloud_count:number;active_users:number}
export interface ActivityService{service_code:string;total:number;risk_count:number}
/** The trend and the stages from the per-day and per-service rows of the records in scope (the part of the direct read that runs in JS). */
export function buildActivity(daily:ActivityDay[],services:ActivityService[],range:AuditSettingsRange,period:AuditPeriod,allImported:boolean):AuditUserActivity{
 const hasCloud=daily.some(row=>row.cloud_count>0);
 const days=new Map(daily.map(row=>[row.date,row]));
 const start=Date.parse(range.start_at),end=range.watermark?Date.parse(range.watermark):NaN;
 const trend=Array.from({length:period.days},(_,index)=>{const stamp=Date.parse(period.start_at)+index*86400000,date=new Date(stamp+8*3600000).toISOString().slice(0,10),day=days.get(date),complete=start<=stamp&&end>=stamp+86400000,observed=!!day||complete;return {date,total:day?.total??0,risk_count:allImported&&hasCloud?day?.risk_count??0:day?.cloud_count?day.risk_count:null,active_users:day?.active_users??0,observed:true,complete};});
 const stages=[{id:'input',name:'输入检测',total:0,risk_count:0},{id:'output',name:'输出检测',total:0,risk_count:0},{id:'unknown',name:'其他检测阶段',total:0,risk_count:0},{id:'card',name:'卡片发布审核',total:0,risk_count:0}];
 for(const service of services){const stage=stages.find(item=>item.id===(service.service_code==='card_publication_review'?'card':auditRequestStage(service.service_code)))!;stage.total+=service.total;stage.risk_count+=service.risk_count;}
 return {trend,stages};
}
function compareActivity(current:number|null,previous:number|null):AuditMetricComparison {
 if(current===null||previous===null)return {current,previous,delta:null,ratio:null,state:'unavailable'};
 const delta=current-previous;
 return {current,previous,delta,ratio:previous?delta/previous:null,state:delta===0?'same':previous===0?'new':delta>0?'up':'down'};
}
export interface SummaryDay{date:string;record_count:number;linked_count:number;unlinked_count:number;participant_count:number}
export interface SummaryWindow{period_key:string;record_count:number;linked_count:number;unlinked_count:number;participant_count:number}
/** The two seven-day windows of the comparison: the seven complete Beijing days before the selected end date and the seven before them, in epoch milliseconds. */
export function comparisonWindows(period:AuditPeriod){
 const end=Date.parse(period.end_at)-86400000;
 return {end,currentStart:end-7*86400000,previousStart:end-14*86400000};
}
/** The summary trend and the comparison from the per-day rows and the two windows (the part of the direct read that runs in JS). */
export function buildSummaryActivity(daily:SummaryDay[],windows:SummaryWindow[],range:AuditSettingsRange,period:AuditPeriod):{summary_trend:AuditSummaryPoint[];summary_comparison:AuditSummaryComparison}{
 const days=new Map(daily.map(row=>[row.date,row]));
 const coveredStart=Date.parse(range.start_at),coveredEnd=range.watermark?Date.parse(range.watermark):NaN;
 const summary_trend=Array.from({length:period.days},(_,index)=>{const stamp=Date.parse(period.start_at)+index*86400000,date=new Date(stamp+8*3600000).toISOString().slice(0,10),day=days.get(date),complete=coveredStart<=stamp&&coveredEnd>=stamp+86400000,observed=!!day||complete;return {date,record_count:observed?day?.record_count??0:null,linked_count:observed?day?.linked_count??0:null,unlinked_count:observed?day?.unlinked_count??0:null,participant_count:observed?day?.participant_count??0:null,observed,complete};});
 // Compare seven complete Beijing calendar days before the selected end date.
 const {end,currentStart,previousStart}=comparisonWindows(period);
 const current=windows.find(row=>row.period_key==='current'),previous=windows.find(row=>row.period_key==='previous');
 const currentComplete=coveredStart<=currentStart&&coveredEnd>=end,previousComplete=coveredStart<=previousStart&&coveredEnd>=currentStart;
 const metric=(key:'record_count'|'linked_count'|'unlinked_count'|'participant_count')=>compareActivity(currentComplete?current?.[key]??0:null,previousComplete?previous?.[key]??0:null);
 return {summary_trend,summary_comparison:{period:{current_start:new Date(currentStart).toISOString(),current_end:new Date(end).toISOString(),previous_start:new Date(previousStart).toISOString(),previous_end:new Date(currentStart).toISOString(),time_zone:'Asia/Shanghai'},record_count:metric('record_count'),linked_count:metric('linked_count'),unlinked_count:metric('unlinked_count'),participant_count:metric('participant_count')}};
}
