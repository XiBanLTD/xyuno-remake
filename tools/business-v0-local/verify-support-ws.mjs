import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
const require=createRequire(new URL('../../xyuno-backend/services/xinyuzhou-api/package.json',import.meta.url));
const {WebSocket}=require('ws');
for(const version of ['v0','v1']){
 const token=readFileSync(new URL(version==='v0'?'../../.runtime/business-v0-local/admin.token':'../../.runtime/dev-admin/service.token',import.meta.url),'utf8').trim();
 const url=`ws://127.0.0.1:5175/${version==='v0'?'business-targets/v0':'admin/v1'}/product/tickets/events/ws`;
 const ws=new WebSocket(url),frames=[];
 let appended=false;
 await new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>{ws.terminate();reject(Error('Timed out: '+version));},12000);
  ws.on('error',reject);ws.on('open',()=>ws.send(JSON.stringify({type:'auth',token})));
  ws.on('message',raw=>{const frame=JSON.parse(raw.toString());frames.push(frame);if(frame.type==='checkpoint'&&!appended){appended=true;execFileSync(process.execPath,['tools/business-v0-local/support-realtime-fixture.mjs',version,'WS验证 '+version+' '+new Date().toISOString()],{stdio:['ignore','pipe','pipe']});}
   if(frame.type==='ticket.updated'){clearTimeout(timeout);ws.close();resolve();}});
  ws.on('close',code=>{if(!frames.some(x=>x.type==='ticket.updated'))reject(Error(`Closed ${version} ${code}`));});
 });
 assert.equal(frames[0].type,'ready');assert.equal(frames[0].version,version==='v0'?0:1);assert.equal(frames[0].scope.access,'tickets');
 assert.equal(frames.find(x=>x.type==='ticket.updated').ticket_id,version==='v0'?'ticket_cb761962-37aa-4cdf-9f02-f2efbf5c96bd':'ticket_d32b3350-c1ca-473f-a188-531be1052ebd');
 console.log(JSON.stringify({version,url,frames}));
}
