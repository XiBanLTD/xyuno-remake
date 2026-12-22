import type {AuditDashboardFilter,AuditDashboardRecordFilter,AuditDimension,AuditPeriod,AuditScenario} from '../../business/ports/security-audit.js';
import {auditDimensions,auditRequestStage} from '../../shared/security-audit-results.js';
import {dashboardCategories,dashboardMatches,dashboardRisk,dashboardRiskCategories,dashboardStage,dashboardTechnicalState,dashboardWorkDetection} from './dashboard-filter.js';
import type {DashboardEvidenceProjection,DashboardProjectionRow} from './dashboard-projection.js';

/** Supplies parsed evidence for a row. Called only for rows that already passed dashboardMatches, as the legacy loops did, so cache write-back is unchanged. */
export type DashboardEvidenceReader=Pick<DashboardEvidenceProjection,'read'>;

/** Row-level decision of the dashboard detail list. Shared by the legacy loop and by merging of unprojected records. */
export function matchesDashboardRecord(record:DashboardProjectionRow,filter:AuditDashboardRecordFilter,projection:DashboardEvidenceReader){
 if(!dashboardMatches(record,filter))return false;
 const manual=record.service_code==='card_publication_review';
 const work=dashboardWorkDetection(record);
 const card=manual||work;
 const evidence=projection.read(record);
 const dimensionRisk=filter.dimension==='all'?undefined:evidence.dimensions.get(filter.dimension);
 const stage=dashboardStage(record)??auditRequestStage(record.service_code);
 if(card){
  if(filter.scenario!=='card'||filter.dimension!=='all'&&(manual||record.raw.modality!==filter.dimension))return false;
 }else{
  if(filter.scenario==='card'||filter.scenario!=='all'&&stage!==filter.scenario)return false;
  if(filter.dimension!=='all'&&dimensionRisk===undefined)return false;
 }
 const risk=!manual&&((filter.dimension==='all'||work)?dashboardRisk(record):dimensionRisk===true);
 if(filter.metric==='risk'&&!risk)return false;
 if(filter.risk_category){
  const labels=filter.dimension==='all'?evidence.labels:[...(evidence.dimension_labels.get(filter.dimension)??[])];
  if(!dashboardCategories(labels).includes(filter.risk_category))return false;
 }
 return true;
}

type Count={total:number;risk_count:number};
type Daily={date:string;total:number;risk_count:number};
type Service={name:string;count:number;risk_count:number};
type CategoryCount=Omit<(typeof dashboardRiskCategories)[number],"labels">&{labels:undefined;count:number;by_risk:Record<string,number>};

const addCount=(target:Map<string,number>,key:string,count:number)=>target.set(key,(target.get(key)??0)+count);
const beijingDay=(time:string)=>new Date(Date.parse(time)+8*3600000).toISOString().slice(0,10);

const byCountThenName=(a:{label:string;count:number},b:{label:string;count:number})=>b.count-a.count||a.label.localeCompare(b.label);
/** Sequence numbers are position*stride+offset: the offset orders new labels inside one record, the position orders records. */
export const dashboardSeqStride=1_000_000;
const bySeq=(a:{seq?:number},b:{seq?:number})=>{const x=a.seq??Infinity,y=b.seq??Infinity;return x<y?-1:x>y?1:0;};
const categorySeqKey=(category:string,severity:string)=>`${category}\u0000${severity}`;

