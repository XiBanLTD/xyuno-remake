import {test} from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {generationIngress,type GenerationCredentials} from '../../src/api/cases/generation.js';

test('node credentials scope tenant lookup and revocation is immediate',async()=>{
    const a='a'.repeat(32),b='b'.repeat(32),c='c'.repeat(32);
    let credentials:GenerationCredentials={tenantA:{nodeA:a,nodeB:b},tenantB:{nodeC:c}};
    const app=express();
    generationIngress(()=>credentials,[],async tenant=>({tenant}),async()=>null,
        async(tenant,ids)=>({items:tenant==='tenantA' && (ids as string[]).includes('known')?[{id:'known'}]:[]}))(app);
    const server=app.listen(0,'127.0.0.1');
    await new Promise<void>(resolve=>server.once('listening',resolve));
    const address=server.address() as {port:number};
    const call=async(token:string,ids=['known','missing'])=>{
        const r=await fetch(`http://127.0.0.1:${address.port}/internal/v1/generation-reviews/lookup`,{
            method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({ids})});
        return {status:r.status,body:await r.json()};
    };
    try {
        assert.deepEqual(await call(a),await call(b));
        assert.deepEqual((await call(c)).body.data,{items:[]});
        assert.deepEqual(await call(c,['known']),await call(c,['missing']));
        credentials={tenantA:{nodeB:b},tenantB:{nodeC:c}};
        assert.equal((await call(a)).status,401);
        assert.equal((await call(b)).status,200);
        credentials={tenantA:{nodeB:c},tenantB:{nodeC:c}};
        assert.equal((await call(c)).status,401);
    } finally {await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});

 test('lookup never invokes asset staging when missing or trailing slash',async()=>{
  let staged=0;
  const app=express();
  generationIngress({t:'a'.repeat(32)},[],async()=>null,async()=>{staged++;})(app);
  const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
  try {
   for(const suffix of ['/lookup','/lookup/']) {
    const r=await fetch(`http://127.0.0.1:${(server.address() as {port:number}).port}/internal/v1/generation-reviews${suffix}`,{
     method:'POST',headers:{authorization:`Bearer ${'a'.repeat(32)}`,'content-type':'application/json'},body:JSON.stringify({account_id:'a',data:'x'})});
    assert.equal(r.status,404);
   }
   assert.equal(staged,0);
  } finally {await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
 });
