import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer, type IncomingMessage} from 'node:http';
import {ClientReporting} from '../../src/business/ingest/client-reporting.js';
import {HttpClientReporting} from '../../src/infrastructure/ingest/client-reporting.js';
import {ClientReportingTransportError, type ClientReportingStore, type ClientReportingRecord, type ClientReportingSettings,
 type ClientReportingOutcome, type ClientReportingKey, type ClientReportingTransport, type ClientReportingCheckpoint} from '../../src/business/ports/client-reporting.js';

const now=new Date('2026-11-30T01:00:00Z');
const settings={revision:1,stats_interval_minutes:15,batch_items:100};
const cached={...settings,fetched_at:now.toISOString()};
const checkpoint:ClientReportingCheckpoint={stream:'account.summary',acked_through_seq:'0',acked_through_occurred_at:null,pending:1,blocked:0,oldest_pending_at:now.toISOString()};
function record(seq='1'):ClientReportingRecord {return {stream:'account.summary',seq,attempts:1,payload:{type:'account.summary',schema_version:1,entity_id:'a'+seq,revision:'1',data:{tenant_id:'t',status:'active',created_at:now.toISOString()}}};}
class Store implements ClientReportingStore {
 saved:ClientReportingSettings|null=null; summaries=0;stats:number[]=[]; queue:ClientReportingRecord[]=[record()];
 confirmations:ClientReportingOutcome[][]=[];failures:{keys:ClientReportingKey[];at:Date;blocked:boolean}[]=[];
 time=now.getTime();due=0;onClaim?:()=>void;owners:string[]=[];
 async readSettings(){return this.saved;}
 async saveSettings(value:ClientReportingSettings){this.saved=value;}
 async produceSummaries(){this.summaries++;return 0;}
 async produceStats(_limit:number,minutes:number){this.stats.push(minutes);return 0;}
 async claim(owner:string){this.owners.push(owner);this.onClaim?.();return this.time>=this.due?this.queue:[];}
 async confirm(_owner:string,outcomes:ClientReportingOutcome[]){this.confirmations.push(outcomes);const keys=new Set(outcomes.map(o=>o.stream+o.seq));this.queue=this.queue.filter(o=>!keys.has(o.stream+o.seq));}
 async fail(_owner:string,keys:ClientReportingKey[],at:Date,_error:string,blocked=false){this.failures.push({keys,at,blocked});this.due=at.getTime();}
 async checkpoints(){return [{...checkpoint,pending:this.queue.length}];}
}
function transport(overrides:Partial<ClientReportingTransport>={}):ClientReportingTransport {return {settings:async()=>settings,
 entities:async items=>items.map((_,index)=>({index,result:'accepted'})),checkpoints:async()=>{},...overrides};}

test('settings authorization failure keeps summaries deliverable and waits for effective stats configuration',async()=>{
 const store=new Store();let delivered=0;
 const reporting=new ClientReporting(store,transport({settings:async()=>{throw new ClientReportingTransportError('http_403',403);},entities:async items=>{delivered+=items.length;return [{index:0,result:'accepted'}];}}),'worker');
 await reporting.tick(now);
 assert.equal(store.summaries,1);assert.deepEqual(store.stats,[]);assert.equal(store.saved,null);assert.equal(delivered,1);
 assert.equal(store.confirmations[0][0].seq,'1');
 const warm=new Store();warm.saved={...cached,stats_interval_minutes:37};
 await new ClientReporting(warm,transport({settings:async()=>{throw new ClientReportingTransportError('delivery_unknown');}}),'worker').tick(now);
 assert.deepEqual(warm.stats,[37]);assert.deepEqual(warm.saved,{...cached,stats_interval_minutes:37});
});

test('unknown receipts retry unchanged frozen records and checkpoint failure does not resend acknowledged entities',async()=>{
 const store=new Store();const original=JSON.stringify(store.queue[0].payload);let requests=0,heartbeats=0;
 const reporting=new ClientReporting(store,transport({entities:async items=>{
  requests++;assert.equal(JSON.stringify(items[0]),original);
  if(requests===1)throw new ClientReportingTransportError('receipt_unknown');
  return [{index:0,result:'duplicate'}];
 },checkpoints:async()=>{heartbeats++;throw new ClientReportingTransportError('http_503',503);}}),'worker',()=>{},()=>0.5);
 await reporting.tick(now);
 assert.equal(store.confirmations.length,0);assert.deepEqual(store.failures[0].keys,[{stream:'account.summary',seq:'1',attempts:1}]);
 assert.equal(store.failures[0].at.getTime(),now.getTime()+1000);
 store.time=now.getTime()+1000;await reporting.tick(new Date(store.time));
 assert.equal(store.confirmations[0][0].result,'duplicate');assert.equal(requests,2);assert.notEqual(store.owners[0],store.owners[1]);
 store.time=now.getTime()+61000;await reporting.tick(new Date(store.time));
 assert.equal(requests,2);assert.equal(heartbeats,3);
});

test('mixed accepted and rejected receipts preserve independent keys and reason fields',async()=>{
 const store=new Store();store.queue.push(record('2'));
 await new ClientReporting(store,transport({entities:async()=>[
  {index:1,result:'rejected',reason:'invalid_field',field:'data.email'}, {index:0,result:'accepted'},
 ]}),'worker').tick(now);
 assert.deepEqual(store.confirmations[0],[{stream:'account.summary',seq:'2',attempts:1,result:'rejected',reason:'invalid_field',field:'data.email'},
 {stream:'account.summary',seq:'1',attempts:1,result:'accepted'}]);assert.equal(store.failures.length,0);
});

