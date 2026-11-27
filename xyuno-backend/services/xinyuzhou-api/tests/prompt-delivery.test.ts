import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Database } from '../src/data/database.js';
import { temporaryPostgres } from './helpers/postgres.mjs';
import { PgPromptRepository } from '../src/data/prompts.js';
import { PgModelConnectionRepository } from '../src/data/model-connections.js';
import { PromptsService } from '../src/business/prompts/service.js';
import { PromptDeliveryService } from '../src/business/prompts/delivery.js';
import { HttpPromptDeliveryTransport } from '../src/infrastructure/prompts-delivery.js';
import { serviceCredential,credentialFromToken } from '../src/infrastructure/inference/credentials.js';
import { BusinessError } from '../src/business/rules.js';
import { createXinyuzhouServer } from '../src/runtime/server.js';
import { serviceConfig } from '../src/runtime/config.js';
import { randomUUID } from 'node:crypto';
import { promptFixture } from './helpers/prompt-fixture.js';
const root={id:'root',role:'superadmin',name:'平台管理员'},dealer={id:'dealer',role:'dealer',tenant_id:'tenant-a'};
const content={sections:[{id:'one',title:'角色',body:'你好 {{name}}',enabled:true,includeTitle:true,headingLevel:2}],variables:[{id:'name',name:'name',label:'名字',group:'',description:'',type:'text',source:'admin',required:true}],configText:'{}'};
const scheme={name:'发布版本',purpose:'测试',tags:[],visibility:'private',content};
const context={source_ip:'127.0.0.1',ip_source:'socket' as const};
const errorKind=(kind:string)=>(error:unknown)=>error instanceof BusinessError&&error.kind===kind;
test('stores independent Model destinations and sends frozen Prompt JSON/files once against a local HTTP receiver',async t=>{
    const temp=temporaryPostgres(),db=new Database(temp.config,'public'),dir=mkdtempSync(join(tmpdir(),'prompt-delivery-'));
    const credential=serviceCredential(join(dir,'existing-test.key'));
    t.after(async()=>{await db.close();temp.close();rmSync(dir,{recursive:true,force:true});});
    const received:{path:string;body:any;auth:string|undefined;key:string|undefined;file?:File}[]=[];
    const server=createServer(async(req,res)=>{
        const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));const raw=Buffer.concat(chunks);
        let envelope:any,file:File|undefined;
        if(req.url==='/file'){
            const form=await new Request('http://receiver.local',{method:'POST',headers:{'content-type':req.headers['content-type']!},body:raw}).formData();
            envelope=JSON.parse(String(form.get('metadata')));file=form.get('file') as File;
            assert.equal(await file.text(),envelope.operation_id==='send-file-0001'?received[0]!.body.content:'');
            assert.equal(file.name,envelope.filename);assert.equal(createHash('sha256').update(await file.text()).digest('hex'),envelope.checksum);
        }else envelope=JSON.parse(raw.toString());
        received.push({path:req.url!,body:envelope,auth:req.headers.authorization,key:req.headers['idempotency-key'] as string,file});
        if(req.url==='/lost'){req.socket.destroy();return;}
        if(req.url==='/timeout'){setTimeout(()=>res.end(),1500);return;}
        if(req.url==='/mismatch'){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({status:'received',operation_id:envelope.operation_id,checksum:'wrong'}));return;}
        const rejected=req.url==='/reject';res.writeHead(rejected?422:200,{'content-type':'application/json'});res.end(JSON.stringify({status:rejected?'rejected':'received',operation_id:envelope.operation_id,checksum:envelope.checksum}));
    });
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));});
    const address=server.address() as {port:number},origin=`http://127.0.0.1:${address.port}`;
    const prompts=new PgPromptRepository(db);await prompts.initialize();const models=new PgModelConnectionRepository(db);await models.initialize();await models.initialize();
    const library=new PromptsService(prompts),service=new PromptDeliveryService(prompts,models,new HttpPromptDeliveryTransport(),credential);
    const draft=await library.write(root,[],scheme) as any;await library.write(root,[draft.id,'publish'],{revision:1,operation_id:'publish-model-0001',note:''});
    const config={operation_id:'create-model-0001',name:'本地模拟Model',json_url:origin+'/json',file_url:origin+'/file',bearer_token:'local-receiver-secret',timeout_ms:1000};
    const first=await service.write(root,['model-connections'],config,context) as any;
    assert.equal(first.revision,1);assert.equal(first.credential,undefined);assert.equal(first.has_credential,true);
    assert.deepEqual(await service.write(root,['model-connections'],config,context),first);
    await assert.rejects(service.write(root,['model-connections'],{...config,name:'different'},context),errorKind('conflict'));
    await assert.rejects(service.write(root,['model-connections'],{...config,operation_id:'invalid-url-0001',json_url:'file:///etc/passwd'},context),errorKind('invalid'));
    await assert.rejects(service.read(dealer,['model-connections']),errorKind('forbidden'));
    const stored=(await db.query('SELECT document FROM business_prompt.model_connections')).rows[0].document;
    assert(!JSON.stringify(stored).includes(config.bearer_token));assert.equal(credential.open(stored.credential),config.bearer_token);
    const send={operation_id:'send-json-0001',destination_id:first.id,delivery:'json',format:'xml',mode:'filled',values:{admin:{name:'<芯宇宙>'}}};
    const path=[draft.id,'versions','1','send'];
    const [a,b]=await Promise.all([service.write(root,path,send,context),service.write(root,path,send,context)]) as any[];
    assert.equal(a.status,'received');assert(['received','pending'].includes(b.status));assert.equal(received.length,1);
    assert.match(received[0]!.body.content,/&lt;芯宇宙&gt;/);assert.equal(received[0]!.auth,'Bearer local-receiver-secret');assert.equal(received[0]!.key,send.operation_id);
    assert.equal(a.checksum,createHash('sha256').update(a.content).digest('hex'));assert.deepEqual(a.target_server,{id:first.id,name:config.name,address:config.json_url});
    await library.write(root,[draft.id,'save'],{...scheme,name:'未发布修改',revision:1,content:{...content,sections:[{...content.sections[0],body:'草稿已变'}]}});
    const f=await service.write(root,path,{...send,operation_id:'send-file-0001',delivery:'file'},context) as any;
    assert.equal(f.status,'received');assert.equal(f.content,a.content);assert.equal(received.length,2);
    assert.deepEqual(await service.write(root,path,send,context),a);assert.equal(received.length,2);
    await assert.rejects(service.write(root,path,{...send,delivery:'file'},context),errorKind('conflict'));
    await assert.rejects(service.write(dealer,path,{...send,operation_id:'dealer-send-0001'},context),errorKind('forbidden'));
    await assert.rejects(service.read({...root,id:'another-root'},['deliveries',send.operation_id]),errorKind('missing'));
    for(const [route,status] of [['lost','unknown'],['mismatch','unknown'],['timeout','unknown'],['reject','failed']]){
        const current=await service.read(root,['model-connections',first.id]) as any;
        const updated=await service.write(root,['model-connections',first.id],{operation_id:'update-model-'+route,revision:current.revision,name:'更新后',json_url:origin+'/'+route,file_url:config.file_url,enabled:true,timeout_ms:1000},context) as any;
        assert.equal(updated.has_credential,true);
        assert.deepEqual(await service.read(root,['model-connections','requests','update-model-'+route]),updated);
        const result=await service.write(root,path,{...send,operation_id:'send-result-'+route},context) as any;
        assert.equal(result.status,status);const count=received.length;
        assert.deepEqual(await service.write(root,path,{...send,operation_id:'send-result-'+route},context),result);assert.equal(received.length,count);
    }
    const restart=new PromptDeliveryService(new PgPromptRepository(db),new PgModelConnectionRepository(db),new HttpPromptDeliveryTransport(),credential);
    assert.equal((await restart.read(root,['deliveries','send-result-lost']) as any).status,'unknown');
    const records=await library.read(root,['records'],new Map([['kind','send']])) as any;assert.equal(records.total,6);assert.equal(records.items[0].content,undefined);
    assert.equal((await library.read(root,['records',f.id],new Map()) as any).content,a.content);
    assert.equal((await library.read(dealer,['records'],new Map([['kind','send']])) as any).total,0);
    await assert.rejects(library.read(dealer,['records',f.id],new Map()),errorKind('missing'));
});
test('business HTTP ingress authenticates Model requests and rejects cross-site writes',async t=>{
    const dir=mkdtempSync(join(tmpdir(),'prompt-delivery-http-'));const fixture=await promptFixture(0,0,{credential:serviceCredential(join(dir,'test.key'))});
    t.after(async()=>{await fixture.close();rmSync(dir,{recursive:true,force:true});});
    const url=fixture.url+'/admin/v1/product/prompts/model-connections';
    assert.equal((await fetch(url)).status,401);
    assert.equal((await fetch(url,{headers:{authorization:'Bearer prompt-local-dealer'}})).status,403);
    const body={operation_id:'http-model-0001',name:'接收端',json_url:'http://127.0.0.1:19998/json',file_url:'http://127.0.0.1:19998/file',bearer_token:'test-only'};
    assert.equal((await fetch(url,{method:'POST',headers:{authorization:'Bearer prompt-local-root','content-type':'application/json',origin:'http://outside.example'},body:JSON.stringify(body)})).status,403);
    const response=await fetch(url,{method:'POST',headers:{authorization:'Bearer prompt-local-root','content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal(response.status,200);const result=await response.json() as any;assert.equal(result.code,'ok');assert.equal(result.data.has_credential,true);assert.equal(result.data.bearer_token,undefined);
});

test('commits pending intent before external work and exposes stale intent as unknown without resending',async t=>{
    const temp=temporaryPostgres(),db=new Database(temp.config,'public'),dir=mkdtempSync(join(tmpdir(),'prompt-pending-'));
    t.after(async()=>{await db.close();temp.close();rmSync(dir,{recursive:true,force:true});});
    const repository=new PgPromptRepository(db);await repository.initialize();const models=new PgModelConnectionRepository(db);await models.initialize();
    const library=new PromptsService(repository),credential=serviceCredential(join(dir,'test.key'));
    const draft=await library.write(root,[],scheme) as any;await library.write(root,[draft.id,'publish'],{revision:1,operation_id:'pending-publish-0001',note:''});
    let calls=0,time='2026-11-27T01:00:00.000Z';
    const service=new PromptDeliveryService(repository,models,{async send(){calls++;throw new Error('simulated process termination after durable intent');}},credential,()=>time);
    const model=await service.write(root,['model-connections'],{operation_id:'pending-create-0001',name:'test',json_url:'http://127.0.0.1:19998/json',file_url:'http://127.0.0.1:19998/file',bearer_token:'test-only',timeout_ms:1000},context) as any;
    const body={operation_id:'pending-send-0001',destination_id:model.id,delivery:'json',format:'markdown',mode:'template'},path=[draft.id,'versions','1','send'];
    await assert.rejects(service.write(root,path,body,context),/simulated process termination/);
    const pending=await service.read(root,['deliveries',body.operation_id]) as any;assert.equal(pending.status,'pending');assert.equal(calls,1);
    time='2026-11-27T01:00:07.000Z';
    const unknown=await service.write(root,path,body,context) as any;assert.equal(unknown.status,'unknown');assert.equal(calls,1);
    const record=await library.read(root,['records',body.operation_id],new Map()) as any;assert.equal(record.status,'unknown');assert.equal(record.content,pending.content);
    const changed=await service.write(root,['model-connections',model.id],{operation_id:'pending-update-0001',revision:1,name:'test updated',json_url:model.json_url,file_url:model.file_url,bearer_token:'rotated-test-token',enabled:true,timeout_ms:1000},context) as any;
    assert.equal(changed.revision,2);
    const replay=await service.write(root,['model-connections',model.id],{operation_id:'pending-update-0001',revision:1,name:'test updated',json_url:model.json_url,file_url:model.file_url,bearer_token:'rotated-test-token',enabled:true,timeout_ms:1000},context) as any;assert.deepEqual(replay,changed);
    await assert.rejects(service.write(root,['model-connections',model.id],{operation_id:'pending-update-0002',revision:1,name:'stale',json_url:model.json_url,file_url:model.file_url,enabled:true},context),errorKind('conflict'));
    assert.equal((await service.read(root,['model-connections','requests','pending-create-0001']) as any).revision,1);
});

test('business server accepts its existing non-hex UUID service token and reuses it for destination encryption',async t=>{
    const temp=temporaryPostgres(),db=new Database(temp.config,'public'),token=randomUUID();
    const auth=createServer((_req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({principal:root}));});
    await new Promise<void>(resolve=>auth.listen(0,'127.0.0.1',resolve));
    const authOrigin=`http://127.0.0.1:${(auth.address() as {port:number}).port}`;
    const config={...serviceConfig({BUSINESS_ADMIN_DATABASE_URL:'postgresql://local-unused'},true),postgres:temp.config,management:authOrigin};
    const runtime=createXinyuzhouServer({role:'business-admin',adminToken:token,config:config as any});
    t.after(async()=>{await runtime.shutdown();auth.closeAllConnections();await new Promise<void>(resolve=>auth.close(()=>resolve()));await db.close();temp.close();});
    await runtime.business.ready;await new Promise<void>(resolve=>runtime.listen(0,'127.0.0.1',resolve));
    const origin=`http://127.0.0.1:${(runtime.address() as {port:number}).port}`;
    const response=await fetch(origin+'/admin/v1/product/prompts/model-connections',{method:'POST',headers:{authorization:'Bearer test-management-session','content-type':'application/json'},body:JSON.stringify({operation_id:'uuid-token-create-0001',name:'UUID token destination',json_url:'http://127.0.0.1:19998/json',file_url:'http://127.0.0.1:19998/file',bearer_token:'test-receiver-token'})});
    assert.equal(response.status,200);const result=await response.json() as any;assert.equal(result.data.has_credential,true);
    const saved=(await db.query('SELECT document FROM business_prompt.model_connections')).rows[0].document;
    assert.equal(credentialFromToken(token).open(saved.credential),'test-receiver-token');
});
