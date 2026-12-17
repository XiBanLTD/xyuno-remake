import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
test('support replies and attachment reads reject foreign identities and tenants',async t=>{
 const f=await endpointFixture(t,'support-isolation',{caseArchive:true,separateAdminDatabase:true});
 const call=(actor,method,path,body,options={})=>f.call(method,path,body,{actor,...options});
 const base='/api/v1/support/tickets';
 const ticket=await call('alice','POST',base,{subject:'隔离验证',text:'原证据'});
 for(const actor of ['bob','carol']){
  await call(actor,'GET',base+'/'+ticket.id,undefined,{status:404});
  await call(actor,'POST',base+'/'+ticket.id+'/messages',{text:'越权'},{status:404});
 }
 const owner=(await f.account('carol')).account_id,asset='asset_'+randomUUID();
 await f.db.query("INSERT INTO assets(id,account_id,object_key,width,height,bytes,status) VALUES($1,$2,$3,1,1,8,'ready')",[asset,owner,'fixture/support.png']);
 await f.db.query("INSERT INTO asset_references(asset_id,account_id,kind,resource_id) VALUES($1,$2,'upload',$1)",[asset,owner]);
 const foreign=await call('carol','POST',base,{subject:'另租户',text:'证据'});
 await call('carol','POST',base+'/'+foreign.id+'/messages',{text:'附件',attachments:[asset]});
 await call('dealer','GET','/admin/v1/product/tickets/'+foreign.id+'/assets/'+asset,undefined,{status:404});
 await call('dealer','POST','/admin/v1/product/tickets/'+foreign.id+'/messages',{text:'越权'},{status:404});
 const key=randomUUID(),path='/admin/v1/product/tickets/'+ticket.id+'/messages',body={text:'回执验证'};
 const receipt=await call('root','POST',path,body,{key});
 assert.deepEqual(await call('root','POST',path,body,{key}),receipt);
 const observed=await call('alice','GET',base+'/'+ticket.id);
 assert.equal(observed.messages.filter(m=>m.text===body.text).length,1);
});