/** Summary quantities that SQL computed over indexed records. Applying them equals calling add() for every one of those records. */
export interface DashboardAggregates{
 /** seq is needed only for labels whose order can be observed (localeCompare ties); others may omit it. */
 labels:ReadonlyArray<{label:string;count:number;seq?:number}>;
 categories:ReadonlyArray<{id:string;by_risk:ReadonlyArray<{severity:string;count:number;seq:number}>}>;
 technical:{failed:number;unknown:number;confirmed:number};
 /** Users counted by SQL that the in-memory side (the other accumulator) does not know yet. */
 externalUsers:number;
 categorized:number;uncategorized:number;multi:number;
 dimensions:ReadonlyArray<{id:string;total:number;risk_count:number}>;
 stages:ReadonlyArray<{id:string;total:number;risk_count:number}>;
 daily:ReadonlyArray<{date:string;total:number;risk_count:number}>;
 services:ReadonlyArray<{name:string;count:number;risk_count:number;seq:number}>;
 risks:ReadonlyArray<{name:string;count:number;seq:number}>;
 cardReview:number;workCheck:number;workDetection:number;workRisk:number;
 total:number;risk_count:number;linked:number;cardContext:number;conversation:number;withContent:number;invalidScanResult:number;
 observedStart:{time:string;seq:number}|null;observedEnd:{time:string;seq:number}|null;
}

/**
 * Accumulates the dashboard summary one record at a time. Two accumulators built with the same dimension, scenario and
 * filter can be merged; the output equals that of one accumulator that saw both record sets. Feed records in
 * (request_time, id) order to keep by_risk key order identical to the legacy loop; merge appends the other side's new keys.
 */
export class DashboardAccumulator{
 private readonly labels=new Map<string,number>();
 private readonly categoryCounts=new Map<string,CategoryCount>(dashboardRiskCategories.map(c=>[c.id,{...c,labels:undefined,count:0,by_risk:{} as Record<string,number>}]));
 private technical_failed_count=0;private technical_unknown_count=0;private technical_confirmed_count=0;
 private readonly uniqueUsers=new Set<string>();
 private categorized_risk_count=0;private uncategorized_risk_count=0;private multi_category_count=0;
 private readonly dimensionCounts=new Map<string,Count>(auditDimensions.map(item=>[item.id,{total:0,risk_count:0}]));
 private readonly daily=new Map<string,Daily>();
 private readonly services=new Map<string,Service>();
 private readonly risks=new Map<string,number>();
 private readonly stageCounts=new Map<string,Count>(['input','output','unknown'].map(id=>[id,{total:0,risk_count:0}]));
 private cardReviewCount=0;private work_check_count=0;private work_detection_count=0;private work_risk_count=0;
 private total=0;private risk_count=0;private linked_count=0;private card_context_count=0;private conversation_count=0;private with_content_count=0;
 private observed_start:string|null=null;private observed_end:string|null=null;
 private invalid_scan_result_count=0;
 // Used only by addAt/fromAggregates/mergeOrdered: where each order-sensitive key first appeared. add() and merge() ignore them.
 private externalUserCount=0;
 private readonly seq={labels:new Map<string,number>(),services:new Map<string,number>(),risks:new Map<string,number>(),categoryRisk:new Map<string,number>()};
 private observedSeq:{start?:number;end?:number}={};
 constructor(private readonly dimension:AuditDimension,private readonly scenario:AuditScenario,private readonly filter:AuditDashboardFilter={}){}

