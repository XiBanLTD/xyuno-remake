import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {SecurityAudit,normalizeAuditRecord} from '../../src/business/security-audit/service.js';
import {AliyunScanReader} from '../../src/infrastructure/security-audit/aliyun.js';
import type {ScanReader} from '../../src/business/ports/security-audit.js';
const root={id:'root',role:'superadmin'},tenant={id:'operator',role:'dealer',tenant_id:'tenant-a'};
const raw={RequestId:'detection-one',BailianRequestId:'bailian-one',ServiceCode:'query_security_check_pro',RequestTime:'2026-11-30 10:00:00',RiskLevel:'high',Labels:'political',Suggestion:'review',ScanResult:'{"Suggestion":"review"}'};
test('security audit: idempotent page writes, verified association, tenant isolation, raw preservation, resume, failures and settings CAS',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'public');t.after(async()=>{await db.close();await pg.close();});await migrateCaseSchema(db);
 const store=new PgAuditStore(db);let failing=false,calls=0;
 const reader:ScanReader={configured:()=>true,read:async()=>{calls++;if(failing)throw Error('fixture failure');return {items:[raw,{...raw,RequestId:'unmatched',BailianRequestId:'other',RiskLevel:'none'}],total:2,query_request_id:'query-id-not-detection'};}};
 const service=new SecurityAudit(store,reader,async()=>[{bailian_request_id:'bailian-one',account_id:'account-a',tenant_id:'tenant-a',card_id:'card-a',conversation_id:'conversation-a',evidence:{source:'fixture-verified-id'}}]);
 await assert.rejects(service.settings(tenant),{code:'permission_denied'});
 let settings=await service.settings(root);assert.equal(settings.enabled,false);
 await service.change(root,{revision:0,enabled:true,start_at:'2026-11-29T00:00:00Z',interval_minutes:5});
 await assert.rejects(service.change(root,{revision:0,enabled:true,start_at:'2026-11-29T00:00:00Z',interval_minutes:5}),{code:'revision_conflict'});
 assert.equal((await service.sync(root)).processed,2);assert.equal(calls,1);
 const filter={kind:'all',q:'',risk_level:'',linked:'',page:1,page_size:25};
 const all=await service.list(root,filter);assert.equal(all.total,2);const linked=all.items.find(x=>x.account_id)!;assert.equal(linked.content,null);assert.deepEqual(linked.raw,raw);assert.equal(linked.scan_result,raw.ScanResult);assert.equal(linked.detection_request_id,'detection-one');
 assert.equal((await service.list(tenant,filter)).total,1);assert.equal((await service.list({...tenant,tenant_id:'other'},filter)).total,0);
 assert.equal((await service.list(root,{...filter,q:'bailian-one'})).total,1);assert.equal((await service.list(root,{...filter,kind:'card_context'})).total,1);
 await assert.rejects(service.detail(tenant,all.items.find(x=>!x.account_id)!.id),{code:'record_not_found'});
 await service.sync(root);assert.equal((await service.list(root,filter)).total,2,'overlap does not duplicate records');
 const dash=await service.dashboard(root);assert.equal(dash.total,2);assert.equal(dash.risk_count,1);assert.equal(dash.linked_count,1);assert.equal(dash.unlinked_count,1);
 assert.equal((await service.users(tenant)).items[0].account_id,'account-a');
 settings=await service.settings(root);const watermark=settings.watermark;failing=true;await assert.rejects(service.sync(root));settings=await service.settings(root);assert.equal(settings.status,'failed');assert.equal(settings.watermark,watermark);assert.equal(settings.last_error,'scan_sync_failed');
 const claimed=await store.claim(true);assert.ok(claimed);assert.equal(await store.claim(true),null);await store.fail(claimed,'fixture_failure');
 await db.query("UPDATE business_archive.security_audit_settings SET start_at='2026-11-29 00:00:00.123456+00',watermark='2026-11-29 02:00:00+00'");
 const precise=await service.settings(root);await service.change(root,{revision:precise.revision,enabled:true,start_at:precise.start_at,interval_minutes:10});
 assert.equal(Date.parse((await store.read()).watermark!),Date.parse('2026-11-29T02:00:00Z'),'unchanged PostgreSQL timestamp precision must not reset the watermark');

});
test('security audit: page cursor resumes and oversized windows split without advancing watermarks',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'public');t.after(async()=>{await db.close();await pg.close();});await migrateCaseSchema(db);const store=new PgAuditStore(db);let total=101;const pages:number[]=[];
 const service=new SecurityAudit(store,{configured:()=>true,read:async input=>{pages.push(input.page);return {items:total===101&&input.page===1?Array.from({length:100},(_,i)=>({...raw,RequestId:String(i)})):[raw],total,query_request_id:null};}});
 await service.change(root,{revision:0,enabled:true,start_at:'2026-11-29T00:00:00Z',interval_minutes:1});
 await service.sync(root);assert.equal((await store.read()).next_page,2);assert.equal((await store.read()).watermark,null);await service.sync(root);assert.deepEqual(pages,[1,2]);assert.ok((await store.read()).watermark);
 total=50000;const before=await store.read();assert.equal((await service.sync(root)).status,'window_split');const after=await store.read();assert.equal(after.watermark,before.watermark);assert.equal(after.next_page,1);assert.ok(after.window_end);
 assert.throws(()=>normalizeAuditRecord({...raw,RequestId:undefined}),{code:'invalid_provider_record'});
});
test('Aliyun reader uses signed read-only RPC, correct identifiers and no credential exposure on errors',async()=>{
 let requestBody='';const reader=new AliyunScanReader({ALIBABA_CLOUD_ACCESS_KEY_ID:'test-id',ALIBABA_CLOUD_ACCESS_KEY_SECRET:'test-secret'},async(url,init)=>{assert.equal(url,'https://green-cip.cn-shanghai.aliyuncs.com/?RegionId=cn-shanghai');assert.equal(init?.method,'POST');requestBody=String(init?.body);return Response.json({Success:true,Code:200,RequestId:'query-id',Data:{TotalCount:1,Items:[raw]}});});
 const page=await reader.read({start:'2026-11-29T16:00:00Z',end:'2026-11-30T16:00:00Z',page:1,page_size:100});const body=new URLSearchParams(requestBody);assert.equal(body.get('Action'),'GetScanResult');assert.equal(body.get('Version'),'2022-09-26');assert.equal(body.get('ResourceType'),'multiModal');assert.equal(body.get('StartDate'),'2026-11-30 00:00:00');assert.equal(body.get('Sort'),'{"RequestTime":"asc"}');assert.ok(body.get('Signature'));assert.equal(page.query_request_id,'query-id');assert.equal(page.items[0].RequestId,'detection-one');
 const absent=new AliyunScanReader({});assert.equal(absent.configured(),false);await assert.rejects(absent.read({start:'',end:'',page:1,page_size:1}),{code:'credentials_required'});
});

