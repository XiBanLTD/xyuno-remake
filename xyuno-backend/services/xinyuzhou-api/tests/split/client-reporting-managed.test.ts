import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
import { localCaseDatabase } from '../helpers/case-split-postgres.js';
import { Database } from '../../src/data/database.js';
import { createBusinessApi } from '../../src/runtime/application.js';
import { serviceCredential } from '../../src/infrastructure/inference/credentials.js';
import { PgClientReportingStore } from '../../src/data/ingest/client-reporting.js';
import { ClientReporting } from '../../src/business/ingest/client-reporting.js';
import { HttpClientReporting } from '../../src/infrastructure/ingest/client-reporting.js';
import { migrateCaseSchema } from '../../src/data/cases/migrations.js';
import { UserSummaries } from '../../src/business/ingest/user-summaries.js';
import { PgUserSummaryStore } from '../../src/data/ingest/user-summaries.js';
import { IngestSettingsService } from '../../src/business/ingest/ingest-settings.js';
import { PgIngestSettingsStore } from '../../src/data/ingest/ingest-settings.js';
import { IngestMetrics } from '../../src/business/ingest/ingest-metrics.js';
import { PgIngestMetricsStore } from '../../src/data/ingest/ingest-metrics.js';
import { caseListener } from '../../src/api/cases/archive-listener.js';
import { registerUserSummaryIngest } from '../../src/api/ingest/user-summaries.js';
import { registerIngestSettings } from '../../src/api/ingest/ingest-settings.js';
import { registerIngestMetrics } from '../../src/api/ingest/ingest-metrics.js';
import { Transport } from '../../../communication-node/transport.mjs';
import { Controller } from '../../../communication-node/controller.mjs';
import { digest } from '../../../communication-node/config.mjs';
import { createPKI, freePort, serve } from '../../../communication-node/test-fixtures.mjs';