 add(row:DashboardProjectionRow,projection:DashboardEvidenceReader){
  if(!dashboardMatches(row,this.filter))return;
  const {dimension,scenario}=this;
  const isCardReview=row.service_code==='card_publication_review';
  if(isCardReview){
   this.cardReviewCount++;
   if(scenario!=='card'||dimension!=='all')return;
   this.total++;this.linked_count+=row.account_id?1:0;this.with_content_count+=row.content?1:0;
   this.observe(row.request_time);
   const day=beijingDay(row.request_time);
   const bucket=this.daily.get(day)??{date:day,total:0,risk_count:0};bucket.total++;this.daily.set(day,bucket);
   return;
  }
  const work=dashboardWorkDetection(row);
  if(work){
   this.work_check_count++;
   if(row.raw.status==='detected')this.work_detection_count++;
   if(dashboardRisk(row))this.work_risk_count++;
   if(scenario!=='card'||dimension!=='all'&&row.raw.modality!==dimension)return;
  }
  const evidence=projection.read(row);
  for(const [id,risk] of evidence.dimensions){if(risk===undefined)continue;const count=this.dimensionCounts.get(id)!;count.total++;if(risk)count.risk_count++;}
  const dimensionRisk=dimension==='all'?undefined:evidence.dimensions.get(dimension);
  if(!work&&dimension!=='all'&&dimensionRisk===undefined)return;
  const risk=dimension==='all'||work?dashboardRisk(row):dimensionRisk===true;
  if(!work){
   const stage=dashboardStage(row)??auditRequestStage(row.service_code),stageCount=this.stageCounts.get(stage)!;
   stageCount.total++;if(risk)stageCount.risk_count++;
   if(scenario==='card'||(scenario!=='all'&&stage!==scenario))return;
  }
  this.total++;
  const technical=dashboardTechnicalState(row);
  if(technical==='failed')this.technical_failed_count++;else if(technical==='unknown')this.technical_unknown_count++;else this.technical_confirmed_count++;
  if(row.account_id&&row.tenant_id)this.uniqueUsers.add(JSON.stringify([row.tenant_id,row.account_id]));
  if(risk)this.risk_count++;
  if(row.account_id)this.linked_count++;
  if(row.card_id)this.card_context_count++;
  if(row.conversation_id)this.conversation_count++;
  if(row.content)this.with_content_count++;
  this.observe(row.request_time);
  if(evidence.invalid_scan_result)this.invalid_scan_result_count++;
  const day=beijingDay(row.request_time);
  const bucket=this.daily.get(day)??{date:day,total:0,risk_count:0};bucket.total++;if(risk)bucket.risk_count++;this.daily.set(day,bucket);
  const service=this.services.get(row.service_code)??{name:row.service_code,count:0,risk_count:0};service.count++;if(risk)service.risk_count++;this.services.set(row.service_code,service);
  // Selected-dimension distribution intentionally reports risk/none, not the unrelated overall severity.
  const severity=dimension==='all'?row.risk_level??'unknown':risk?'risk':'none';
  addCount(this.risks,severity,1);
  const selectedLabels=dimension==='all'?evidence.labels:[...(evidence.dimension_labels.get(dimension)??[])];
  if(risk){
   const categories=dashboardCategories(selectedLabels);
   if(categories.length)this.categorized_risk_count++;else this.uncategorized_risk_count++;
   if(categories.length>1)this.multi_category_count++;
   for(const id of categories){const c=this.categoryCounts.get(id)!;c.count++;c.by_risk[severity]=(c.by_risk[severity]??0)+1;}
  }
  for(const label of selectedLabels)addCount(this.labels,label,1);
 }

 /** Folds another accumulator in. Counts are added, the user set is united, observed start/end take the minimum/maximum. */
 merge(other:DashboardAccumulator){
  for(const [label,count] of other.labels)addCount(this.labels,label,count);
  for(const [id,source] of other.categoryCounts){
   const target=this.categoryCounts.get(id)!;
   target.count+=source.count;
   for(const [severity,count] of Object.entries(source.by_risk))target.by_risk[severity]=(target.by_risk[severity]??0)+count;
  }
  this.technical_failed_count+=other.technical_failed_count;this.technical_unknown_count+=other.technical_unknown_count;this.technical_confirmed_count+=other.technical_confirmed_count;
  for(const user of other.uniqueUsers)this.uniqueUsers.add(user);
  this.categorized_risk_count+=other.categorized_risk_count;this.uncategorized_risk_count+=other.uncategorized_risk_count;this.multi_category_count+=other.multi_category_count;
  for(const [id,source] of other.dimensionCounts){const target=this.dimensionCounts.get(id)!;target.total+=source.total;target.risk_count+=source.risk_count;}
  for(const [day,source] of other.daily){
   const target=this.daily.get(day);
   if(target){target.total+=source.total;target.risk_count+=source.risk_count;}else this.daily.set(day,{...source});
  }
  for(const [name,source] of other.services){
   const target=this.services.get(name);
   if(target){target.count+=source.count;target.risk_count+=source.risk_count;}else this.services.set(name,{...source});
  }
  for(const [severity,count] of other.risks)addCount(this.risks,severity,count);
  for(const [id,source] of other.stageCounts){const target=this.stageCounts.get(id)!;target.total+=source.total;target.risk_count+=source.risk_count;}
  this.cardReviewCount+=other.cardReviewCount;this.work_check_count+=other.work_check_count;this.work_detection_count+=other.work_detection_count;this.work_risk_count+=other.work_risk_count;
  this.total+=other.total;this.risk_count+=other.risk_count;this.linked_count+=other.linked_count;this.card_context_count+=other.card_context_count;
  this.conversation_count+=other.conversation_count;this.with_content_count+=other.with_content_count;this.invalid_scan_result_count+=other.invalid_scan_result_count;
  if(other.observed_start!==null)this.observeStart(other.observed_start);
  if(other.observed_end!==null)this.observeEnd(other.observed_end);
 }