test('security audit rejects incomplete final pages and traverses split overlap windows without watermark regression',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'public');t.after(async()=>{await db.close();await pg.close();});await migrateCaseSchema(db);const store=new PgAuditStore(db);
 let mode='missing';const service=new SecurityAudit(store,{configured:()=>true,read:async()=>({items:mode==='missing'?[]:[raw],total:1,query_request_id:null})});
 await service.change(root,{revision:0,enabled:true,start_at:'2026-11-29T00:00:00Z',interval_minutes:1});
 await assert.rejects(service.sync(root),{code:'incomplete_provider_page'});assert.equal((await store.read()).watermark,null);
 mode='complete';await service.sync(root);const before=(await store.read()).watermark!;
 const lease=await store.claim(true);assert.ok(lease);const target=(await store.read()).window_target_end!;
 const smallEnd=new Date(Date.parse(lease.start)+1000).toISOString();await store.shrink(lease,smallEnd);
 const small=await store.claim(true);assert.ok(small);await store.finish(small,[],true);
 const state=await store.read();assert.equal(Date.parse(state.watermark!),Date.parse(before));assert.equal(Date.parse(state.window_start!),Date.parse(smallEnd));assert.equal(Date.parse(state.window_end!),Date.parse(target));
 const rest=await store.claim(true);assert.ok(rest);await store.finish(rest,[],true);assert.equal(Date.parse((await store.read()).watermark!),Date.parse(target));assert.equal((await store.read()).window_target_end,null);
});

