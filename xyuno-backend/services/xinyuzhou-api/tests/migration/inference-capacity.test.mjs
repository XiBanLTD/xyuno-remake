import test from 'node:test';
import assert from 'node:assert/strict';
import { LingxinInference } from '../../src/runtime/inference-gateway.js';
import { BusinessError } from '../../src/api/errors.js';
import http from 'node:http';
import { WebSocketServer } from 'ws';

test('capacity rejection rotates an attempt only after confirmed non-execution', async () => {
  const gateway=new LingxinInference({upstream:'http://127.0.0.1:1',credential:{}});
  gateway.execute=async()=>{throw new BusinessError(429,'upstream_busy','busy');};
  const options={requestId:'stable-id'};
  gateway.json=async path=>{assert.equal(path,'/gateway/v1/requests/stable-id');throw new BusinessError(404,'request_not_found','missing');};
  await assert.rejects(gateway.generate({}, {}, options),e=>e.code==='inference_capacity'&&!e.details.renew_request_id);
  gateway.json=async()=>({status:'failed',error:{code:'upstream_busy'}});
  await assert.rejects(gateway.generate({}, {}, options),e=>e.code==='inference_capacity'&&e.details.renew_request_id===true);
  for(const status of ['running','completed','cancelled','state_unknown']) {
    gateway.json=async()=>({status});
    await assert.rejects(gateway.generate({}, {}, options),e=>e.code==='inference_unavailable'&&!e.details.renew_request_id);
  }
  for(const code of ['upstream_busy','inference_unavailable']) {
    gateway.json=async()=>{throw new BusinessError(503,code,'offline');};
    await assert.rejects(gateway.generate({}, {}, options),{code:'inference_unavailable'});
  }
  gateway.execute=async()=>{throw new BusinessError(502,'lingxin_limit','supplier rejected');};
  gateway.json=async()=>assert.fail('supplier errors must not be reclassified as pre-execution capacity');
  await assert.rejects(gateway.generate({}, {}, options),{code:'lingxin_limit'});
});

test('HTTP text and WebSocket media both verify persisted capacity rejection', async t=>{
  const server=http.createServer((req,res)=>{
    res.setHeader('Content-Type','application/json');
    if(req.method==='POST'){req.resume();res.statusCode=429;res.end(JSON.stringify({error:{code:'upstream_busy'}}));}
    else res.end(JSON.stringify({status:'failed',error:{code:'upstream_busy'}}));
  });
  const sockets=new WebSocketServer({server});
  sockets.on('connection',socket=>socket.on('message',raw=>{
    const event=JSON.parse(raw);
    if(event.type==='session.start')socket.send(JSON.stringify({type:'session.ready'}));
    if(event.type==='text.submit')socket.send(JSON.stringify({type:'response.done',status:'failed',request_id:event.request_id,error:{code:'upstream_busy'}}));
  }));
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{for(const socket of sockets.clients)socket.terminate();sockets.close();await new Promise(r=>{server.close(r);server.closeAllConnections();});});
  const gateway=new LingxinInference({upstream:'http://127.0.0.1:'+server.address().port,credential:{token:'fixture'},timeout:1000});
  for(const audio of [undefined,{output:true}])
    await assert.rejects(gateway.generate({credential:'sk-fixture'},{messages:[{role:'user',content:'fixture'}],...(audio?{audio}:{})},{requestId:'fixture-id'}),
      e=>e.code==='inference_capacity'&&e.details.renew_request_id===true);
});
