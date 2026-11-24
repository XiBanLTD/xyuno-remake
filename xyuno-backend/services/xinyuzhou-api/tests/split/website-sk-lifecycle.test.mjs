import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture as clientFixture } from '../helpers/email-fixture.mjs';
import { createXinyuzhouServer } from '../../src/runtime/server.js';
import { createBusinessApi } from '../../src/runtime/application.js';
const adminModule = path => import(new URL('../../../service-admin-server/'+path,import.meta.url).href);
const { fixture: platformFixture } = await adminModule('tests/business-voices-fixture.ts');
const { createManagementApp } = await adminModule('src/api/app.ts');
const { BootstrapService } = await adminModule('src/business/bootstrap.ts');
const { PgBootstrapRepository } = await adminModule('src/data/bootstrap-repository.ts');
const { RootAndDigestCredentials, LegacyResponseCleaner } = await adminModule('src/infrastructure/credentials.ts');
const { createPlatformServices } = await adminModule('src/runtime/platform.ts');

const listen = server => new Promise(resolve => server.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+server.address().port)));
async function close(server) {
    await new Promise(resolve => {server.close(resolve); server.closeAllConnections();});
    await server.businessClosed;
}
async function setup(t) {
    const client = await clientFixture(t), admin = await platformFixture(t);
    const serviceToken = randomBytes(32).toString('hex'), tokenFile = join(client.dir,'management.token');
    writeFileSync(tokenFile,serviceToken,{mode:0o600});
    const platform = createPlatformServices(admin.pool,{deviceSecretFile:admin.old.path+'.sk-key',registrationAppId:admin.appId,runtimeRoutes:{bySn:{}}},
        {withAdmission:work=>work(),active:()=>false});
    await platform.registration.initialize();
    const bootstrap = new BootstrapService(new PgBootstrapRepository(admin.pool), new RootAndDigestCredentials(serviceToken),
        {settings:{},voices:[],clientUrl:'',promptVariable:'',configuredSnCount:0});
    const calls=[];
    const service = createManagementApp(bootstrap,new LegacyResponseCleaner([serviceToken]),platform);
    const management = http.createServer((req,res)=>{calls.push(req.url);service(req,res);});
    const managementUrl = await listen(management);
    // The C++ gateway is independent of both HTTP servers. Exercise its identity
    // response contract against the current platform credentials on each login.
    const gateway = http.createServer(async(req,res)=>{
        res.setHeader('Content-Type','application/json');
        try {
            const p = await platform.applications.resolve(req.headers.authorization?.slice(7));
            res.end(JSON.stringify({tenant_id:p.tenant,user_id:p.user,token_id:p.key_id,application_id:p.binding.application_id,scopes:p.scopes}));
        } catch {res.writeHead(401);res.end('{}');}
    });
    const gatewayUrl = await listen(gateway);
    const config={...client.config,appId:admin.appId,management:managementUrl,managementTokenFile:tokenFile,provision:undefined};
    const migration=createBusinessApi({role:'migration',postgres:client.postgres,schema:client.schema,upstream:gatewayUrl,management:managementUrl,credentialFile:join(client.dir,'service.token'),emailAuth:config,assetStorage:null});
    try {await migration.ready;} finally {await migration.close();}
    const adminToken=randomUUID();
    const website = createXinyuzhouServer({role:'client',adminToken,config:{postgres:client.postgres,upstream:gatewayUrl,management:managementUrl,
        credentialFile:join(client.dir,'service.token'),legacyMode:'none',emailAuth:config},schema:client.schema,assetStorage:null});
    const origin=await listen(website);config.publicOrigin=origin;
    client.cleanup.push(async()=>{await close(website);await close(gateway);await close(management);});
    async function request(path,body,headers={}) {
        const response=await fetch(origin+'/api/v1/auth/'+path,{method:body===undefined?'GET':'POST',
            headers:{Origin:origin,'Content-Type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)});
        return {status:response.status,value:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
    }
    return {client,admin,serviceToken,calls,managementUrl,gatewayUrl,config,origin,request,website,adminToken};
}
test('website registration, password login and SK rotation span independent client and platform databases', async t => {
    const {client,admin,serviceToken,calls,managementUrl,request}=await setup(t);
    const email='8426951@qq.com', body={...client.body(email),invitation:'',xiaohongshu_id:'skrotation123'};
    const code=await request('email-code',{email});assert.equal(code.status,200,code.value.error?.code);
    body.code=client.deliveries.at(-1).code;
    const registered=await request('register',body);
    assert.equal(registered.status,200,registered.value.error?.code);
    const account=registered.value.account_id;
    assert.deepEqual(Object.keys(registered.value).sort(),['account_id','csrf_token']);
    assert.ok(calls.includes('/api/internal/web-registration'));
    const device=(await admin.pool.query('SELECT device_id FROM platform.web_registrations')).rows[0].device_id;
    async function reveal() {
        const response=await fetch(managementUrl+'/api/access',{method:'POST',headers:{Authorization:'Bearer '+serviceToken,'Content-Type':'application/json'},
            body:JSON.stringify({action:'reveal_device_key',device_id:device})});
        assert.equal(response.status,200);
        return (await response.json()).issued_sk;
    }
    const old=await reveal();
    const password={email,password:body.password};
    const signedIn=await request('login',password);assert.equal(signedIn.status,200);
    assert.equal(signedIn.value.account_id,account);
    assert.ok(calls.includes('/api/internal/resolve'));
    const headers={Cookie:signedIn.cookie,'X-CSRF-Token':signedIn.value.csrf_token,'Idempotency-Key':randomUUID()};
    assert.equal((await request('rotate-sk',{}, {...headers,Origin:'https://foreign.invalid'})).status,403);
    assert.equal((await request('rotate-sk',{}, {...headers,'X-CSRF-Token':''})).status,403);
    assert.equal((await request('rotate-sk',{device_id:device},headers)).status,400);
    assert.equal(calls.includes('/api/internal/web-registration/rotate'),false);
    const rotated=await request('rotate-sk',{},headers);
    assert.equal(rotated.status,200,rotated.value.error?.code);
    assert.deepEqual(rotated.value,{rotated:true,reauthentication_required:true});
    assert.equal(calls.filter(path=>path==='/api/internal/web-registration/rotate').length,1);
    assert.equal((await request('session',undefined,{Cookie:signedIn.cookie})).status,401);
    assert.equal((await request('session',undefined,{Cookie:registered.cookie})).status,401);
    assert.equal((await request('exchange',{sk:old})).status,401);
    const replacement=await reveal();assert.ok(replacement && replacement!==old);
    const exchanged=await request('exchange',{sk:replacement});assert.equal(exchanged.status,200);assert.equal(exchanged.value.account_id,account);
    const relogin=await request('login',password);assert.equal(relogin.status,200);assert.equal(relogin.value.account_id,account);
    assert.equal((await admin.pool.query('SELECT count(*)::int AS n FROM platform.web_registrations')).rows[0].n,1);
});

test('business admin delivers a local customer SK and resets a non-email customer without splitting Token history',async t=>{
    const {client,admin,request,website,adminToken,serviceToken,managementUrl}=await setup(t);
    const peer=await listen(website.internal);
    // Business has its own database and can only reach the client data through the delegated HTTP listener.
    const {localPilotDatabase}=await import('../helpers/local-pilot-database.mjs');
    const businessDb=await localPilotDatabase();
    const business=createXinyuzhouServer({role:'business-admin',adminPeer:{origin:peer,token:adminToken},
        config:{postgres:businessDb.config,management:managementUrl,legacyMode:'none'},assetStorage:null});
    const origin=await listen(business);
    client.cleanup.push(async()=>{await close(business);await businessDb.close();});
    const call=async(path,body,key,token=serviceToken)=>{
        const r=await fetch(origin+'/admin/v1/product/accounts/'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,
            'Content-Type':'application/json',...(key?{'Idempotency-Key':key}:{})},body:body?JSON.stringify(body):undefined});
        const data=await r.json();return {status:r.status,code:data.code,data:data.data,cache:r.headers.get('cache-control')};
    };
    const ok=async(path,...args)=>{const r=await call(path,...args);assert.equal(r.status,200,r.code);return r.data;};
    const created=await ok('create',{email:'customer@example.com',password:'test-password-1234',name:'未开通的客户',is_beta:true},randomUUID());
    const customer=created.id,skPath=customer+'/sk';
    const initial=await ok(skPath);assert.equal(initial.state,'unbound');assert.ok(initial.applications.some(a=>a.id===admin.appId));
    const op=randomUUID(),issue={action:'issue',app_id:admin.appId};
    const first=await call(skPath,issue,op);assert.equal(first.status,200,first.code);assert.match(first.cache,/no-store/);
    assert.ok(first.data.issued_sk.startsWith('sk-'));
    const repeated=await ok(skPath,issue,op);assert.ok(repeated.issued_sk===first.data.issued_sk);
    const bound=await ok(skPath);assert.equal(bound.state,'bound');assert.equal(bound.device_id,first.data.device_id);
    assert.equal(Object.hasOwn(bound,'issued_sk'),false);
    const passwordLogin=await request('login',{email:'customer@example.com',password:'test-password-1234'});
    assert.equal(passwordLogin.status,200,passwordLogin.value.error?.code);assert.equal(passwordLogin.value.account_id,customer);
    const localKeyLogin=await request('exchange',{sk:first.data.issued_sk});assert.equal(localKeyLogin.value.account_id,customer);

    const device=admin.device.device_id,oldKey=admin.device.issued_sk;
    const login=await request('exchange',{sk:oldKey});assert.equal(login.status,200);
    const account=login.value.account_id,path=account+'/sk';
    await client.db.query("UPDATE accounts SET registration_source='xiaohongshu',xiaohongshu_id='fixture_xhs' WHERE id=$1",[account]);
    assert.equal((await client.db.query('SELECT count(*)::int AS n FROM email_accounts WHERE account_id=$1',[account])).rows[0].n,0);
    const billing=client.schema+'_billing';
    await client.db.query(`INSERT INTO "${billing}".wallets(tenant_id,user_id) VALUES ('root',$1)`,[device]);
    async function usage(label,input,output) {
        await client.db.query(`INSERT INTO "${billing}".executions(tenant_id,user_id,request_id,fingerprint,model,price,purpose,status,usage)
            VALUES ('root',$1,$2,'f','test-model','{}','user','settled',$3::jsonb)`,[device,label,JSON.stringify({prompt_tokens:input,completion_tokens:output})]);
    }
    await usage('before-reset',11,4);
    const original=await ok(path);assert.equal(original.device_id,device);assert.equal(original.state,'bound');
    const reset=await ok(path,{action:'reset'},randomUUID());assert.ok(reset.issued_sk!==oldKey);assert.equal(reset.device_id,device);
    assert.equal((await request('exchange',{sk:oldKey})).status,401);
    assert.equal((await request('session',undefined,{Cookie:login.cookie})).status,401);
    assert.equal((await request('exchange',{sk:reset.issued_sk})).value.account_id,account);
    await usage('after-reset',7,2);
    const stats=await ok(account+'/data-statistics');
    assert.equal(stats.model.input_tokens,'18');assert.equal(stats.model.output_tokens,'6');assert.equal(stats.model.total_tokens,'24');
});