test('audit dashboard uses one China-time period, real labels and dimension denominators, gap semantics and tenant isolation',async t=>{
 const {auditDashboardPeriod}=await import('../../src/business/security-audit/service.js');
 const period=auditDashboardPeriod(new Date('2026-12-01T17:00:00Z'));
 assert.equal(period.start_at,'2026-11-02T16:00:00.000Z');assert.equal(period.end_at,'2026-12-02T16:00:00.000Z');
 const pg=await localCaseDatabase(),db=new Database(pg.config,'public');t.after(async()=>{await db.close();await pg.close();});await migrateCaseSchema(db);const store=new PgAuditStore(db);
 const from=Date.parse(period.start_at),at=(day:number)=>new Date(from+day*86400000+3600000).toISOString();
 const details=(Detail:unknown[])=>JSON.stringify({Data:{Detail}});
 const fixtures=[
  {...raw,RequestId:'dash-a',RequestTime:at(0),Labels:'political,political',ScanResult:details([{Type:'contentModeration',Level:'high',Result:[{Label:'political',Level:'high'},{Label:'harmless',Level:'none'}]},{Type:'promptAttack',Level:'none',Result:[]}])},
  {...raw,RequestId:'dash-b',RequestTime:at(1),RiskLevel:'none',Labels:'',ScanResult:details([{Type:'contentModeration',Level:'none',Result:[]},{Type:'promptAttack',Level:'none',Result:[]}])},
  {...raw,RequestId:'dash-c',RequestTime:at(2),ServiceCode:'response_security_check_pro',Labels:'political',ScanResult:'invalid-json'},
  {...raw,RequestId:'dash-d',RequestTime:at(3),ServiceCode:'custom-service',RiskLevel:'low',Labels:'',ScanResult:details([{Type:'sensitiveData',Level:'S2',Result:[{Label:'1814',Level:'S2'}]},{Type:'maliciousUrl',Level:'high',Result:[{Label:'Phishing',Level:'high'}]},{Type:'modelHallucination',Level:'none',Result:[]}])},
  {...raw,RequestId:'dash-e',RequestTime:at(4),ServiceCode:'custom-service',RiskLevel:'none',Labels:'',ScanResult:'{}'},
  {...raw,RequestId:'dash-before',RequestTime:new Date(from-1).toISOString()},
  {...raw,RequestId:'dash-end',RequestTime:period.end_at},
 ];
 const records=fixtures.map(normalizeAuditRecord);Object.assign(records[0],{account_id:'account-a',tenant_id:'tenant-a',card_id:'card-context',conversation_id:'conversation-a',link_evidence:{source:'verified-test'}});
 await store.change({revision:0,enabled:false,start_at:'2026-11-01T00:00:00Z',interval_minutes:5},'root');const lease=await store.claim(true);assert.ok(lease);await store.finish(lease,records,true);
 // Completion range is explicit: the first day is covered; unvisited days with no stored data remain gaps.
 await db.query('UPDATE business_archive.security_audit_settings SET start_at=$1,watermark=$2',[period.start_at,new Date(from+86400000).toISOString()]);
 const dashboard=await store.dashboard({superadmin:true},period);
 assert.deepEqual([dashboard.total,dashboard.risk_count,dashboard.linked_count,dashboard.unlinked_count],[5,3,1,4]);
 assert.deepEqual(dashboard.top_labels,[{label:'political',count:2},{label:'1814',count:1},{label:'Phishing',count:1}]);
 assert.equal(dashboard.invalid_scan_result_count,1);assert.equal(dashboard.trend.length,30);assert.equal(dashboard.trend[0].complete,true);assert.equal(dashboard.trend[5].total,null);assert.equal(dashboard.trend[5].observed,false);
 assert.deepEqual(dashboard.dimensions.map(d=>[d.id,d.total,d.risk_count]),[['contentModeration',2,1],['promptAttack',2,0],['sensitiveData',1,1],['maliciousUrl',1,1],['modelHallucination',1,0]]);
 assert.equal(dashboard.association.card_context_count,1);assert.equal(dashboard.association.card_content_count,0);
 const scoped=await store.dashboard({superadmin:false,tenant_id:'tenant-a'},period);assert.equal(scoped.total,1);assert.equal(scoped.top_labels[0].count,1);
 const empty=await store.dashboard({superadmin:false,tenant_id:'other-tenant'},period);assert.equal(empty.total,0);assert.equal(empty.dimensions[0].total,null);assert.equal(empty.trend[0].total,0,'covered empty tenant day is a real zero');assert.equal(empty.trend[5].total,null);
 const filter={kind:'card',q:'',risk_level:'',linked:'',page:1,page_size:25};assert.equal((await store.list({superadmin:true},filter)).total,0);assert.equal((await store.list({superadmin:true},{...filter,kind:'card_context'})).total,1);
 await db.query('UPDATE business_archive.security_audit_settings SET watermark=$1',[new Date(from+5*86400000+3600000).toISOString()]);const partial=await store.dashboard({superadmin:true},period);assert.equal(partial.trend[5].total,null,'partially scanned empty historical day must not appear as a full-day zero');assert.equal(partial.trend[5].complete,false);
});