 /**
  * add() that also remembers the sequence number of the first record behind every key whose insertion order shows in the output
  * (by_risk of each category, and the tie order of labels, services and risk levels) and of the observed start and end.
  * Records must come in (request_time, id) order; seq must increase with that order.
  */
 addAt(row:DashboardProjectionRow,projection:DashboardEvidenceReader,seq:number){
  const before={labels:this.labels.size,services:this.services.size,risks:this.risks.size,total:this.total,
   categories:[...this.categoryCounts.values()].map(c=>Object.keys(c.by_risk).length)};
  this.add(row,projection);
  if(this.total>before.total){this.observedSeq.start??=seq;this.observedSeq.end=seq;}
  const remember=(map:Map<string,unknown>,known:Map<string,number>)=>{let offset=0;for(const key of map.keys())if(!known.has(key))known.set(key,seq+offset++);};
  if(this.labels.size>before.labels)remember(this.labels,this.seq.labels);
  if(this.services.size>before.services)remember(this.services,this.seq.services);
  if(this.risks.size>before.risks)remember(this.risks,this.seq.risks);
  [...this.categoryCounts.values()].forEach((category,index)=>{
   if(Object.keys(category.by_risk).length===before.categories[index])return;
   for(const severity of Object.keys(category.by_risk))if(!this.seq.categoryRisk.has(categorySeqKey(category.id,severity)))this.seq.categoryRisk.set(categorySeqKey(category.id,severity),seq);
  });
 }

 /** Builds the state add() would have reached for the records SQL aggregated. Keys are inserted in first-occurrence order. */
 static fromAggregates(dimension:AuditDimension,scenario:AuditScenario,filter:AuditDashboardFilter,a:DashboardAggregates){
  const acc=new DashboardAccumulator(dimension,scenario,filter);
  for(const {label,count,seq} of [...a.labels].sort(bySeq)){acc.labels.set(label,count);if(seq!==undefined)acc.seq.labels.set(label,seq);}
  for(const item of a.categories){
   const category=acc.categoryCounts.get(item.id);
   if(!category)throw new Error('Unknown risk category in aggregates: '+item.id);
   for(const {severity,count,seq} of [...item.by_risk].sort(bySeq)){category.by_risk[severity]=count;category.count+=count;acc.seq.categoryRisk.set(categorySeqKey(item.id,severity),seq);}
  }
  acc.technical_failed_count=a.technical.failed;acc.technical_unknown_count=a.technical.unknown;acc.technical_confirmed_count=a.technical.confirmed;
  acc.externalUserCount=a.externalUsers;
  acc.categorized_risk_count=a.categorized;acc.uncategorized_risk_count=a.uncategorized;acc.multi_category_count=a.multi;
  for(const item of a.dimensions){const count=acc.dimensionCounts.get(item.id);if(!count)throw new Error('Unknown dimension in aggregates: '+item.id);count.total=item.total;count.risk_count=item.risk_count;}
  for(const item of a.stages){const count=acc.stageCounts.get(item.id);if(!count)throw new Error('Unknown stage in aggregates: '+item.id);count.total=item.total;count.risk_count=item.risk_count;}
  for(const item of a.daily)acc.daily.set(item.date,{...item});
  for(const {seq,...item} of [...a.services].sort(bySeq)){acc.services.set(item.name,item);acc.seq.services.set(item.name,seq);}
  for(const {name,count,seq} of [...a.risks].sort(bySeq)){acc.risks.set(name,count);acc.seq.risks.set(name,seq);}
  acc.cardReviewCount=a.cardReview;acc.work_check_count=a.workCheck;acc.work_detection_count=a.workDetection;acc.work_risk_count=a.workRisk;
  acc.total=a.total;acc.risk_count=a.risk_count;acc.linked_count=a.linked;acc.card_context_count=a.cardContext;acc.conversation_count=a.conversation;
  acc.with_content_count=a.withContent;acc.invalid_scan_result_count=a.invalidScanResult;
  if(a.observedStart){acc.observed_start=a.observedStart.time;acc.observedSeq.start=a.observedStart.seq;}
  if(a.observedEnd){acc.observed_end=a.observedEnd.time;acc.observedSeq.end=a.observedEnd.seq;}
  return acc;
 }

