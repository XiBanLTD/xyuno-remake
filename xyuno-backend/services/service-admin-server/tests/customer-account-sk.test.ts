import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fixture } from './business-voices-fixture.js';
import { createPlatformServices } from '../src/runtime/platform.js';
import { createManagementApp } from '../src/api/app.js';
import { BootstrapService } from '../src/business/bootstrap.js';
import { RootAndDigestCredentials,LegacyResponseCleaner } from '../src/infrastructure/credentials.js';

test('customer SK issue, recovery and reset retain device identity and refuse replay of stale secrets',async t=>{
    const f=await fixture(t),rootToken=randomUUID();
    const platform=createPlatformServices(f.pool,{deviceSecretFile:f.old.path+'.sk-key',registrationAppId:f.appId,
        runtimeRoutes:{appId:'',bySn:{},deviceCode:'',conversationVariable:''}},
        {withAdmission:work=>work(),active:()=>false,start:async()=>({})});
    await platform.registration.initialize();
    const bootstrap=new BootstrapService({findActiveManagementPrincipal:async()=>undefined,listDealerApplications:async()=>[]},
        new RootAndDigestCredentials(rootToken),{settings:{},voices:[],clientUrl:'',promptVariable:'',configuredSnCount:0},
        undefined,async()=>({id:'operator',name:'operator',role:'superadmin'}));
    const server=createServer(createManagementApp(bootstrap,new LegacyResponseCleaner([rootToken]),platform));
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
    const address=server.address();assert(address&&typeof address==='object');
    const call=(body:Record<string,unknown>,token:string=rootToken)=>fetch('http://127.0.0.1:'+address.port+'/api/internal/account-sk',
        {method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const scope={account_id:'acc_fixture',tenant_id:'root'},actor={actor_id:'operator-42'};
    const inspect={...scope,action:'inspect',device_id:null};
    assert.equal((await call(inspect,'ams-fixture')).status,403);
    const available=await call(inspect);
    assert.equal(available.status,200);
    assert.ok((await available.json()).applications.some((a:{id:string})=>a.id===f.appId));
    const operation_id=randomUUID(),subject='xyr_'+'b'.repeat(64);
    const issue={...scope,...actor,action:'issue',operation_id,subject,app_id:f.appId};
    const receipts=await Promise.all(Array.from({length:6},()=>call(issue)));
    const rows=await Promise.all(receipts.map(async response=>{assert.equal(response.status,200);return response.json();}));
    const first=rows[0];assert.ok(rows.every(r=>r.issued_sk===first.issued_sk));
    assert.equal((await call({...issue,operation_id:randomUUID()})).status,409);
    assert.equal((await call({...issue,actor_id:'another-operator'})).status,409);
    const bound=await (await call({...inspect,device_id:first.device_id})).json();
    assert.deepEqual(bound.binding,{app_id:f.appId,device_id:first.device_id,key_id:first.key_id});
    assert.equal('issued_sk' in bound,false);

    const reset={...issue,operation_id:randomUUID(),action:'reset',device_id:first.device_id,key_id:first.key_id};
    const resetResponse=await call(reset);assert.equal(resetResponse.status,200);
    const next=await resetResponse.json();assert.ok(next.issued_sk!==first.issued_sk);
    assert.equal(next.device_id,first.device_id);
    const receipt={...scope,...actor,action:'receipt',operation_id:reset.operation_id};
    const recovered=await (await call(receipt)).json();assert.ok(recovered.issued_sk===next.issued_sk);
    assert.equal((await call({...receipt,actor_id:'other'})).status,403);
    assert.equal((await call({...receipt,operation_id})).status,409);
    assert.equal((await call({...receipt,operation_id:randomUUID()})).status,404);
    await assert.rejects(platform.applications.resolve(first.issued_sk));
    assert.equal((await platform.applications.resolve(next.issued_sk)).user,first.device_id);
    const legacy={...reset,account_id:'acc_with_no_email',subject:null,device_id:f.device.device_id,
        key_id:f.device.key_id,operation_id:randomUUID()};
    const legacyResponse=await call(legacy);assert.equal(legacyResponse.status,200);
    const legacyKey=await legacyResponse.json();assert.equal(legacyKey.device_id,f.device.device_id);
    assert.equal((await call({...legacy,tenant_id:'another-tenant',operation_id:randomUUID()})).status,403);
    assert.equal((await f.pool.query('SELECT count(*)::int n FROM platform.customer_account_sk_operations')).rows[0].n,3);
    assert.equal((await f.pool.query("SELECT count(*)::int n FROM platform.access_audit WHERE actor_id='operator-42' AND action LIKE 'customer_sk_%'")).rows[0].n,3);
});