test('audit evidence reads real lowerCamel legacy and MultiModal fields without inventing dimension coverage',async()=>{
 const {auditResultEvidence}=await import('../../src/shared/security-audit-results.js');
 const legacy=auditResultEvidence({labels:null,risk_level:'high',raw:{RiskLevel:'high'},scan_result:JSON.stringify({code:200,data:{riskLevel:'none',result:[],attackLevel:'high',attackResult:[{label:'Indirect Prompt Injection',attackLevel:'high'}],sensitiveLevel:'S0',sensitiveResult:[]}})});
 assert.deepEqual([...legacy.dimensions],[['contentModeration',false],['promptAttack',true],['sensitiveData',false]]);
 assert.deepEqual(legacy.labels,['Indirect Prompt Injection']);assert.equal(legacy.dimensions.has('modelHallucination'),false);assert.equal(legacy.dimensions.has('maliciousUrl'),false);
 const multi=auditResultEvidence({labels:null,risk_level:'high',raw:{},scan_result:JSON.stringify({code:200,data:{detail:[{type:'contentModeration',level:'none',result:[]},{type:'promptAttack',level:'high',result:[{label:'jailbreak',level:'high'}]},{type:'modelHallucination',level:'none',result:[]}]}})});
 assert.deepEqual([...multi.dimensions],[['contentModeration',false],['promptAttack',true],['modelHallucination',false]]);assert.deepEqual(multi.labels,['jailbreak']);
 const comma=auditResultEvidence({labels:null,risk_level:'high',raw:{},scan_result:JSON.stringify({data:{detail:[{type:'promptAttack',level:'high',result:[{label:'Attack, one label',level:'high'}]}]}})});assert.deepEqual([...comma.dimension_labels.get('promptAttack')!],['Attack, one label']);
 const overall=auditResultEvidence({labels:null,risk_level:'high',raw:{RiskLevel:'high',Result:[]},scan_result:null});assert.equal(overall.dimensions.size,0,'overall history risk alone is not a dimension denominator');
});