 /** The (tenant, account) pairs counted as unique users so far, for SQL to check which of them it already counted. */
 userPairs(){return [...this.uniqueUsers].map(user=>JSON.parse(user) as [string,string]);}
 labelCounts():ReadonlyMap<string,number>{return this.labels;}

 /**
  * Labels whose relative order decides the output because top_labels would sort them as equal (same count, localeCompare 0)
  * within the first five places. Only these need first-occurrence sequence numbers.
  */
 static tiedTopLabels(...sources:ReadonlyMap<string,number>[]){
  const total=new Map<string,number>();
  for(const source of sources)for(const [label,count] of source)addCount(total,label,count);
  const sorted=[...total].map(([label,count])=>({label,count})).sort(byCountThenName);
  const tied:string[]=[];
  for(let start=0;start<sorted.length&&start<5;){
   let end=start+1;
   while(end<sorted.length&&byCountThenName(sorted[start],sorted[end])===0)end++;
   if(end-start>1)tied.push(...sorted.slice(start,end).map(item=>item.label));
   start=end;
  }
  return tied;
 }

 /** Rewrites every sequence number, e.g. from a position inside one set to a rank across both sets. */
 remapSequences(map:(seq:number)=>number){
  for(const known of Object.values(this.seq))for(const [key,seq] of known)known.set(key,map(seq));
  if(this.observedSeq.start!==undefined)this.observedSeq.start=map(this.observedSeq.start);
  if(this.observedSeq.end!==undefined)this.observedSeq.end=map(this.observedSeq.end);
 }

 /**
  * merge() for two accumulators with sequence numbers from the same ordering: afterwards every order-sensitive map holds its keys in
  * the order of first occurrence (as one pass in (request_time, id) order would), and the observed start and end are the first
  * and last record by that ordering. Neither side may hold users the other counted unless externalUsers was reduced accordingly.
  */
 mergeOrdered(other:DashboardAccumulator){
  const mine={start:{time:this.observed_start,seq:this.observedSeq.start},end:{time:this.observed_end,seq:this.observedSeq.end}};
  this.merge(other);
  this.externalUserCount+=other.externalUserCount;
  for(const kind of Object.keys(this.seq) as (keyof typeof this.seq)[])
   for(const [key,seq] of other.seq[kind]){const current=this.seq[kind].get(key);if(current===undefined||seq<current)this.seq[kind].set(key,seq);}
  const theirs={start:{time:other.observed_start,seq:other.observedSeq.start},end:{time:other.observed_end,seq:other.observedSeq.end}};
  const choose=(a:{time:string|null;seq?:number},b:{time:string|null;seq?:number},later:boolean)=>{
   if(a.time===null)return b;
   if(b.time===null)return a;
   if(a.seq===undefined||b.seq===undefined)throw new Error('mergeOrdered needs sequence numbers for the observed range on both sides');
   return (later?b.seq>a.seq:b.seq<a.seq)?b:a;
  };
  const start=choose(mine.start,theirs.start,false),end=choose(mine.end,theirs.end,true);
  this.observed_start=start.time;this.observedSeq.start=start.seq;
  this.observed_end=end.time;this.observedSeq.end=end.seq;
  const reorder=<T>(map:Map<string,T>,known:Map<string,number>)=>{
   const entries=[...map].sort(([a],[b])=>bySeq({seq:known.get(a)},{seq:known.get(b)}));
   map.clear();for(const [key,value] of entries)map.set(key,value);
  };
  reorder(this.labels,this.seq.labels);reorder(this.services,this.seq.services);reorder(this.risks,this.seq.risks);
  for(const category of this.categoryCounts.values()){
   const entries=Object.entries(category.by_risk).sort(([a],[b])=>bySeq({seq:this.seq.categoryRisk.get(categorySeqKey(category.id,a))},{seq:this.seq.categoryRisk.get(categorySeqKey(category.id,b))}));
   for(const [severity] of entries)delete category.by_risk[severity];
   for(const [severity,count] of entries)category.by_risk[severity]=count;
  }
 }