// Uses the actual mTLS node, installation controller and admission/authorization code, never a fabricated peer header.
test('managed mTLS identity, admission stop/resume and each ingest API grant close the real reporting loop', { timeout: 45000 }, async t => {
 const sourcePg=await localCaseDatabase(),receiverPg=await localCaseDatabase();
 const sourceDb=new Database(sourcePg.config),receiverDb=new Database(receiverPg.config,'public');
 const directory=fs.mkdtempSync(join(tmpdir(),'xyuno-managed-ingest-'));let business:any,client:any;
 t.after(async()=>{await client?.close();await business?.close();await sourceDb.close();await receiverDb.close();await sourcePg.close();await receiverPg.close();fs.rmSync(directory,{recursive:true,force:true})});
 const credentialFile=join(directory,'service.token');serviceCredential(credentialFile);
 const migration=createBusinessApi({role:'migration',postgres:sourcePg.config,credentialFile,upstream:'http://127.0.0.1:9',legacyAbsent:true,assetStorage:null});await migration.ready;await migration.close();await migrateCaseSchema(receiverDb);
 const token=randomBytes(32).toString('hex'),tokenFile=join(directory,'peer.token');fs.writeFileSync(tokenFile,token,{mode:0o600});
 const summaries=new UserSummaries(new PgUserSummaryStore(receiverDb)),settings=new IngestSettingsService(new PgIngestSettingsStore(receiverDb)),metrics=new IngestMetrics(new PgIngestMetricsStore(receiverDb));
 const listener=caseListener(token,async()=>{},app=>{registerUserSummaryIngest(app,summaries,async()=>{});registerIngestSettings(app,settings,async()=>{});registerIngestMetrics(app,metrics,async()=>{})});
 const applicationPort=await serve(listener);t.after(()=>new Promise<void>(resolve=>listener.close(()=>resolve())));
 const {file,certs,issue}=createPKI(directory);const pins={business:issue('business','data-ca'),client:issue('client','data-ca')};
 const direction='client-to-business',receiverPort=await freePort(),candidate=await freePort(),outbound=await freePort();
 const configs:Record<string,any>={};const controllers:Record<string,any>={};const transports:Record<string,any>={};
 for(const service of ['business','client']){
  const other=service==='business'?'client':'business';
  configs[service]={node_id:service,environment:'remake50',service,state_dir:file(service+'-state'),listeners:{[direction]:{address:'127.0.0.1',port:service==='business'?receiverPort:outbound,application_port:applicationPort}},identities:{[service]:certs[service]},trust:{'data-ca':file('data-ca.pem')},credentials:{'service-v1':tokenFile},timeouts:{'probe-5s':5000},profiles:{}};
  configs[service]._peer={node_id:other,endpoint_ref:'ingress',address:'127.0.0.1',port:service==='client'?receiverPort:outbound,candidate_port:candidate,servername:other+'.test',fingerprint:pins[other as keyof typeof pins]};
  const tr=new Transport(configs[service]);await tr.start();transports[service]=tr;controllers[service]=new Controller(configs[service],tr);if(service==='business')business=tr;else client=tr;
 }
 let selected:any=null;let revision=0;
 const install=async(disabledApi?:string)=>{
  const next=revision+1,id='ingest-'+next;
  const profile={profile_id:id,environment:'remake50',direction,label:'正式Client',endpoint_refs:['ingress'],timeout_profile_ref:'probe-5s',bindings:['business','client'].map(node_id=>({node_id,role:node_id==='business'?'receiver':'caller',certificate_ref:node_id,trust_ref:'data-ca',credential_ref:'service-v1'})),api_authorization:{rules:[['ingest.settings','GET','/internal/v1/ingest/settings'],['ingest.entities','POST','/internal/v1/ingest/entities'],['ingest.checkpoints','POST','/internal/v1/ingest/checkpoints']].map(([id,method,path])=>({id,methods:[method],path,allowed:id!==disabledApi}))}};
  for(const service of ['business','client'])configs[service].profiles[id]={profile,candidate_port:candidate,peers:[configs[service]._peer]};
  for(const phase of ['check','prepare','activate','live'])for(const node of ['business','client']){
   const report=await controllers[node].execute({command_id:randomUUID(),operation_id:id,connection_id:direction,node_id:node,direction,environment:'remake50',epoch:next,action:phase==='live'?'check':phase,revision:next,digest:digest(profile),profile_id:id,expected_revision:revision||null,expected_digest:selected?digest(selected):null,mode:phase==='live'?'live':'candidate'});
   assert.equal(report.outcome,'ok',phase+' '+node);
  }
  revision=next;selected=profile;
  await business.updateAdmissions([{direction,revision,digest:digest(profile)}]);await client.updateAdmissions([{direction,revision,digest:digest(profile)}]);
 };
 await install();
 const transport=new HttpClientReporting({origin:'http://127.0.0.1:'+outbound,token},undefined,'client');
 const repository=new PgClientReportingStore(sourceDb),sender=new ClientReporting(repository,transport,'worker-managed');const base=Date.now();
 const tick=async(minutes:number)=>{await sender.tick(new Date(base+minutes*60000))};
 const due=async()=>sourceDb.query("UPDATE client_reporting_outbox SET next_attempt_at=clock_timestamp() WHERE state IN ('pending','blocked')");
 await sourceDb.query("INSERT INTO accounts(id,tenant_id,display) VALUES('real-user','tenant-a','{\"name\":\"初始\"}')");
 await tick(0);
 assert.equal(transport.ready(),true);
 let status=await metrics.status({id:'op',role:'superadmin'});assert.equal(status.streams.length,2);assert.ok(status.streams.every(s=>s.client_node==='client'&&s.state==='healthy'&&s.pending===0));
 // A plain endpoint cannot masquerade as this registered mTLS node, even with the same application credential.
 const direct=new HttpClientReporting({origin:'http://127.0.0.1:'+applicationPort,token},undefined,'client');
 await assert.rejects(direct.settings(),{code:'managed_identity_mismatch'});assert.equal(direct.ready(),false);
 await assert.rejects(direct.entities([{type:'account.summary',schema_version:1,entity_id:'forbidden-direct',revision:'1',data:{}}]),{code:'managed_identity_unverified'});
 assert.equal((await summaries.list({role:'superadmin'},{})).total,1);
 // Withdrawal of the control-plane admission rejects new sends, retaining the original pending record.
 await business.updateAdmissions([]);await client.updateAdmissions([]);
 await sourceDb.query("UPDATE accounts SET display='{\"name\":\"停用时变更\"}' WHERE id='real-user'");await tick(1);
 assert.equal((await summaries.detail({role:'superadmin'},'real-user')).display_name,'初始');assert.ok((await repository.checkpoints()).some(s=>s.pending>0));
 await business.updateAdmissions([{direction,revision,digest:digest(selected)}]);await client.updateAdmissions([{direction,revision,digest:digest(selected)}]);await due();await tick(2);
 assert.equal((await summaries.detail({role:'superadmin'},'real-user')).display_name,'停用时变更');assert.ok((await repository.checkpoints()).every(s=>s.pending===0));
 // API revocation is enforced by both mTLS nodes, with the sender reporting real blocked backlog.
 await install('ingest.entities');await sourceDb.query("UPDATE accounts SET display='{\"name\":\"撤权时变更\"}' WHERE id='real-user'");await tick(3);
 assert.equal((await summaries.detail({role:'superadmin'},'real-user')).display_name,'停用时变更');status=await metrics.status({id:'op',role:'superadmin'});assert.ok(status.streams.some(s=>s.client_node==='client'&&s.blocked>0&&s.pending>0));
 await install();await due();await tick(4);assert.equal((await summaries.detail({role:'superadmin'},'real-user')).display_name,'撤权时变更');assert.ok((await repository.checkpoints()).every(s=>s.pending===0&&s.blocked===0));
 await install('ingest.settings');await assert.rejects(transport.settings(),{status:403});
 await install('ingest.checkpoints');const before=(await metrics.status({id:'op',role:'superadmin'})).streams.find(s=>s.stream==='account.summary')!.acked_through_seq;
 await sourceDb.query("UPDATE accounts SET display='{\"name\":\"水位撤权\"}' WHERE id='real-user'");await tick(5);
 assert.equal((await summaries.detail({role:'superadmin'},'real-user')).display_name,'水位撤权');assert.equal((await metrics.status({id:'op',role:'superadmin'})).streams.find(s=>s.stream==='account.summary')!.acked_through_seq,before);
 await install();await tick(6);status=await metrics.status({id:'op',role:'superadmin'});assert.ok(status.streams.every(s=>s.client_node==='client'&&s.pending===0&&s.blocked===0));assert.ok(BigInt(status.streams.find(s=>s.stream==='account.summary')!.acked_through_seq)>BigInt(before));
 console.log(JSON.stringify({managed_reporting:'passed',identity:'actual mTLS peer client',admission:'withdraw/re-enable',api_grants:['settings','entities','checkpoints'],recovery:'original durable queue',streams:status.streams}));
});