test('dashboard dimension selection attributes counts, risks and labels to the selected dimension without multiplying requests',async t=>{
 const {auditDashboardPeriod}=await import('../../src/business/security-audit/service.js');
 const period=auditDashboardPeriod(),from=Date.parse(period.start_at),at=(day:number)=>new Date(from+day*86400000+3600000).toISOString();
 const pg=await localCaseDatabase(),db=new Database(pg.config,'public');t.after(async()=>{await db.close();await pg.close();});await migrateCaseSchema(db);const store=new PgAuditStore(db);
 const result=(id:string,day:number,details:unknown[])=>normalizeAuditRecord({...raw,RequestId:id,RequestTime:at(day),Labels:'global-only',ScanResult:JSON.stringify({data:{detail:details}})});
 const content=(level:string,label='content-hit')=>({type:'contentModeration',level,result:[{label,level}]});
 const attack=(level:string,label='attack-hit')=>({type:'promptAttack',level,result:[{label,level}]});
 const fixtures=[
  result('filter-attack-only',0,[content('none'),attack('high')]),
  result('filter-content-only',1,[content('high'),attack('none')]),
  result('filter-both',2,[content('high'),attack('high')]),
  result('filter-unattributed',3,[]),
  result('filter-unknown-level',4,[{type:'contentModeration',result:[]}]),
  result('filter-other-tenant',5,[content('high','other-tenant-label')]),
 ];
 for(const record of fixtures)Object.assign(record,{account_id:'account-a',tenant_id:'tenant-a'});
 Object.assign(fixtures[5],{account_id:'account-b',tenant_id:'tenant-b'});
 await store.change({revision:0,enabled:false,start_at:period.start_at,interval_minutes:5},'root');const lease=await store.claim(true);assert.ok(lease);await store.finish(lease,fixtures,true);
 const all=await store.dashboard({superadmin:true},period);
 assert.equal(all.total,6,'a request evaluated by two dimensions is still one record');assert.equal(all.risk_count,6);
 const selected=await store.dashboard({superadmin:true},period,'contentModeration');
 assert.equal(selected.total,4,'unknown dimension outcomes are excluded, not counted as safe');assert.equal(selected.risk_count,3,'attack-only risk cannot become content risk');
 assert.deepEqual(selected.top_labels,[{label:'content-hit',count:2},{label:'other-tenant-label',count:1}]);assert.ok(!selected.top_labels.some(item=>item.label==='attack-hit'||item.label==='global-only'));
 assert.deepEqual([selected.trend[0].total,selected.trend[0].risk_count],[1,0]);assert.equal(selected.trend[3].total,null,'unobserved non-target result does not make a safe target-dimension day');
 const prompt=await store.dashboard({superadmin:true},period,'promptAttack');assert.deepEqual([prompt.total,prompt.risk_count],[3,2]);assert.deepEqual(prompt.top_labels,[{label:'attack-hit',count:2}]);
 assert.deepEqual(prompt.dimensions,selected.dimensions,'left-side dimension counts remain full-period scope');
 assert.equal(selected.dimensions.find(d=>d.id==='contentModeration')?.total,4);
 const scoped=await store.dashboard({superadmin:false,tenant_id:'tenant-a'},period,'contentModeration');assert.deepEqual([scoped.total,scoped.risk_count],[3,2]);assert.ok(!scoped.top_labels.some(item=>item.label==='other-tenant-label'));
 const empty=await store.dashboard({superadmin:true},period,'modelHallucination');assert.equal(empty.total,0);assert.equal(empty.risk_count,0);assert.equal(empty.top_labels.length,0);
 const service=new SecurityAudit(store,{configured:()=>false,read:async()=>{throw Error('must not query cloud');}});
 const response=await service.dashboard(root,'promptAttack');assert.equal(response.selected_dimension,'promptAttack');assert.deepEqual([response.total,response.risk_count],[3,2]);
 await assert.rejects(service.dashboard(root,'not-a-dimension'),{code:'invalid_dimension'});
});

test('dashboard scene and dimension combine without inferring unknown services or treating card context as content review',async t=>{
 const {auditDashboardPeriod}=await import('../../src/business/security-audit/service.js');const period=auditDashboardPeriod(),from=Date.parse(period.start_at);
 const pg=await localCaseDatabase(),db=new Database(pg.config,'public');t.after(async()=>{await db.close();await pg.close();});await migrateCaseSchema(db);const store=new PgAuditStore(db);
 const record=(id:string,service:string,day:number,contentRisk:string,attackRisk:string,label:string)=>{
  const value=normalizeAuditRecord({...raw,RequestId:id,ServiceCode:service,RequestTime:new Date(from+day*86400000+3600000).toISOString(),Labels:'global-label',ScanResult:JSON.stringify({data:{detail:[{type:'contentModeration',level:contentRisk,result:[{label,level:contentRisk}]},{type:'promptAttack',level:attackRisk,result:[{label:'attack-'+label,level:attackRisk}]}]}})});
  Object.assign(value,{account_id:'account-a',tenant_id:'tenant-a'});return value;
 };
 const records=[record('scene-input-pro','query_security_check_pro',0,'none','high','input-safe'),record('scene-output','response_security_check',1,'high','none','output-content'),record('scene-unknown','query_custom_not_confirmed',2,'high','high','unknown-content'),record('scene-input-standard','query_security_check',3,'high','none','input-content'),record('scene-other-tenant','query_security_check_pro',4,'high','high','tenant-b-content')];
 Object.assign(records[1],{card_id:'card-context',conversation_id:'conversation-a'});Object.assign(records[4],{account_id:'account-b',tenant_id:'tenant-b'});
 await store.change({revision:0,enabled:false,start_at:period.start_at,interval_minutes:5},'root');const lease=await store.claim(true);assert.ok(lease);await store.finish(lease,records,true);
 await db.query('UPDATE business_archive.security_audit_settings SET watermark=$1',[period.end_at]);
 const all=await store.dashboard({superadmin:true},period);assert.deepEqual(all,await store.dashboard({superadmin:true},period,'all','all'),'default remains all dimensions and scenes');assert.equal(all.total,5);
 const input=await store.dashboard({superadmin:true},period,'contentModeration','input');assert.deepEqual([input.total,input.risk_count],[3,2]);assert.ok(!input.top_labels.some(label=>label.label==='unknown-content'||label.label==='output-content'));
 const output=await store.dashboard({superadmin:true},period,'contentModeration','output');assert.deepEqual([output.total,output.risk_count],[1,1]);assert.deepEqual(output.top_labels,[{label:'output-content',count:1}]);
 assert.deepEqual(input.stages,output.stages,'scene navigation stays within the dimension across all scenes');assert.deepEqual(input.dimensions,output.dimensions,'dimension navigation keeps the full period/tenant scope');assert.equal(input.stages.find(stage=>stage.id==='unknown')?.total,1,'unknown services are classified only as unknown');
 const scoped=await store.dashboard({superadmin:false,tenant_id:'tenant-a'},period,'contentModeration','input');assert.deepEqual([scoped.total,scoped.risk_count],[2,1]);assert.deepEqual(scoped.top_labels,[{label:'input-content',count:1}]);
 assert.deepEqual([scoped.trend[0].total,scoped.trend[0].risk_count],[1,0],'input attack risk must not become content risk');
 const outputAttack=await store.dashboard({superadmin:true},period,'promptAttack','output');assert.deepEqual([outputAttack.total,outputAttack.risk_count],[1,0]);assert.deepEqual(outputAttack.top_labels,[]);
 const card=await store.dashboard({superadmin:true},period,'all','card');assert.deepEqual([card.total,card.risk_count,card.association.card_context_count],[0,0,0]);assert.ok(card.trend.every(day=>day.total===null&&day.risk_count===null&&!day.complete),'unsupported card content must never inherit a safe zero line from the cloud query watermark');assert.equal(card.stages.find(stage=>stage.id==='card')?.available,false);
 const service=new SecurityAudit(store,{configured:()=>false,read:async()=>{throw Error('must not query cloud');}});
 const response=await service.dashboard(root,'all','card');assert.equal(response.selected_scenario,'card');assert.equal(response.scenario_available,false);assert.equal(response.risk_rate,null);assert.equal(response.navigation_scope.stages,'period_tenant_dimension');
 await assert.rejects(service.dashboard(root,'all','unknown'),{code:'invalid_scenario'});
});

