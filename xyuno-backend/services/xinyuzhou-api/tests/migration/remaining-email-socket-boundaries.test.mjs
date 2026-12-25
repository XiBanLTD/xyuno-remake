import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,chmodSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHmac} from 'node:crypto';
import {privateText,emailAuthConfig} from '../../src/infrastructure/auth/email-config.js';
import {clientAddress} from '../../src/api/auth/client-address.js';
import {aliyunMailer,platformProvisioner} from '../../src/runtime/legacy-auth.js';
import {socketAuthentication,authenticationCloseCode} from '../../src/api/auth/socket-auth.js';
const privateFile=(dir,name,value)=>{const path=join(dir,name);writeFileSync(path,value,{mode:0o600});return path;};
const configFixture=t=>{const dir=mkdtempSync(join(tmpdir(),'email-provider-test-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const access='LTAIfixture0123456789',secret='fixtureSecret01234567890123456789',token='testManagementToken01234567890123456789';const config={publicOrigin:'https://app.example.test',management:'http://127.0.0.1:9090',appId:'pa_fixture',legalVersion:'2026-11',sender:'service@example.test',accessKeyFile:privateFile(dir,'access',`AccessKey ID ${access}\nAccessKey Secret ${secret}\n`),managementTokenFile:privateFile(dir,'token',token+'\nignored-line')};return{dir,config,access,secret,token};};

test('email configuration accepts only private files and explicit origin/proxy scopes',t=>{
 const {dir,config}=configFixture(t),file=privateFile(dir,'config',JSON.stringify(config));assert.equal(emailAuthConfig({}),null);assert.deepEqual(emailAuthConfig({WEBAPP2_EMAIL_AUTH_CONFIG_FILE:file}),config);
 assert.throws(()=>privateText('relative-file'),/absolute, private files/);chmodSync(file,0o644);assert.throws(()=>privateText(file),/absolute, private files/);chmodSync(file,0o600);
 const check=value=>{writeFileSync(file,JSON.stringify({...config,...value}));return emailAuthConfig({WEBAPP2_EMAIL_AUTH_CONFIG_FILE:file});};
 for(const publicOrigin of ['http://app.example.test','https://app.example.test/path','https://app.example.test/'])assert.throws(()=>check({publicOrigin}),/HTTPS/);
 for(const publicOrigin of ['http://127.0.0.1:4000','http://localhost:4000','http://[::1]:4000'])assert.equal(check({publicOrigin}).publicOrigin,publicOrigin);
 for(const management of ['https://127.0.0.1','http://remote.example.test','http://localhost/path'])assert.throws(()=>check({management}),/loopback origin/);
 for(const trustedProxyAddresses of ['127.0.0.1',['bad'],Array(17).fill('127.0.0.1')])assert.throws(()=>check({trustedProxyAddresses}),/explicit IP addresses/);
 assert.deepEqual(check({trustedProxyAddresses:['127.0.0.1','::1']}).trustedProxyAddresses,['127.0.0.1','::1']);
 assert.throws(()=>check({appId:'shared-sk'}),/APP, legal version and sender/);assert.throws(()=>check({sender:'name <a@b.test>'}),/APP, legal version and sender/);
});

test('trusted proxy walk stops at nearest untrusted hop and rejects malformed or oversized chains',()=>{
 const request=(peer,chain)=>({socket:{remoteAddress:peer},headers:{'x-forwarded-for':chain}}),trusted=['127.0.0.1','10.0.0.2'];
 assert.equal(clientAddress(request('192.0.2.10','198.51.100.2'),trusted),'192.0.2.10');assert.equal(clientAddress(request('::ffff:127.0.0.1','198.51.100.2, 10.0.0.2'),trusted),'198.51.100.2');
 assert.equal(clientAddress(request('127.0.0.1','198.51.100.2, 203.0.113.5'),trusted),'203.0.113.5');assert.equal(clientAddress(request('127.0.0.1','spoof, 10.0.0.2'),trusted),'127.0.0.1');assert.equal(clientAddress(request('127.0.0.1',Array(17).fill('10.0.0.2').join(',')),trusted),'127.0.0.1');
 assert.equal(clientAddress({headers:{}}),'unknown');assert.equal(clientAddress(request('127.0.0.1','::ffff:198.51.100.2'),trusted),'198.51.100.2');
});

test('Aliyun mail forms carry canonical signature, 12-second budget, and construction-time credentials',async t=>{
 const {config,secret}=configFixture(t),calls=[],timeouts=[];const realTimeout=AbortSignal.timeout;t.mock.method(AbortSignal,'timeout',ms=>{timeouts.push(ms);return realTimeout(ms);});
 const mail=aliyunMailer(config,async(url,options)=>{calls.push({url,options});return Response.json({RequestId:'accepted'});});
 writeFileSync(config.accessKeyFile,'rotated invalid file');const result=await mail({email:'a+b@example.test',code:'123456'});assert.deepEqual(result,{requestId:'accepted'});assert.deepEqual(timeouts,[12000]);assert.equal(calls.length,1);
 const {url,options}=calls[0];assert.equal(url,'https://dm.aliyuncs.com/');assert.equal(options.method,'POST');assert.equal(options.redirect,'error');assert.equal(options.headers['Content-Type'],'application/x-www-form-urlencoded');assert.ok(options.signal instanceof AbortSignal);
 const encoded=options.body,form=new URLSearchParams(encoded),signature=form.get('Signature'),canonical=encoded.slice(0,encoded.lastIndexOf('&Signature='));const percent=value=>encodeURIComponent(value).replace(/[!'()*]/g,char=>'%'+char.charCodeAt(0).toString(16).toUpperCase());
 assert.equal(signature,createHmac('sha1',secret+'&').update('POST&%2F&'+percent(canonical)).digest('base64'));assert.deepEqual([...new URLSearchParams(canonical).keys()],[...new URLSearchParams(canonical).keys()].sort());
 assert.equal(form.get('ToAddress'),'a+b@example.test');assert.equal(form.get('TextBody').includes('123456'),true);assert.equal(form.get('AccountName'),config.sender);assert.equal(form.get('ReplyToAddress'),'false');assert.equal(form.get('ClickTrace'),'0');assert.equal(form.get('Action'),'SingleSendMail');assert.match(form.get('Timestamp'),/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);assert.match(form.get('SignatureNonce'),/^[a-f0-9-]{36}$/);assert.ok(encoded.includes('a%2Bb%40example.test'));
 assert.throws(()=>aliyunMailer(config,async()=>Response.json({})),/Invalid email AccessKey file/);
});

test('mail transport and response errors stay generic and never automatically retry',async t=>{
 const {config}=configFixture(t);for(const response of [async()=>{throw new Error('secret upstream detail');},async()=>Response.json({Code:'LimitExceeded',RequestId:'x'}),async()=>Response.json({}),async()=>new Response('invalid json'),async()=>Response.json({RequestId:'x'},{status:500})]){
  let attempts=0;const mail=aliyunMailer(config,async()=>{attempts++;return response();});await assert.rejects(mail({email:'a@example.test',code:'654321'}),error=>{assert.equal(error.status,503);assert.equal(error.code,'email_unavailable');assert.deepEqual(error.details,{retry_after:60});assert.ok(!error.message.includes('secret'));return true;});assert.equal(attempts,1);
 }
});

test('provisioning preserves subject request, allocation checks, 12-second budget and token read timing',async t=>{
 const {config,token}=configFixture(t),requests=[],timeouts=[];const realTimeout=AbortSignal.timeout;t.mock.method(AbortSignal,'timeout',ms=>{timeouts.push(ms);return realTimeout(ms);});
 const allocation={app_id:config.appId,issued_sk:'sk-abcd.0123',device_id:'device',tenant_id:'tenant',key_id:'key',extra:'retained'};
 const provision=platformProvisioner(config,async(url,options)=>{requests.push({url,options});return Response.json(allocation);});writeFileSync(config.managementTokenFile,'rotatedManagementToken01234567890123456789');assert.deepEqual(await provision('subject:stable'),allocation);assert.deepEqual(timeouts,[12000]);assert.equal(requests.length,1);assert.equal(requests[0].url,config.management+'/api/internal/web-registration');assert.equal(requests[0].options.headers.Authorization,'Bearer '+token);assert.equal(requests[0].options.redirect,'error');assert.deepEqual(JSON.parse(requests[0].options.body),{subject:'subject:stable'});
 for(const change of [{app_id:'pa_other'},{issued_sk:'shared-invalid'},{device_id:''},{tenant_id:123},{key_id:null}]){let attempts=0;const allocate=platformProvisioner(config,async()=>{attempts++;return Response.json({...allocation,...change});});await assert.rejects(allocate('subject:stable'),{status:503,code:'registration_pending'});assert.equal(attempts,1);}
 writeFileSync(config.managementTokenFile,'short');assert.throws(()=>platformProvisioner(config),/Invalid email registration management token/);
});

const fakeSocket=()=>{const closes=[];return{closes,readyState:1,close(code,reason){closes.push({code,reason});this.readyState=3;}};};
test('socket initial authentication deadline stays at five seconds',t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});const socket=fakeSocket();let expired=0;socketAuthentication(socket,()=>expired++);t.mock.timers.tick(4999);assert.equal(socket.closes.length,0);t.mock.timers.tick(1);assert.deepEqual(socket.closes,[{code:1008,reason:'Authentication required'}]);assert.equal(expired,1);t.mock.timers.tick(10000);assert.equal(expired,1);
});
test('repeated authenticate frames cannot extend original ten-second service budget',t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});const socket=fakeSocket();let expired=0;const auth=socketAuthentication(socket,()=>expired++);t.mock.timers.tick(4999);auth.begin();assert.throws(()=>auth.begin(),{code:'already_authenticated'});t.mock.timers.tick(5000);assert.equal(socket.closes.length,0);assert.throws(()=>auth.begin(),{code:'already_authenticated'});t.mock.timers.tick(1);assert.deepEqual(socket.closes,[{code:1013,reason:'Authentication busy'}]);assert.equal(expired,1);assert.equal(auth.complete(),false);
});
test('socket absolute deadline rejects late promise before overdue timer gets a turn',t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});const socket=fakeSocket();const auth=socketAuthentication(socket,()=>{});auth.begin();t.mock.timers.setTime(11000);assert.equal(auth.complete(),false);assert.deepEqual(socket.closes,[{code:1013,reason:'Authentication busy'}]);
});
test('socket success and stop clear deadlines while malformed/rate-limit/service close codes remain distinct',t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});const socket=fakeSocket(),auth=socketAuthentication(socket,()=>{});auth.begin();t.mock.timers.tick(9999);assert.equal(auth.complete(),true);assert.equal(auth.complete(),false);t.mock.timers.tick(10000);assert.deepEqual(socket.closes,[]);
 const stopped=fakeSocket(),stop=socketAuthentication(stopped,()=>{});stop.stop();t.mock.timers.tick(20000);assert.deepEqual(stopped.closes,[]);
 assert.equal(authenticationCloseCode(new SyntaxError()),1008);for(const status of [400,401,403,404,409])assert.equal(authenticationCloseCode({status}),1008);for(const status of [429,500,503])assert.equal(authenticationCloseCode({status}),1013);assert.equal(authenticationCloseCode(new Error()),1013);
});
