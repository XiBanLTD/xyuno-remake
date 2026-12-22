import {DashboardEvidenceProjection,dashboardProjectionColumns,dashboardProjectionJoin,type DashboardProjectionRow} from './dashboard-projection.js';
import {reconcileActiveAudit} from './reconciliation.js';
import {dashboardCategories,dashboardRiskCategories,dashboardTechnicalState} from './dashboard-filter.js';
import {reviewEvidenceMatch} from './risk-reviews.js';
import {dashboardMatches,dashboardRisk,dashboardSource,dashboardStage,dashboardWorkDetection} from './dashboard-filter.js';
import type {AuditDashboardFilter,AuditDashboardRecordFilter,AuditDashboardRecord} from '../../business/ports/security-audit.js';
import {readAuditUsers,readAuditUser,readAuditUserExport} from './users.js';
import {auditDimensions,auditRequestStage} from '../../shared/security-audit-results.js';
import {randomUUID} from 'node:crypto';
import type {Database} from '../database.js';
import type {AuditState,AuditSettingsChange,AuditRecord,AuditScope,AuditStore,AuditFilter,AuditLease,AuditPeriod,AuditDimension,AuditScenario,AuditUserFilter,AuditRecordExport} from '../../business/ports/security-audit.js';
const detectionVisibility = "reconciled_to IS NULL AND coalesce(raw->>'source','') NOT IN ('case_moderation_routing','frozen_work_coverage')";
const stateColumns=`revision,enabled,start_at::text,interval_minutes,schedule_mode,daily_time,watermark::text,window_start::text,window_end::text,window_target_end::text,next_page,status,last_error,last_success_at::text,next_run_at::text`;
const nextDaily=(time:string)=>`((now() AT TIME ZONE 'Asia/Shanghai')::date + ${time}::text::time + CASE WHEN (now() AT TIME ZONE 'Asia/Shanghai')::time >= ${time}::text::time THEN interval '1 day' ELSE interval '0 day' END) AT TIME ZONE 'Asia/Shanghai'`;
const recordColumns=`id,detection_request_id,service_code,bailian_request_id,data_id,provider_account_id,request_time::text,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id,card_id,conversation_id,link_evidence`;
export class PgAuditStore implements AuditStore {
 /** readTimeoutMs is set only by the business-admin composition root; background sync and other roles leave it unset. */
 constructor(private readonly db:Database,private readonly accessDb:Database=db,private readonly readTimeoutMs?:number){}
 async recordAccess(actor:string,tenant:string|null,kind:string,target:string|null,rowCount:number){
  await this.accessDb.query(`INSERT INTO business_archive.moderation_audit_access(actor_id,tenant_id,access_kind,target,row_count)
    VALUES($1,$2,$3,$4,$5)`,[actor,tenant,kind,target,rowCount]);
 }
 async read(){return (await this.db.query<AuditState>(`SELECT ${stateColumns} FROM business_archive.security_audit_settings WHERE singleton`)).rows[0];}
 async statistics(period?:AuditPeriod,scope?:AuditScope){
  return this.db.transaction(async client=>{
   await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
   const source="CASE raw->'provenance'->>'kind' WHEN 'historical_snapshot' THEN 'historical' WHEN 'synthetic' THEN 'synthetic' ELSE 'other' END";
   const conditions=[detectionVisibility,"COALESCE(raw->>'excluded_test_data','false') <> 'true'"],args:unknown[]=[];
   if(period){args.push(period.start_at,period.end_at);conditions.push('request_time >= $1::timestamptz AND request_time < $2::timestamptz');}
   if(scope&&!scope.superadmin){args.push(scope.tenant_id);conditions.push(`tenant_id=$${args.length}`);}
   const visible=conditions.join(' AND ');
   const summary=(await client.query(`SELECT count(*)::int AS total,count(*) FILTER(WHERE (${source})='historical')::int AS historical_count,count(*) FILTER(WHERE (${source})='synthetic')::int AS synthetic_count,count(*) FILTER(WHERE (${source})='other')::int AS other_count,min(request_time)::text AS observed_start,max(request_time)::text AS observed_end FROM business_archive.security_audit_records WHERE ${visible}`,args)).rows[0];
   const daily=(await client.query<{date:string;historical_count:number;synthetic_count:number;other_count:number}>(`SELECT (request_time AT TIME ZONE 'Asia/Shanghai')::date::text AS date,count(*) FILTER(WHERE (${source})='historical')::int AS historical_count,count(*) FILTER(WHERE (${source})='synthetic')::int AS synthetic_count,count(*) FILTER(WHERE (${source})='other')::int AS other_count FROM business_archive.security_audit_records WHERE ${visible} ${period?'':"AND request_time >= ((now() AT TIME ZONE 'Asia/Shanghai')::date-29) AT TIME ZONE 'Asia/Shanghai'"} GROUP BY 1 ORDER BY 1`,args)).rows;
   const sync_trend=(await client.query<{bucket_start:string;synced_count:number}>(`SELECT date_trunc('hour',first_synced_at)::text AS bucket_start,count(*)::int AS synced_count FROM business_archive.security_audit_records WHERE ${visible} AND first_synced_at >= now()-interval '24 hours' GROUP BY 1 ORDER BY 1`,args)).rows;
   return {total:Number(summary.total),historical_count:Number(summary.historical_count),synthetic_count:Number(summary.synthetic_count),other_count:Number(summary.other_count),observed_start:summary.observed_start as string|null,observed_end:summary.observed_end as string|null,daily,sync_trend};
  },{statementTimeoutMs:this.readTimeoutMs});
 }
 async change(input:AuditSettingsChange,actor:string){return (await this.db.query<AuditState>(`UPDATE business_archive.security_audit_settings SET revision=revision+1,enabled=$2,start_at=$3,interval_minutes=$4,updated_by=$5,schedule_mode=$6,daily_time=$7,next_run_at=CASE WHEN $6='daily' THEN ${nextDaily('$7')} ELSE now() END,
 watermark=CASE WHEN start_at<>$3::timestamptz THEN NULL ELSE watermark END,window_start=CASE WHEN start_at<>$3::timestamptz THEN NULL ELSE window_start END,window_end=CASE WHEN start_at<>$3::timestamptz THEN NULL ELSE window_end END,window_target_end=CASE WHEN start_at<>$3::timestamptz THEN NULL ELSE window_target_end END,next_page=CASE WHEN start_at<>$3::timestamptz THEN 1 ELSE next_page END,status='idle',last_error=NULL
 WHERE singleton AND revision=$1 AND (lease_until IS NULL OR lease_until<now()) RETURNING ${stateColumns}`,[input.revision,input.enabled,input.start_at,input.interval_minutes,actor,input.schedule_mode??'interval',input.daily_time??'02:00'])).rows[0];}
 claim(manual:boolean){return this.db.transaction(async client=>{const state=(await client.query<AuditState>(`SELECT ${stateColumns} FROM business_archive.security_audit_settings WHERE singleton AND (lease_until IS NULL OR lease_until<now()) AND ($1 OR (enabled AND next_run_at<=now())) FOR UPDATE`,[manual])).rows[0];if(!state)return null;
  const end=state.window_end??new Date(Math.min(Date.now()-120000,Date.parse(state.watermark??state.start_at)+3600000)).toISOString();
  const start=state.window_start??new Date(Math.max(Date.parse(state.start_at),Date.parse(state.watermark??state.start_at)-(state.watermark?120000:0))).toISOString();
  if(Date.parse(end)<=Date.parse(start))return null;
  const id=randomUUID();await client.query(`UPDATE business_archive.security_audit_settings SET lease_id=$1,lease_until=now()+interval '90 seconds',status='running',last_error=NULL,window_start=$2,window_end=$3,window_target_end=COALESCE(window_target_end,$3) WHERE singleton`,[id,start,end]);return {id,state,start,end,page:state.next_page};});}
 async shrink(lease:AuditLease,end:string){await this.db.query(`UPDATE business_archive.security_audit_settings SET window_end=$2,next_page=1,status='idle',lease_id=NULL,lease_until=NULL,next_run_at=now() WHERE singleton AND lease_id=$1`,[lease.id,end]);}
 finish(lease:AuditLease,items:AuditRecord[],last:boolean){return this.db.transaction(async client=>{
  const lock=await client.query('SELECT singleton FROM business_archive.security_audit_settings WHERE singleton AND lease_id=$1 FOR UPDATE',[lease.id]);if(!lock.rowCount)throw Error('Security audit sync lease lost');
  for(const item of items){const reconcile=await reconcileActiveAudit(client,item);await client.query(`INSERT INTO business_archive.security_audit_records(${recordColumns.replace('request_time::text','request_time')}) VALUES(${Array.from({length:18},(_,i)=>'$'+(i+1)).join(',')}) ON CONFLICT(id) DO UPDATE SET raw=excluded.raw,risk_level=excluded.risk_level,labels=excluded.labels,suggestion=excluded.suggestion,content=excluded.content,scan_result=excluded.scan_result,last_synced_at=now(),(account_id,tenant_id,card_id,conversation_id,link_evidence)=(SELECT CASE WHEN matches THEN COALESCE(excluded.account_id,security_audit_records.account_id) ELSE security_audit_records.account_id END,CASE WHEN matches THEN COALESCE(excluded.tenant_id,security_audit_records.tenant_id) ELSE security_audit_records.tenant_id END,CASE WHEN matches THEN COALESCE(excluded.card_id,security_audit_records.card_id) ELSE security_audit_records.card_id END,CASE WHEN matches THEN COALESCE(excluded.conversation_id,security_audit_records.conversation_id) ELSE security_audit_records.conversation_id END,CASE WHEN matches THEN COALESCE(excluded.link_evidence,security_audit_records.link_evidence) ELSE security_audit_records.link_evidence END
    FROM (SELECT (security_audit_records.account_id IS NULL OR security_audit_records.account_id=excluded.account_id) AND
    (security_audit_records.tenant_id IS NULL OR security_audit_records.tenant_id=excluded.tenant_id) AS matches) scope)`,[item.id,item.detection_request_id,item.service_code,item.bailian_request_id,item.data_id,item.provider_account_id,item.request_time,item.risk_level,item.labels,item.suggestion,item.content,item.scan_result,item.raw,item.account_id,item.tenant_id,item.card_id,item.conversation_id,item.link_evidence]);await reconcile?.();}
  await client.query(`UPDATE business_archive.security_audit_settings SET watermark=CASE WHEN $2 THEN GREATEST(watermark,window_end) ELSE watermark END,window_start=CASE WHEN $2 THEN CASE WHEN window_end<window_target_end THEN window_end ELSE NULL END ELSE window_start END,window_end=CASE WHEN $2 THEN CASE WHEN window_end<window_target_end THEN window_target_end ELSE NULL END ELSE window_end END,window_target_end=CASE WHEN $2 AND window_end>=window_target_end THEN NULL ELSE window_target_end END,next_page=CASE WHEN $2 THEN 1 ELSE next_page+1 END,status='idle',last_success_at=now(),lease_id=NULL,lease_until=NULL,next_run_at=CASE WHEN $2 AND window_end>=window_target_end AND window_end>=now()-interval '3 minutes' THEN CASE WHEN schedule_mode='daily' THEN ${nextDaily('daily_time')} ELSE now()+interval_minutes*interval '1 minute' END ELSE now() END WHERE singleton AND lease_id=$1`,[lease.id,last]);
 });}
 async fail(lease:AuditLease,code:string){await this.db.query(`UPDATE business_archive.security_audit_settings SET status='failed',last_error=$2,lease_id=NULL,lease_until=NULL,next_run_at=now()+interval '1 minute' WHERE singleton AND lease_id=$1`,[lease.id,code]);}
 private filter(scope:AuditScope,filter?:AuditFilter){const args:unknown[]=[];const conditions:string[]=[detectionVisibility,"COALESCE(raw->>'excluded_test_data','false') <> 'true'"];const add=(sql:string,value:unknown)=>{args.push(value);conditions.push(sql.replaceAll('?',String(args.length)));};if(!scope.superadmin)add('tenant_id=$?',scope.tenant_id);if(!scope.include_risk_profile)conditions.push("risk_level IS DISTINCT FROM 'R4'");if(filter){if(filter.kind==='conversation_content')conditions.push("service_code NOT IN ('card_security_check','card_publication_review') AND raw->>'source' IS DISTINCT FROM 'frozen_work_moderation'");if(filter.kind==='card')conditions.push("(service_code='card_publication_review' OR raw->>'source'='frozen_work_moderation')");if(filter.kind==='card_context')conditions.push('card_id IS NOT NULL');if(filter.kind==='conversation')conditions.push('conversation_id IS NOT NULL');if(filter.q)add(`(detection_request_id ILIKE '%'||$?||'%' OR bailian_request_id ILIKE '%'||$?||'%' OR account_id ILIKE '%'||$?||'%' OR card_id ILIKE '%'||$?||'%')`,filter.q);if(filter.risk_level)add('risk_level=$?',filter.risk_level);if(filter.linked==='true')conditions.push('account_id IS NOT NULL');if(filter.linked==='false')conditions.push('account_id IS NULL');}return {where:conditions.length?'WHERE '+conditions.join(' AND '):'',args};}
 async list(scope:AuditScope,filter:AuditFilter){const {where,args}=this.filter(scope,filter);return this.db.transaction(async client=>{const total=Number((await client.query(`SELECT count(*) FROM business_archive.security_audit_records ${where}`,args)).rows[0].count);const values=[...args,filter.page_size,(filter.page-1)*filter.page_size];const items=(await client.query<AuditRecord>(`SELECT ${recordColumns} FROM business_archive.security_audit_records ${where} ORDER BY request_time DESC,id LIMIT $${args.length+1} OFFSET $${args.length+2}`,values)).rows;return {items,total,page:filter.page,page_size:filter.page_size};},{readOnlySnapshot:true,statementTimeoutMs:this.readTimeoutMs});}
 async detail(scope:AuditScope,id:string){return (await this.db.query<AuditRecord>(`SELECT ${recordColumns} FROM business_archive.security_audit_records WHERE id=$1 AND ($2 OR tenant_id=$3) AND reconciled_to IS NULL AND COALESCE(raw->>'excluded_test_data','false') <> 'true' AND ($4 OR risk_level IS DISTINCT FROM 'R4')`,[id,scope.superadmin,scope.tenant_id??null,scope.include_risk_profile===true])).rows[0];}
 async dashboardRecords(scope:AuditScope,period:AuditPeriod,filter:AuditDashboardRecordFilter,limit?:number){
  const projection=new DashboardEvidenceProjection();
  const persisted=this.db===this.accessDb;
  const columns=persisted?dashboardProjectionColumns:`${recordColumns.replace(',content,',",CASE WHEN content IS NOT NULL AND content<>'' THEN '1' END AS content,")},NULL::text dashboard_revision,NULL::jsonb dashboard_projection`;
  const join=persisted?dashboardProjectionJoin:'';
  const result=await this.db.transaction(async client=>{
   let cursorTime:string|null=null,cursorId='',total=0;
   const items:AuditDashboardRecord[]=[];
   for(;;){
    const rows:DashboardProjectionRow[]=(await client.query<DashboardProjectionRow>(`
     SELECT ${columns}
     FROM business_archive.security_audit_records ${join}
     WHERE ${detectionVisibility} AND COALESCE(raw->>'excluded_test_data','false') <> 'true'
      AND request_time >= $1::timestamptz AND request_time < $2::timestamptz
      AND ($3 OR tenant_id=$4)
      AND ($5::timestamptz IS NULL OR (request_time,id)<($5::timestamptz,$6::text))
      AND ($7 OR risk_level IS DISTINCT FROM 'R4')
     ORDER BY security_audit_records.request_time DESC,id DESC LIMIT 1000`,
     [period.start_at,period.end_at,scope.superadmin,scope.tenant_id??null,cursorTime,cursorId,scope.include_risk_profile===true])).rows;
    for(const record of rows){
     if(!dashboardMatches(record,filter))continue;
     const manual=record.service_code==='card_publication_review';
     const work=dashboardWorkDetection(record);
     const card=manual||work;
     const evidence=projection.read(record);
     const dimensionRisk=filter.dimension==='all'?undefined:evidence.dimensions.get(filter.dimension);
     const stage=dashboardStage(record)??auditRequestStage(record.service_code);
     if(card){
      if(filter.scenario!=='card'||filter.dimension!=='all'&&(manual||record.raw.modality!==filter.dimension))continue;
     }else{
      if(filter.scenario==='card'||filter.scenario!=='all'&&stage!==filter.scenario)continue;
      if(filter.dimension!=='all'&&dimensionRisk===undefined)continue;
     }
     const risk=!manual&&((filter.dimension==='all'||work)?dashboardRisk(record):dimensionRisk===true);
     if(filter.metric==='risk'&&!risk)continue;
     if(filter.risk_category){
      const labels=filter.dimension==='all'?evidence.labels:[...(evidence.dimension_labels.get(filter.dimension)??[])];
      if(!dashboardCategories(labels).includes(filter.risk_category))continue;
     }
     const index=total++;
     if(limit?items.length>=limit:index<(filter.page-1)*filter.page_size||items.length>=filter.page_size)continue;
     const metadata=(key:string)=>typeof record.raw[key]==='string'?record.raw[key] as string:
      typeof record.raw[key]==='number'?String(record.raw[key]):null;
     items.push({
      id:record.id,request_time:record.request_time,service_code:record.service_code,
      risk_level:record.risk_level,tenant_id:record.tenant_id,account_id:record.account_id,
      audit_source:dashboardSource(record),model_id:metadata('model_id'),
      model_version:metadata('model_version'),policy_ref:metadata('policy_ref'),
      policy_version:metadata('policy_version'),review_state:null,risk_review_id:null,
     });
    }
    if(rows.length<1000)break;
    cursorTime=rows.at(-1)!.request_time;
    cursorId=rows.at(-1)!.id;
   }
   if(scope.include_risk_profile&&items.length){
    type Review={audit_record_id:string;id:string;state:string};
    const reviews=(await client.query<Review>(`
     SELECT r.audit_record_id,r.id,r.state
     FROM business_archive.risk_reviews r
     JOIN business_archive.security_audit_records a ON ${reviewEvidenceMatch}
     WHERE a.id=ANY($1::text[]) AND ($2 OR a.tenant_id=$3)`,
     [items.map(item=>item.id),scope.superadmin,scope.tenant_id??null])).rows;
    // A second match makes the association ambiguous, regardless of its state.
    const uniqueReviews=new Map<string,Review|null>();
    for(const review of reviews){
     uniqueReviews.set(review.audit_record_id,uniqueReviews.has(review.audit_record_id)?null:review);
    }
    for(const item of items){
     const review=uniqueReviews.get(item.id);
     if(review){item.review_state=review.state;item.risk_review_id=review.id;}
    }
   }
   return {items,total,page:filter.page,page_size:filter.page_size};
  },{readOnlySnapshot:true,statementTimeoutMs:this.readTimeoutMs});
  if(persisted)await projection.persist(this.db);
  return result;
 }
 async dashboard(scope:AuditScope,period:AuditPeriod,dimension:AuditDimension='all',scenario:AuditScenario='all',filter:AuditDashboardFilter={}){
  const projection=new DashboardEvidenceProjection();
  const persisted=this.db===this.accessDb;
  const columns=persisted?dashboardProjectionColumns:`${recordColumns.replace(',content,',",CASE WHEN content IS NOT NULL AND content<>'' THEN '1' END AS content,")},NULL::text dashboard_revision,NULL::jsonb dashboard_projection`;
  const join=persisted?dashboardProjectionJoin:'';
  const result=await this.db.transaction(async client=>{
   const args=[period.start_at,period.end_at,scope.superadmin,scope.tenant_id??null];
   const where=`WHERE ${detectionVisibility} AND COALESCE(raw->>'excluded_test_data','false') <> 'true' AND request_time >= $1::timestamptz AND request_time < $2::timestamptz AND ($3 OR tenant_id=$4) AND ($7 OR risk_level IS DISTINCT FROM 'R4')`;
   const range=(await client.query<{start_at:string;watermark:string|null}>('SELECT start_at::text,watermark::text FROM business_archive.security_audit_settings WHERE singleton')).rows[0];
   const coveredStart=Date.parse(range.start_at),coveredEnd=range.watermark?Date.parse(range.watermark):NaN;
   const labels=new Map<string,number>();
   const categoryCounts=new Map(dashboardRiskCategories.map(c=>[c.id,{...c,labels:undefined,count:0,by_risk:{} as Record<string,number>}]));
   let technical_failed_count=0,technical_unknown_count=0,technical_confirmed_count=0;
   const uniqueUsers=new Set<string>();
   let categorized_risk_count=0,uncategorized_risk_count=0,multi_category_count=0;
   const dimensionCounts=new Map(auditDimensions.map(item=>[item.id,{total:0,risk_count:0}]));
   const daily=new Map<string,{date:string;total:number;risk_count:number}>();
   const services=new Map<string,{name:string;count:number;risk_count:number}>();
   const risks=new Map<string,number>();
   const stageCounts=new Map(['input','output','unknown'].map(id=>[id,{total:0,risk_count:0}]));
   let cardReviewCount=0,work_check_count=0,work_detection_count=0,work_risk_count=0;
   let total=0,risk_count=0,linked_count=0,card_context_count=0,conversation_count=0,with_content_count=0;
   let observed_start:string|null=null,observed_end:string|null=null;
   let cursorTime:string|null=null,cursorId='',invalid_scan_result_count=0;
   // Parse each stored result once within one tenant-scoped snapshot. A dimension is never inferred from another dimension's risk.
   for(;;){
    const rows:DashboardProjectionRow[]=(await client.query<DashboardProjectionRow>(`SELECT ${columns} FROM business_archive.security_audit_records ${join} ${where} AND ($5::timestamptz IS NULL OR (request_time,id)>($5::timestamptz,$6::text)) ORDER BY security_audit_records.request_time,id LIMIT 1000`,[...args,cursorTime,cursorId,scope.include_risk_profile===true])).rows;
    for(const row of rows){
     if(!dashboardMatches(row,filter))continue;
     const isCardReview=row.service_code==='card_publication_review';
     if(isCardReview){
      cardReviewCount++;
      if(scenario!=='card'||dimension!=='all')continue;
      total++;linked_count+=row.account_id?1:0;with_content_count+=row.content?1:0;
      observed_start??=row.request_time;observed_end=row.request_time;
      const day=new Date(Date.parse(row.request_time)+8*3600000).toISOString().slice(0,10);
      const bucket=daily.get(day)??{date:day,total:0,risk_count:0};bucket.total++;daily.set(day,bucket);
      continue;
     }
     const work=dashboardWorkDetection(row);
     if(work){
      work_check_count++;
      if(row.raw.status==='detected')work_detection_count++;
      if(dashboardRisk(row))work_risk_count++;
      if(scenario!=='card'||dimension!=='all'&&row.raw.modality!==dimension)continue;
     }
     const evidence=projection.read(row);
     for(const [id,risk] of evidence.dimensions){if(risk===undefined)continue;const count=dimensionCounts.get(id)!;count.total++;if(risk)count.risk_count++;}
     const dimensionRisk=dimension==='all'?undefined:evidence.dimensions.get(dimension);
     if(!work&&dimension!=='all'&&dimensionRisk===undefined)continue;
     const risk=dimension==='all'||work?dashboardRisk(row):dimensionRisk===true;
     if(!work){
      const stage=dashboardStage(row)??auditRequestStage(row.service_code),stageCount=stageCounts.get(stage)!;
      stageCount.total++;if(risk)stageCount.risk_count++;
      if(scenario==='card'||(scenario!=='all'&&stage!==scenario))continue;
     }
     total++;const technical=dashboardTechnicalState(row);if(technical==='failed')technical_failed_count++;else if(technical==='unknown')technical_unknown_count++;else technical_confirmed_count++;if(row.account_id&&row.tenant_id)uniqueUsers.add(JSON.stringify([row.tenant_id,row.account_id]));if(risk)risk_count++;if(row.account_id)linked_count++;if(row.card_id)card_context_count++;if(row.conversation_id)conversation_count++;if(row.content)with_content_count++;
     observed_start??=row.request_time;observed_end=row.request_time;
     if(evidence.invalid_scan_result)invalid_scan_result_count++;
     const day=new Date(Date.parse(row.request_time)+8*3600000).toISOString().slice(0,10);
     const bucket=daily.get(day)??{date:day,total:0,risk_count:0};bucket.total++;if(risk)bucket.risk_count++;daily.set(day,bucket);
     const service=services.get(row.service_code)??{name:row.service_code,count:0,risk_count:0};service.count++;if(risk)service.risk_count++;services.set(row.service_code,service);
     // Selected-dimension distribution intentionally reports risk/none, not the unrelated overall severity.
     const severity=dimension==='all'?row.risk_level??'unknown':risk?'risk':'none';risks.set(severity,(risks.get(severity)??0)+1);
     const selectedLabels=dimension==='all'?evidence.labels:[...(evidence.dimension_labels.get(dimension)??[])];
     if(risk){
      const categories=dashboardCategories(selectedLabels);
      if(categories.length)categorized_risk_count++;else uncategorized_risk_count++;
      if(categories.length>1)multi_category_count++;
      for(const id of categories){const c=categoryCounts.get(id)!;c.count++;c.by_risk[severity]=(c.by_risk[severity]??0)+1;}
     }
     for(const label of selectedLabels)labels.set(label,(labels.get(label)??0)+1);
    }
    if(rows.length<1000)break;
    cursorTime=rows.at(-1)!.request_time;cursorId=rows.at(-1)!.id;
   }
   const trend=Array.from({length:period.days},(_,i)=>{
    const start=Date.parse(period.start_at)+i*86400000,end=start+86400000;
    const date=new Date(start+8*3600000).toISOString().slice(0,10),day=daily.get(date);
    const complete=scenario!=='card'&&coveredStart<=start&&coveredEnd>=end,observed=!!day||complete;
    return {date,total:observed?day?.total??0:null,risk_count:observed?day?.risk_count??0:null,observed,complete};
   });
   const dimensions=auditDimensions.map(item=>{const count=dimensionCounts.get(item.id)!;return {...item,total:count.total||null,risk_count:count.total?count.risk_count:null};});
   const top_labels=[...labels].map(([label,count])=>({label,count})).sort((a,b)=>b.count-a.count||a.label.localeCompare(b.label)).slice(0,5);
   const by_service=[...services.values()].sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name));
   const by_risk=[...risks].map(([name,count])=>({name,count})).sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name));
   const stages=[{id:'input',name:'输入检测'},{id:'output',name:'输出检测'},{id:'unknown',name:'其他检测阶段'}].map(item=>({...item,...stageCounts.get(item.id)!,available:true}));
   return {work_check_count,work_detection_count,work_risk_count,technical_failed_count,technical_unknown_count,technical_confirmed_count,unique_user_count:uniqueUsers.size,risk_categories:[...categoryCounts.values()],categorized_risk_count,uncategorized_risk_count,multi_category_count,stages:[...stages,{id:'card',name:'卡片发布审核',total:cardReviewCount,risk_count:null,available:true}],total,risk_count,linked_count,unlinked_count:total-linked_count,by_service,by_risk,trend,top_labels,dimensions,observed_start,observed_end,with_content_count,missing_content_count:total-with_content_count,invalid_scan_result_count,association:{linked_count,unlinked_count:total-linked_count,card_context_count,conversation_count,card_content_count:scenario==='card'?total:0}};
  },{readOnlySnapshot:true,statementTimeoutMs:this.readTimeoutMs});
  if(persisted)await projection.persist(this.db);
  return result;
 }
 exportRecords(scope:AuditScope,filter:AuditFilter,limit:number){return this.db.transaction(async client=>{
  const {where,args}=this.filter(scope,filter);
  const total=Number((await client.query(`SELECT count(*)::integer total FROM business_archive.security_audit_records ${where}`,args)).rows[0].total);
  if(total>limit)return {items:[],total};
  const items=(await client.query<AuditRecordExport>(`SELECT id,request_time::text,service_code,risk_level,labels,suggestion,account_id,tenant_id,card_id,conversation_id FROM business_archive.security_audit_records ${where} ORDER BY request_time DESC,id`,args)).rows;
  return {items,total};
 },{readOnlySnapshot:true,statementTimeoutMs:this.readTimeoutMs});}
 exportUsers(scope:AuditScope,period:AuditPeriod,filter:AuditUserFilter,limit:number){return readAuditUserExport(this.db,scope,period,filter,limit,this.readTimeoutMs);}
 users(scope:AuditScope,period:AuditPeriod,filter:AuditUserFilter){return readAuditUsers(this.db,scope,period,filter,this.readTimeoutMs);}
 user(scope:AuditScope,period:AuditPeriod,accountId:string,tenantId:string){return readAuditUser(this.db,scope,period,accountId,tenantId,this.readTimeoutMs);}
}
