import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,stat,writeFile,rename,utimes} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {CompletionRetention} from '../../src/business/content-provenance/retention.js';
import {generationProvenance} from '../../src/business/content-provenance/record.js';
import {FileProvenanceSpool} from '../../src/infrastructure/content-provenance-spool.js';
import {contentProvenanceConfig} from '../../src/runtime/content-provenance-config.js';

const config={producer_name:'南京芯伴智能科技有限公司',content_producer:'南京芯伴智能科技有限公司',algorithm_name:'芯宇宙智能内容生成算法'};
function record(){return {...generationProvenance('原文\r\n🙂','api:account:request','completion','actual-model',config),tenant_id:'tenant',account_id:'account',job_id:'api:account:request',step_name:'completion',conversation_id:null,request_id:'request',content:'原文\r\n🙂',content_type:'text',created_at:new Date().toISOString()};}

test('DB outage persists private spool, a fresh service recovers exact snapshot idempotently',async()=>{
 const root=await mkdtemp(join(tmpdir(),'provenance-retention-'));
 try{
  const spool=new FileProvenanceSpool(join(root,'spool')),row=record(),events:string[]=[];
  const report=(event:string)=>{events.push(event);};
  await new CompletionRetention({retainSynchronous:async()=>{throw Error('DB unavailable');}},spool,report).retain(row);
  assert.deepEqual(events,['content_provenance_retention_pending']);
  const keys=await spool.entries();assert.equal(keys.length,1);assert.deepEqual(await spool.read(keys[0]),row);
  assert.equal((await stat(join(root,'spool'))).mode&0o777,0o700);
  assert.equal((await stat(join(root,'spool',keys[0]))).mode&0o777,0o600);
  const stored=new Map();const store={retainSynchronous:async(value:ReturnType<typeof record>)=>{stored.set(value.id,value);}};
  const recovered=new CompletionRetention(store,new FileProvenanceSpool(join(root,'spool')),report);
  await recovered.recover();await recovered.recover();
  assert.equal(stored.size,1);assert.deepEqual(stored.get(row.id),row);assert.deepEqual(await spool.entries(),[]);
  await recovered.retain(row);assert.equal(stored.size,1);assert.deepEqual(await spool.entries(),[]);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('spool failure still retains in DB; failure of both media reports loss without changing a completed response',async()=>{
 const root=await mkdtemp(join(tmpdir(),'provenance-failure-'));
 try{
  const path=join(root,'file');await writeFile(path,'cannot be a directory');
  const spool=new FileProvenanceSpool(path),events:string[]=[];let saved=0;
  await new CompletionRetention({retainSynchronous:async()=>{saved++;}},spool,event=>events.push(event)).retain(record());
  assert.equal(saved,1);assert.deepEqual(events,['content_provenance_spool_failed']);
  events.length=0;
  await new CompletionRetention({retainSynchronous:async()=>{throw Error('DB unavailable');}},spool,event=>events.push(event)).retain(record());
  assert.deepEqual(events,['content_provenance_spool_failed','content_provenance_retention_lost']);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('default producer is a real subject name, generation fields keep exact hash and stable identity',()=>{
 const defaults=contentProvenanceConfig();assert.equal(defaults.content_producer,defaults.producer_name);assert.ok(defaults.algorithm_name);
 const row=record();assert.equal(row.metadata.ContentPropagator,row.metadata.ContentProducer);assert.match(row.metadata.ReservedCode1,/^[a-f0-9]{64}$/);
 assert.equal(record().id,row.id);assert.notEqual(generationProvenance(row.content,'other','completion','actual-model',config).id,row.id);
});
test('recovery includes crash leftovers after the active-writer grace period and does not starve later entries',async()=>{
 const root=await mkdtemp(join(tmpdir(),'provenance-orphan-'));
 try{
  const spool=new FileProvenanceSpool(root),row=record(),key=await spool.save(row);
  await rename(join(root,key),join(root,'.'+key));
  assert.deepEqual(await spool.entries(),[]);
  const old=new Date(Date.now()-120000);await utimes(join(root,'.'+key),old,old);
  assert.deepEqual(await spool.entries(),['.'+key]);
  let saved=0;await new CompletionRetention({retainSynchronous:async()=>{saved++;}},spool,()=>{}).recover();
  assert.equal(saved,1);assert.deepEqual(await spool.entries(),[]);
  for(let i=0;i<101;i++)await spool.save(row);
  assert.equal((await spool.entries()).length,101);
 }finally{await rm(root,{recursive:true,force:true});}
});