test('user safety analysis has full-scope summaries, true pagination, scoped behavior and tenant-qualified detail',async t=>{
 const {auditDashboardPeriod}=await import('../../src/business/security-audit/service.js');const period=auditDashboardPeriod(),start=Date.parse(period.start_at);
 const pg=await localCaseDatabase(),db=new Database(pg.config,'public');t.after(async()=>{await db.close();await pg.close();});await migrateCaseSchema(db);const store=new PgAuditStore(db);
 const record=(id:string,day:number,hour:number,service:string,risk:string,label:string,account:string|null,tenantId:string|null)=>{
  const value=normalizeAuditRecord({...raw,RequestId:id,RequestTime:new Date(start+day*86400000+hour*3600000).toISOString(),ServiceCode:service,RiskLevel:risk,Labels:risk==='none'?'':label+','+label,ScanResult:JSON.stringify({Data:{Detail:[{Type:'contentModeration',Level:risk,Result:[{Label:label,Level:risk}]}]}})});
  Object.assign(value,{account_id:account,tenant_id:tenantId,link_evidence:account?{source:'verified-test-id'}:null});return value;
 };
 const records=[
  record('user-a1',0,1,'query_security_check_pro','high','content-hit','account-a','tenant-a'),
  record('user-a2',0,2,'response_security_check_pro','none','no-risk','account-a','tenant-a'),
  record('user-a3',1,1,'query_security_check','low','content-hit','account-a','tenant-a'),
  record('user-b1',2,1,'query_custom_unclassified','none','no-risk','account-b','tenant-a'),
  record('user-b2',3,1,'query_security_check','none','no-risk','account-b','tenant-a'),
  record('user-a-other-tenant',4,1,'response_security_check','high','private-label','account-a','tenant-b'),
  record('user-unlinked',5,1,'query_security_check_pro','high','unlinked-only',null,null),
  record('user-outside',-1,1,'query_security_check_pro','high','outside-period','outside','tenant-a'),
 ];
 records[4].scan_result=JSON.stringify({Data:{Detail:[{Type:'contentModeration',Level:'high',Result:[{Label:'contradictory-safe-label',Level:'high'}]}]}});
 await store.change({revision:0,enabled:false,start_at:period.start_at,interval_minutes:5},'root');const lease=await store.claim(true);assert.ok(lease);await store.finish(lease,records,true);
 const service=new SecurityAudit(store,{configured:()=>false,read:async()=>{throw Error('must not query cloud');}});
 const filter={page:1,page_size:1,q:'',risk:'all' as const};
 const first=await service.users(root,filter);assert.equal(first.items.length,1);assert.equal(first.total,3,'total counts all tenant+account identities, not the current page');
 assert.deepEqual(first.summary,{record_count:7,linked_count:6,unlinked_count:1,participant_count:3,linked_risk_count:3,risk_rate:.5});
 assert.deepEqual([first.items[0].account_id,first.items[0].tenant_id,first.items[0].record_count,first.items[0].risk_count,first.items[0].active_days,first.items[0].input_count,first.items[0].output_count],['account-a','tenant-a',3,2,2,2,1]);assert.equal(first.items[0].risk_rate,2/3);assert.deepEqual(first.items[0].top_labels,[{label:'content-hit',count:2}]);
 const second=await service.users(root,{...filter,page:2});assert.equal(second.total,3);assert.equal(second.items[0].account_id,'account-b');assert.equal(second.items[0].unknown_count,1);assert.deepEqual(second.items[0].top_labels,[],'a non-risk record cannot create a user risk label even when its nested detail contradicts it');assert.deepEqual(second.summary,first.summary,'pagination never changes aggregate summary');
 const searched=await service.users(root,{...filter,q:'account-a'});assert.equal(searched.total,2);assert.deepEqual(searched.summary,first.summary,'table search does not distort overall coverage');
 const literal=await service.users(root,{...filter,q:'%'});assert.equal(literal.total,0,'search treats wildcard characters literally');
 const risky=await service.users(root,{...filter,risk:'risk'});assert.equal(risky.total,2);assert.equal(risky.items[0].record_count,3,'risk user filter must preserve that account’s safe records in its denominator');
 assert.equal(first.trend.length,30);assert.deepEqual([first.trend[0].total,first.trend[0].risk_count,first.trend[0].active_users],[2,1,1]);assert.equal(first.trend[5].total,null,'unlinked-only day cannot become user activity');assert.equal(first.stages.find(stage=>stage.id==='unknown')?.total,1);
 const scoped=await service.users(tenant,{...filter,page_size:10});assert.deepEqual([scoped.total,scoped.summary.record_count,scoped.summary.unlinked_count,scoped.summary.linked_risk_count],[2,5,undefined,2]);assert.equal(scoped.visibility.unlinked,false);assert.equal('unlinked_count' in JSON.parse(JSON.stringify(scoped.summary)),false);
 const detail=await service.user(tenant,'account-a');assert.equal(detail.user.record_count,3);assert.deepEqual(detail.top_labels,[{label:'content-hit',count:2}]);assert.equal(detail.by_risk.find(item=>item.name==='none')?.count,1);assert.ok(!detail.top_labels.some(item=>item.label==='private-label'));
 const other=await service.user(root,'account-a','tenant-b');assert.equal(other.user.record_count,1);assert.equal(other.user.output_count,1);
 await assert.rejects(service.user(tenant,'account-a','tenant-b'),{code:'user_audit_not_found'});await assert.rejects(service.user(root,'account-a'),{code:'tenant_required'});await assert.rejects(service.user(root,'missing','tenant-a'),{code:'user_audit_not_found'});
 const empty=await service.users({...tenant,tenant_id:'no-data'},filter);assert.equal(empty.total,0);assert.equal(empty.summary.record_count,0);assert.equal(empty.summary.risk_rate,null);assert.equal(empty.items.length,0);
 const {securityAuditAdmin}=await import('../../src/api/security-audit/admin.js');const request=(query:string)=>({actor:root,method:'GET',path:'/admin/v1/product/security-audit/users',url:new URL('http://localhost/admin/v1/product/security-audit/users'+query),body:{},requestId:undefined});
 for(const query of ['?page=0','?page_size=101','?risk=unknown'])await assert.rejects(securityAuditAdmin(service,request(query)),{status:400,code:'invalid_query'});
 const malformed=request('');malformed.path='/admin/v1/product/security-audit/users/%ZZ';malformed.url=new URL('http://localhost'+malformed.path+'?tenant_id=tenant-a');await assert.rejects(securityAuditAdmin(service,malformed),{status:400,code:'invalid_account'});
});