 /** covered is the sync coverage (security_audit_settings start_at and watermark as epoch ms; NaN when there is no watermark). */
 output(period:AuditPeriod,covered:{start:number;end:number}){
  const {scenario}=this,{total,risk_count,linked_count,card_context_count,conversation_count,with_content_count,invalid_scan_result_count}=this;
  const trend=Array.from({length:period.days},(_,i)=>{
   const start=Date.parse(period.start_at)+i*86400000,end=start+86400000;
   const date=new Date(start+8*3600000).toISOString().slice(0,10),day=this.daily.get(date);
   const complete=scenario!=='card'&&covered.start<=start&&covered.end>=end,observed=!!day||complete;
   return {date,total:observed?day?.total??0:null,risk_count:observed?day?.risk_count??0:null,observed,complete};
  });
  const dimensions=auditDimensions.map(item=>{const count=this.dimensionCounts.get(item.id)!;return {...item,total:count.total||null,risk_count:count.total?count.risk_count:null};});
  const top_labels=[...this.labels].map(([label,count])=>({label,count})).sort(byCountThenName).slice(0,5);
  const by_service=[...this.services.values()].map(item=>({...item})).sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name));
  const by_risk=[...this.risks].map(([name,count])=>({name,count})).sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name));
  const stages=[{id:'input',name:'输入检测'},{id:'output',name:'输出检测'},{id:'unknown',name:'其他检测阶段'}].map(item=>({...item,...this.stageCounts.get(item.id)!,available:true}));
  return {work_check_count:this.work_check_count,work_detection_count:this.work_detection_count,work_risk_count:this.work_risk_count,technical_failed_count:this.technical_failed_count,technical_unknown_count:this.technical_unknown_count,technical_confirmed_count:this.technical_confirmed_count,unique_user_count:this.uniqueUsers.size+this.externalUserCount,risk_categories:[...this.categoryCounts.values()].map(c=>({...c,by_risk:{...c.by_risk}})),categorized_risk_count:this.categorized_risk_count,uncategorized_risk_count:this.uncategorized_risk_count,multi_category_count:this.multi_category_count,stages:[...stages,{id:'card',name:'卡片发布审核',total:this.cardReviewCount,risk_count:null,available:true}],total,risk_count,linked_count,unlinked_count:total-linked_count,by_service,by_risk,trend,top_labels,dimensions,observed_start:this.observed_start,observed_end:this.observed_end,with_content_count,missing_content_count:total-with_content_count,invalid_scan_result_count,association:{linked_count,unlinked_count:total-linked_count,card_context_count,conversation_count,card_content_count:scenario==='card'?total:0}};
 }

 private observe(time:string){this.observeStart(time);this.observeEnd(time);}
 // Rows arrive in ascending time order in the legacy loop: the first row is the start, the last row the end. Min/max gives the same
 // values there and stays correct when sets are merged out of order. Equal instants keep the first start and take the later end.
 private observeStart(time:string){if(this.observed_start===null||Date.parse(time)<Date.parse(this.observed_start))this.observed_start=time;}
 private observeEnd(time:string){if(this.observed_end===null||Date.parse(time)>=Date.parse(this.observed_end))this.observed_end=time;}
}