for(const status of [401,403])test(`${status} blocks for 60 seconds then resumes the same payload`,async()=>{
 const store=new Store();let requests=0;
 const reporting=new ClientReporting(store,transport({entities:async()=>{if(++requests===1)throw new ClientReportingTransportError('http_'+status,status);return [{index:0,result:'accepted'}];}}),'worker');
 await reporting.tick(now);
 assert.equal(store.failures[0].blocked,true);assert.equal(store.failures[0].at.getTime(),now.getTime()+60000);
 store.time=now.getTime()+59000;await reporting.tick(new Date(store.time));assert.equal(requests,1);
 store.time=now.getTime()+60000;await reporting.tick(new Date(store.time));assert.equal(requests,2);assert.equal(store.confirmations.length,1);
});

test('stopping while a delivery is in flight never confirms or fails the claimed records',async()=>{
 const store=new Store();let finish!:(value:{index:number;result:'accepted'}[])=>void;
 const response=new Promise<{index:number;result:'accepted'}[]>(resolve=>{finish=resolve;});
 let entered!:()=>void;const started=new Promise<void>(resolve=>{entered=resolve;});
 const reporting=new ClientReporting(store,transport({entities:async()=>{entered();return response;}}),'worker');
 const tick=reporting.tick(now);await started;reporting.stop();finish([{index:0,result:'accepted'}]);await tick;
 assert.deepEqual(store.confirmations,[]);assert.deepEqual(store.failures,[]);assert.equal(store.queue.length,1);
});

test('stopping during claim leaves even oversized records unconfirmed',async()=>{
 const store=new Store();store.queue[0].payload.data={large:'x'.repeat(1000000)};
 const reporting=new ClientReporting(store,transport(),'worker');store.onClaim=()=>reporting.stop();
 await reporting.tick(now);assert.deepEqual(store.confirmations,[]);assert.deepEqual(store.failures,[]);
});

async function server(t:{after:(fn:()=>Promise<void>)=>void},handle:(request:IncomingMessage,body:unknown)=>unknown){
 const seen:{headers:IncomingMessage['headers'];url:string|undefined;method:string|undefined;body:unknown}[]=[];
 const http=createServer(async(request,response)=>{
  let raw='';for await(const chunk of request)raw+=chunk;
  const body=raw?JSON.parse(raw):undefined;seen.push({headers:request.headers,url:request.url,method:request.method,body});
  response.setHeader('Content-Type','application/json');response.end(JSON.stringify(handle(request,body)));
 });
 await new Promise<void>(resolve=>http.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise<void>((resolve,reject)=>http.close(error=>error?reject(error):resolve())));
 const address=http.address();assert.ok(address&&typeof address==='object');
 return {peer:{origin:`http://127.0.0.1:${address.port}`,token:'test-service-token-'.repeat(3),timeoutMs:1000},seen};
}

test('HTTP adapter rejects unknown, missing, duplicated and out of range indexes as unknown whole receipts',async t=>{
 let results:unknown=[];
 const local=await server(t,()=>({code:'ok',data:{results}}));
 const adapter=new HttpClientReporting(local.peer);const items=[record().payload,record('2').payload];
 for(const malformed of [
  [{index:0,result:'accepted'}],
  [{index:0,result:'accepted'},{index:0,result:'duplicate'}],
  [{index:0,result:'accepted'},{index:2,result:'accepted'}],
  [{index:0,result:'accepted'},{index:1,result:'unknown'}],
  [{result:'accepted'},{index:1,result:'accepted'}],
 ]){
  results=malformed;
  await assert.rejects(adapter.entities(items),(error:unknown)=>error instanceof ClientReportingTransportError&&error.code==='receipt_unknown');
 }
 results=[{index:1,result:'rejected',reason:'bad'},{index:0,result:'accepted'}];
 assert.deepEqual(await adapter.entities(items),results);
 for(const request of local.seen){
  assert.equal(request.headers['x-xyuno-peer-node'],undefined);assert.equal(request.headers.authorization,'Bearer '+local.peer.token);
  assert.equal(request.url,'/internal/v1/ingest/entities');assert.equal(request.method,'POST');assert.deepEqual(request.body,{items});
 }
});

test('HTTP settings and checkpoints use strict effective configuration and accepted item receipts',async t=>{
 let data:unknown=settings;
 const local=await server(t,()=>({code:'ok',data}));const adapter=new HttpClientReporting(local.peer);
 assert.deepEqual(await adapter.settings(),settings);assert.equal(local.seen[0].method,'GET');assert.equal(local.seen[0].body,undefined);
 for(const invalid of [{...settings,batch_items:501},{...settings,stats_interval_minutes:0},{...settings,revision:-1}]){
  data=invalid;await assert.rejects(adapter.settings(),{code:'settings_invalid'});
 }
 data={results:[{index:0,result:'duplicate'}]};await assert.rejects(adapter.checkpoints([checkpoint]),{code:'checkpoint_rejected'});
 data={results:[{index:0,result:'accepted'}]};await adapter.checkpoints([checkpoint]);
 assert.deepEqual(local.seen.at(-1)!.body,{items:[checkpoint]});
});
