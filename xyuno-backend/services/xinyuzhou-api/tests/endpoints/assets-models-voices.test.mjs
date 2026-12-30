import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
import {voiceUpstream} from './fixtures/voices.mjs';
export const endpointManifest=[
 ['POST','/api/v1/assets','assets'],['GET','/api/v1/assets/:id','assets'],['GET','/api/v1/assets/:id/content','assets'],['DELETE','/api/v1/assets/:id','assets'],['GET','/api/v1/support/attachments/:id','assets'],
 ['GET','/admin/v1/providers','models'],['POST','/admin/v1/providers','models'],['PATCH','/admin/v1/providers/:id','models'],['GET','/admin/v1/models','models'],['POST','/admin/v1/models','models'],['PATCH','/admin/v1/models/:id','models'],
 ['GET','/api/v1/voices','voices'],['GET','/api/v1/voices/capabilities','voices'],['POST','/api/v1/voices/registrations','voices'],['GET','/api/v1/voices/jobs/:id','voices'],['GET','/api/v1/voices/registrations/:id','voices'],['POST','/api/v1/voices/jobs/:id/cancel','voices'],['GET','/api/v1/voices/jobs/:id/audio','voices'],['GET','/api/v1/voices/jobs/:id/stream','voices'],['GET','/api/v1/voices/:id/binding','voices'],['POST','/api/v1/voices/:id/binding','voices'],['DELETE','/api/v1/voices/:id/binding','voices'],['POST','/api/v1/voices/:id/prepare','voices'],['POST','/api/v1/voices/:id/preview','voices'],['DELETE','/api/v1/voices/:id','voices'],['POST','/api/v1/voices/tts','voices'],
].map(([method,path,domain])=>({method,path,domain}));

async function rawCase(f,path,route,assertions,verify){
 const item={method:'GET',route,path,actor:'alice',expectedStatus:200,assertions};
 try{const response=await fetch(f.base+path,{headers:{Authorization:'Bearer '+f.token('alice')}});item.actualStatus=response.status;assert.equal(response.status,200);const result=await verify(response);f.record({...item,passed:true,response:result});return result;}
 catch(error){f.record({...item,passed:false,failure:error.message});throw error;}
}

test('assets HTTP: upload, replay, authorized binary read, release and limits',async t=>{
 const f=await endpointFixture(t,'assets_endpoints');
 const data=(await sharp({create:{width:4,height:3,channels:4,background:'#336699'}}).png().toBuffer()).toString('base64');
 const other=(await sharp({create:{width:4,height:3,channels:4,background:'#663399'}}).png().toBuffer()).toString('base64');
 const key=randomUUID();const uploaded=await f.call('POST','/api/v1/assets',{data},{key,verify:r=>{assert.match(r.id,/^asset_/);assert.equal(r.width,4);assert.equal(r.height,3);}});
 assert.deepEqual(await f.call('POST','/api/v1/assets',{data},{key}),uploaded);assert.equal(f.objects.size,1);
 await f.call('POST','/api/v1/assets',{data:other},{key,status:409,code:'idempotency_conflict'});
 await f.call('POST','/api/v1/assets',{data},{actor:'reader',status:403,code:'permission_denied'});
 await f.call('POST','/api/v1/assets',{data},{key:'bad',status:400,code:'idempotency_key_required'});
 await f.call('POST','/api/v1/assets',{data:'!invalid'},{status:400,code:'invalid_image'});
 await f.call('POST','/api/v1/assets',{data,unexpected:true},{status:400,code:'unknown_field'});
 const path='/api/v1/assets/'+uploaded.id;
 await f.call('GET',path,undefined,{route:'/api/v1/assets/:id',verify:r=>{assert.equal(r.id,uploaded.id);assert.match(r.url,/^https:\/\/assets.invalid\//);assert.ok(r.expires_at>Date.now()/1000);}});
 await f.call('GET',path,undefined,{actor:'bob',route:'/api/v1/assets/:id',status:404,code:'asset_not_found'});
 await rawCase(f,path+'/content','/api/v1/assets/:id/content',['authorized WebP binary','content-type','length matches uploaded asset'],async response=>{
  const bytes=Buffer.from(await response.arrayBuffer());assert.match(response.headers.get('content-type'),/image\/webp/);assert.equal(bytes.toString('ascii',0,4),'RIFF');assert.equal(bytes.toString('ascii',8,12),'WEBP');assert.equal(bytes.length,uploaded.bytes);return {bytes:bytes.length};
 });
 await f.call('GET',path+'/content?url=https://outside.invalid',undefined,{route:'/api/v1/assets/:id/content',status:400,code:'invalid_field'});
 await f.call('GET',path+'/content',undefined,{actor:'bob',route:'/api/v1/assets/:id/content',status:404,code:'asset_not_found'});
 await f.call('DELETE',path,{}, {actor:'bob',route:'/api/v1/assets/:id',status:404,code:'asset_not_found'});
 const deletionKey=randomUUID();const removed=await f.call('DELETE',path,{}, {key:deletionKey,route:'/api/v1/assets/:id',verify:r=>{assert.equal(r.released,true);assert.equal(r.retained,false);}});
 assert.deepEqual(await f.call('DELETE',path,{}, {key:deletionKey,route:'/api/v1/assets/:id'}),removed);
 await f.call('GET',path,undefined,{route:'/api/v1/assets/:id',status:404,code:'asset_not_found'});
 const retained=await f.call('POST','/api/v1/assets',{data});
 await f.call('POST','/api/v1/works',{kind:'character',name:'引用素材的角色',content:{identity:'测试',imageId:retained.id}});
 await f.call('DELETE','/api/v1/assets/'+retained.id,{}, {route:'/api/v1/assets/:id',verify:r=>{assert.equal(r.released,true);assert.equal(r.retained,true);}});
 await f.call('GET','/api/v1/assets/'+retained.id,undefined,{route:'/api/v1/assets/:id',verify:r=>assert.equal(r.id,retained.id)});
 const bob=await f.account('bob');await f.db.query(`INSERT INTO assets(id,account_id,object_key,status,width,height,bytes) SELECT $2||n,$1,'quota/'||n,'ready',1,1,1 FROM generate_series(1,200)n`,[bob.account_id,'quota-'+randomUUID()+'-']);
 await f.call('POST','/api/v1/assets',{data},{actor:'bob',status:413,code:'asset_quota'});
});

test('support attachment bytes: read by ticket and message, owner only',async t=>{
 const f=await endpointFixture(t,'support_attachment_bytes');
 const data=(await sharp({create:{width:4,height:3,channels:4,background:'#336699'}}).png().toBuffer()).toString('base64');
 const asset=await f.call('POST','/api/v1/assets',{data});
 const ticket=await f.call('POST','/api/v1/support/tickets',{subject:'带截图',text:'见图',attachments:[asset.id]});
 const plain=await f.call('POST','/api/v1/support/tickets',{subject:'没有图',text:'纯文字'});
 const message=(await f.call('GET','/api/v1/support/tickets/'+ticket.id)).messages[0].id;
 const plainMessage=(await f.call('GET','/api/v1/support/tickets/'+plain.id)).messages[0].id;
 const path=(ticketId,messageId)=>'/api/v1/support/attachments/'+asset.id+'?'+new URLSearchParams({...(ticketId?{ticket_id:ticketId}:{}),...(messageId?{message_id:messageId}:{}),content:'1'});
 const route='/api/v1/support/attachments/:id';
 await rawCase(f,path(ticket.id,message),route,['owner reads the bytes by ticket and message','content-type','WebP binary'],async response=>{
  const bytes=Buffer.from(await response.arrayBuffer());assert.match(response.headers.get('content-type'),/image\/webp/);assert.equal(bytes.toString('ascii',0,4),'RIFF');assert.equal(bytes.toString('ascii',8,12),'WEBP');return {bytes:bytes.length};
 });
 // 工单、消息、附件三者要一致：消息号不对、消息属于另一张工单、缺参数，都不给字节。
 await f.call('GET',path(ticket.id,'support_msg_missing'),undefined,{route,status:404});
 await f.call('GET',path(plain.id,message),undefined,{route,status:404});
 await f.call('GET',path(ticket.id,plainMessage),undefined,{route,status:404});
 await f.call('GET',path(ticket.id),undefined,{route,status:404});
 await f.call('GET',path(undefined,message),undefined,{route,status:404});
 // 别的账号即使拿到正确的工单号与消息号也读不到。
 await f.call('GET',path(ticket.id,message),undefined,{actor:'bob',route,status:404});
 // 带 content 之外的查询仍走原来的签名地址读法，不返回字节。
 await f.call('GET',path(ticket.id,message).replace('&content=1',''),undefined,{route,verify:r=>{assert.equal(r.id,asset.id);assert.equal(typeof r.url,'string');}});
});
test('model registry HTTP: administrator admission, provider secrecy, ACL arrays and revisions',async t=>{
 const f=await endpointFixture(t,'models_endpoints');
 await f.call('GET','/admin/v1/providers',undefined,{actor:'dealer',status:403,code:'permission_denied'});
 await f.call('POST','/admin/v1/providers',{name:'测试供应商',base_url:f.upstream+'/v1',api_key:'fixture-provider-key',concurrency_limit:-1},{actor:'root',status:400,code:'invalid_concurrency'});
 await f.call('POST','/admin/v1/providers',{name:'测试供应商',base_url:'http://outside.invalid/v1',api_key:'fixture-provider-key'},{actor:'root',status:400,code:'invalid_url'});
 const priorProviders=await f.call('GET','/admin/v1/providers',undefined,{actor:'root'});
 const provider=await f.call('POST','/admin/v1/providers',{name:'测试供应商',base_url:f.upstream+'/v1',api_key:'fixture-provider-key',concurrency_limit:2},{actor:'root',verify:r=>{assert.equal(r.has_credential,true);assert.equal('credential'in r,false);assert.equal(JSON.stringify(r).includes('fixture-provider-key'),false);}});
 await f.call('GET','/admin/v1/providers',undefined,{actor:'root',verify:r=>{assert.equal(r.items.length,priorProviders.items.length+1);const created=r.items.find(x=>x.id===provider.id);assert.ok(created);assert.equal(created.concurrency_used,0);assert.equal('credential' in created,false);}});
 const p='/admin/v1/providers/'+provider.id;
 await f.call('PATCH',p,{revision:0,name:'改名供应商',concurrency_limit:3},{actor:'root',route:'/admin/v1/providers/:id',verify:r=>{assert.equal(r.revision,1);assert.equal(r.name,'改名供应商');assert.equal(r.has_credential,true);}});
 await f.call('PATCH',p,{revision:0,name:'过期版本'},{actor:'root',route:'/admin/v1/providers/:id',status:409,code:'revision_conflict'});
 const model={id:'endpoint-model-'+randomUUID(),provider_id:provider.id,upstream_model:'fixture-upstream',context_tokens:8192,output_tokens:1024,output_parameter:'max_completion_tokens',allowed_tenants:['tenant-a','tenant-b'],allowed_configurations:['test']};
 await f.call('POST','/admin/v1/models',{...model,id:'qwen3.7-plus'},{actor:'root',status:400,code:'invalid_model'});
 await f.call('POST','/admin/v1/models',model,{actor:'dealer',status:403,code:'permission_denied'});
 const created=await f.call('POST','/admin/v1/models',model,{actor:'root',verify:r=>{assert.equal(r.id,model.id);assert.deepEqual(r.allowed_tenants,model.allowed_tenants);assert.equal(r.revision,0);}});
 await f.call('POST','/admin/v1/models',model,{actor:'root',status:409,code:'model_exists'});
 await f.call('GET','/admin/v1/models',undefined,{actor:'root',verify:r=>{assert.ok(r.items.some(x=>x.id===created.id));assert.equal(r.items.filter(x=>x.id===created.id).length,1);}});
 const m='/admin/v1/models/'+created.id;
 await f.call('PATCH',m,{revision:0,output_tokens:2048,allowed_tenants:['tenant-a']},{actor:'root',route:'/admin/v1/models/:id',verify:r=>{assert.equal(r.output_tokens,2048);assert.equal(r.revision,1);assert.deepEqual(r.allowed_tenants,['tenant-a']);}});
 await f.call('PATCH',m,{revision:1,id:'renamed'},{actor:'root',route:'/admin/v1/models/:id',status:400,code:'invalid_model'});
 await f.call('PATCH',m,{revision:1,allowed_tenants:'tenant-a'},{actor:'root',route:'/admin/v1/models/:id',status:400,code:'invalid_field'});
 await f.call('PATCH',m,{revision:0,enabled:false},{actor:'root',route:'/admin/v1/models/:id',status:409,code:'revision_conflict'});
 await f.call('PATCH',m,{revision:1,enabled:false},{actor:'root',route:'/admin/v1/models/:id',verify:r=>assert.equal(r.enabled,false)});
 await f.call('GET','/admin/v1/models',undefined,{actor:'root',verify:r=>assert.equal(r.items.find(x=>x.id===created.id)?.enabled,false)});
});

test('voices HTTP: complete management chain, message ownership, NDJSON completion and disconnect cancellation',async t=>{
 const directory=mkdtempSync(join(tmpdir(),'endpoint-voices-')),tokenFile=join(directory,'management.token'),managementToken='v'.repeat(64);
 writeFileSync(tokenFile,managementToken+'\n',{mode:0o600});const prior=process.env.WEBAPP2_MANAGEMENT_TOKEN_FILE;process.env.WEBAPP2_MANAGEMENT_TOKEN_FILE=tokenFile;
 const voice=voiceUpstream(managementToken);const f=await endpointFixture(t,'voices_endpoints',{upstreamHandler:voice.handler});
 t.after(()=>{if(prior===undefined)delete process.env.WEBAPP2_MANAGEMENT_TOKEN_FILE;else process.env.WEBAPP2_MANAGEMENT_TOKEN_FILE=prior;rmSync(directory,{recursive:true,force:true});});
 await f.call('GET','/api/v1/voices',undefined,{verify:r=>{assert.equal(r.items[0].voice,'preset-voice');assert.equal(r.registration_available,true);assert.equal(r.tts_available,true);}});
 await f.call('GET','/api/v1/voices/capabilities',undefined,{verify:r=>{assert.equal('items'in r,false);assert.equal(r.max_audio_bytes,5*1024*1024);assert.equal(r.tts_max_characters,2900);}});
 await f.call('GET','/api/v1/voices/capabilities',undefined,{actor:'reader',verify:r=>{assert.equal(r.registration_available,false);assert.equal(r.tts_available,false);}});
 const registrationBody={name:'我的测试音色',mime:'audio/ogg',data:Buffer.from('isolated-registration').toString('base64'),model:'clone-fixture'},registrationKey=randomUUID();
 const registration=await f.call('POST','/api/v1/voices/registrations',registrationBody,{key:registrationKey,verify:r=>{assert.equal(r.id,registrationKey);assert.equal(r.status,'completed');}});
 assert.deepEqual(await f.call('POST','/api/v1/voices/registrations',registrationBody,{key:registrationKey}),registration);
 assert.equal(voice.registrations.size,1);assert.equal(voice.calls.filter(x=>x.request.action==='registration').length,2,'operation ID replay is delegated unchanged to the management boundary');
 await f.call('POST','/api/v1/voices/registrations',registrationBody,{actor:'reader',status:403,code:'permission_denied'});
 await f.call('POST','/api/v1/voices/registrations',registrationBody,{key:'bad-key',status:400,code:'idempotency_key_required'});
 await f.call('POST','/api/v1/voices/registrations',{...registrationBody,data:'!'},{status:413,code:'invalid_audio'});
 await f.call('POST','/api/v1/voices/registrations',{...registrationBody,data:'A'.repeat(Math.ceil(5*1024*1024/3)*4+4)},{status:413,code:'invalid_audio'});
 await f.call('POST','/api/v1/voices/registrations',{...registrationBody,data:''},{status:400,code:'invalid_audio'});
 const registrationPath='/api/v1/voices/registrations/'+registration.id;
 await f.call('GET',registrationPath,undefined,{route:'/api/v1/voices/registrations/:id',verify:r=>assert.equal(r.status,'completed')});
 await f.call('GET',registrationPath,undefined,{actor:'bob',route:'/api/v1/voices/registrations/:id',status:404,code:'voice_operation_failed'});
 const voicePath='/api/v1/voices/'+registration.voice_code;
 await f.call('GET',voicePath+'/binding',undefined,{route:'/api/v1/voices/:id/binding',verify:r=>assert.equal(r.bound,false)});
 await f.call('POST',voicePath+'/binding',{}, {route:'/api/v1/voices/:id/binding',verify:r=>assert.equal(r.bound,true)});
 await f.call('GET',voicePath+'/binding',undefined,{route:'/api/v1/voices/:id/binding',verify:r=>assert.equal(r.bound,true)});
 await f.call('POST',voicePath+'/binding',{}, {actor:'bob',route:'/api/v1/voices/:id/binding',status:404,code:'voice_operation_failed'});
 await f.call('POST',voicePath+'/prepare',{}, {route:'/api/v1/voices/:id/prepare',verify:r=>assert.equal(r.prepared,true)});
 const beforeDenied=voice.calls.length;
 await f.call('POST',voicePath+'/preview',{}, {actor:'reader',route:'/api/v1/voices/:id/preview',status:403,code:'permission_denied'});
 assert.equal(voice.calls.length,beforeDenied);
 const identity=f.identities.get(f.token('alice'));f.identities.set(f.token('alice'),{...identity,scopes:['history:read','history:write']});
 await f.call('POST',voicePath+'/preview',{}, {route:'/api/v1/voices/:id/preview',status:403,code:'permission_denied'});f.identities.set(f.token('alice'),identity);
 const preview=await f.call('POST',voicePath+'/preview',{}, {route:'/api/v1/voices/:id/preview',verify:r=>assert.equal(r.status,'completed')});
 const jobPath='/api/v1/voices/jobs/'+preview.id;
 await f.call('GET',jobPath,undefined,{route:'/api/v1/voices/jobs/:id',verify:r=>assert.equal(r.id,preview.id)});
 await f.call('GET',jobPath,undefined,{actor:'bob',route:'/api/v1/voices/jobs/:id',status:404,code:'voice_operation_failed'});
 await f.call('GET',jobPath+'/audio',undefined,{route:'/api/v1/voices/jobs/:id/audio',verify:r=>{assert.equal(r.mime,'audio/ogg');assert.ok(r.data);}});
 await f.call('GET',jobPath+'/audio',undefined,{actor:'bob',route:'/api/v1/voices/jobs/:id/audio',status:404,code:'voice_operation_failed'});
 await f.call('GET',jobPath+'/stream',undefined,{route:'/api/v1/voices/jobs/:id/stream',raw:true,verify:(raw,res)=>{assert.match(res.headers.get('content-type'),/application\/x-ndjson/);const lines=raw.trim().split('\n').map(x=>JSON.parse(x));assert.equal(lines[0].data,'YQ==');assert.equal(lines.at(-1).done,true);assert.equal(lines.at(-1).status,'completed');}});
 assert.equal(voice.cancelled.includes(preview.id),false,'completed stream must not cancel its completed job');
 await f.call('GET',jobPath+'/stream',undefined,{actor:'bob',route:'/api/v1/voices/jobs/:id/stream',status:404,code:'voice_operation_failed'});
 await f.call('GET','/api/v1/voices/jobs/not-a-uuid/stream',undefined,{route:'/api/v1/voices/jobs/:id/stream',status:400,code:'invalid_id'}); // Q13/D3 用户 2026-12-28 授权：流路径上的是任务编号，不是请求标识
 await f.call('POST',jobPath+'/cancel',{unexpected:1},{route:'/api/v1/voices/jobs/:id/cancel',status:400,code:'unknown_field'});
 await f.call('POST',jobPath+'/cancel',{}, {actor:'bob',route:'/api/v1/voices/jobs/:id/cancel',status:404,code:'voice_operation_failed'});
 await f.call('POST',jobPath+'/cancel',{}, {route:'/api/v1/voices/jobs/:id/cancel',verify:r=>assert.equal(r.status,'cancelled')});
 const tts=await f.call('POST','/api/v1/voices/tts',{voice_id:registration.voice_code,text:'朗读测试文字'},{verify:r=>assert.equal(r.status,'completed')});assert.equal(voice.jobs.get(tts.id).text,'朗读测试文字');
 await f.call('POST','/api/v1/voices/tts',{voice_id:registration.voice_code,text:'字'.repeat(2901)},{status:400,code:'invalid_field'});
 const work=await f.call('POST','/api/v1/works',{kind:'character',name:'朗读角色',content:{identity:'温和',opening:'你好'}});
 const conversation=await f.call('POST','/api/v1/conversations',{work_id:work.id});const messages=await f.call('GET','/api/v1/conversations/'+conversation.id+'/messages',undefined,{route:'/api/v1/conversations/:id/messages'});
 const message=messages.items[0];assert.ok(message);
 const historyTts=await f.call('POST','/api/v1/voices/tts',{voice_id:registration.voice_code,conversation_id:conversation.id,message_id:message.id},{verify:r=>assert.equal(r.status,'completed')});assert.equal(voice.jobs.get(historyTts.id).text,'你好');
 const beforeForeign=voice.calls.length;await f.call('POST','/api/v1/voices/tts',{voice_id:'preset-voice',conversation_id:conversation.id,message_id:message.id},{actor:'bob',status:404,code:'not_found'});assert.equal(voice.calls.length,beforeForeign);
 await f.call('POST','/api/v1/voices/tts',{voice_id:registration.voice_code,text:'同时给正文',conversation_id:conversation.id,message_id:message.id},{status:400,code:'invalid_request'});
 const pending=await f.call('POST',voicePath+'/preview',{}, {route:'/api/v1/voices/:id/preview'});voice.jobs.get(pending.id).hold=true;
 const streamPath='/api/v1/voices/jobs/'+pending.id+'/stream';
 await rawCase(f,streamPath,'/api/v1/voices/jobs/:id/stream',['NDJSON chunk before completion','HTTP disconnect cancels pending voice job'],async response=>{
  const reader=response.body.getReader();const first=await reader.read();assert.ok(first.value.length);await reader.cancel();
  const deadline=Date.now()+3000;while(!voice.cancelled.includes(pending.id)&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));assert.equal(voice.cancelled.includes(pending.id),true);return {cancelled:true};
 });
 await f.call('DELETE',voicePath+'/binding',{}, {route:'/api/v1/voices/:id/binding',verify:r=>assert.equal(r.bound,false)});
 await f.call('DELETE',voicePath,{}, {actor:'bob',route:'/api/v1/voices/:id',status:404,code:'voice_operation_failed'});
 await f.call('DELETE',voicePath,{}, {route:'/api/v1/voices/:id',verify:r=>assert.equal(r.deleted,true)});
 await f.call('GET','/api/v1/voices',undefined,{verify:r=>assert.equal(r.items.some(x=>x.owned),false)});
});
