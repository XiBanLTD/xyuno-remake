import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import WebSocket from 'ws';
import { fixture } from '../helpers/email-fixture.mjs';

import { createXinyuzhouServer } from '../../src/runtime/server.js';

const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r('http://127.0.0.1:' + s.address().port)));
const close = async s => { if (s) { clearInterval(s.business?.product.dashboardSampler); await new Promise(r => { s.close(r); s.closeAllConnections(); }); await s.businessClosed; } };
for (const mode of ['independent']) test(`${mode}: browser cookie HTTP/WS, CSRF, rotation, logout and suspension`, async t => {
  const f = await fixture(t); let revoked = false, server, edge, pauseIdentity;
  const upstream = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const a = [...f.allocations.values()].find(x => 'Bearer ' + x.issued_sk === req.headers.authorization);
    if (!a || revoked) { res.writeHead(401); res.end('{}'); return; }
    if (req.url === '/gateway/v1/identity' && pauseIdentity) {
      const gate = pauseIdentity; pauseIdentity = undefined; gate.enter(); await gate.wait;
    }
    if (req.url === '/gateway/v1/identity') res.end(JSON.stringify({ tenant_id: a.tenant_id, user_id: a.device_id, token_id: a.key_id,
      application_id: a.app_id, scopes: ['history:read','history:write','chat:text'] }));
    else res.end(JSON.stringify({ accepted: true, version: 'fixture', text: true }));
  });
  const target = await listen(upstream);
  f.cleanup.push(async () => { await close(edge); await close(server); await close(upstream); });
  server = createXinyuzhouServer({ config:{postgres:f.postgres,upstream:target,management:target,credentialFile:join(f.dir,'service.token'),legacyMode:'none',emailAuth:f.config},schema:f.schema,assetStorage:null });
  let origin = await listen(server);
  f.config.publicOrigin = origin;
  const call = async (path, method='GET', body, headers={}) => {
    const r = await fetch(origin+'/api/v1'+path,{method,headers:{Origin:origin,'Content-Type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')};
  };
  await f.auth.code('800001@qq.com','setup');
  const registered = await call('/auth/register','POST',f.body('800001@qq.com'));
  assert.equal(registered.status,200,JSON.stringify(registered));
  assert.deepEqual(Object.keys(registered.body).sort(),['account_id','csrf_token']);
  assert(!JSON.stringify(registered.body).includes('sk-'));
  assert.match(registered.cookie,/Path=\/webapp2\/; HttpOnly; Secure; SameSite=Lax/);
  assert(!registered.cookie.includes('Domain='));
  const cookie=registered.cookie.split(';')[0], csrf=registered.body.csrf_token;
  const headers={Cookie:cookie,'X-CSRF-Token':csrf};
  const restored=await call('/auth/session','GET',undefined,{Cookie:cookie});
  assert.deepEqual(restored.body,registered.body);
  assert.equal((await call('/me','GET',undefined,headers)).body.account_id,registered.body.account_id);
  assert.equal((await call('/works','POST',{kind:'character',name:'无 CSRF',content:{}},{Cookie:cookie})).status,403);
  assert.equal((await call('/works','POST',{kind:'character',name:'跨站',content:{}},{...headers,Origin:'https://evil.invalid'})).status,403);
  assert.equal((await call('/me','GET',undefined,{...headers,'X-CSRF-Token':'stale-tab'})).status,403);
  assert.equal((await call('/platform/configurations','GET',undefined,headers)).status,200);
  assert.equal((await call('/platform/admin/users','GET',undefined,headers)).status,404);
  const row=(await f.db.query('SELECT * FROM browser_sessions')).rows[0];
  assert.equal(row.digest,createHash('sha256').update(cookie.split('=')[1]).digest('hex'));
  assert(!row.credential.includes('sk-'));
  assert(+row.expires_at-+row.created_at<=30*86400000+1000);
  assert(+row.idle_until-+row.created_at<=7*86400000+1000);
  const sk=[...f.allocations.values()][0].issued_sk;
  assert.equal((await call('/me','GET',undefined,{Authorization:'Bearer '+sk})).status,200,'Other clients retain Bearer');
  const open = (path, protocol, extra={}) => new Promise((resolve,reject) => {
    const socket=new WebSocket(origin.replace('http:','ws:')+'/api/v1/'+path,protocol,{headers:{Cookie:cookie,Origin:origin,...extra}});
    socket.on('error',reject);socket.once('open',()=>socket.send(JSON.stringify({type:'authenticate'})));
    socket.once('message',raw=>resolve({socket,first:JSON.parse(raw)}));
  });
  // Reuse the actual advertised paths, not a synthetic auth-only socket.
  const {socket:social,first}=await open('social/ws','xinban.social.v1');
  assert.equal(first.type,'session.ready');
  const closed=new Promise(r=>social.once('close',r));
  assert.equal((await call('/auth/logout','POST',{},headers)).status,200);
  await Promise.race([closed,new Promise((_,r)=>setTimeout(()=>r(Error('Logged-out socket kept reading')),5000).unref())]);
  assert.equal((await call('/auth/session','GET',undefined,{Cookie:cookie})).status,401);
  assert.equal((await call('/me','GET',undefined,headers)).status,401);
  const exchange=await call('/auth/exchange','POST',{sk});
  assert.equal(exchange.status,200);
  const next={Cookie:exchange.cookie.split(';')[0],'X-CSRF-Token':exchange.body.csrf_token};
  assert.equal((await call('/auth/exchange','POST',{sk},{Origin:'https://evil.invalid'})).status,403);
  revoked=true;
  assert.equal((await call('/me','GET',undefined,next)).status,401);
  revoked=false;
  await f.db.query("UPDATE accounts SET product_status='suspended' WHERE id=$1",[registered.body.account_id]);
  assert.equal((await call('/auth/session','GET',undefined,next)).status,401);
  assert.equal((await call('/auth/logout','POST',{}, { ...next, 'X-CSRF-Token': 'invalid' })).status,403);
  assert.equal((await call('/auth/logout','POST',{},next)).status,200);
  await f.db.query("UPDATE accounts SET product_status='active' WHERE id=$1",[registered.body.account_id]);
  assert.equal((await call('/auth/session','GET',undefined,next)).status,401,'Logged out suspended accounts stay revoked after reactivation');
  // A restored session row is only request-local input. Logout while the
  // upstream identity call is pending must still invalidate the restore.
  const racing = await call('/auth/exchange','POST',{sk});
  const raceHeaders = { Cookie: racing.cookie.split(';')[0], 'X-CSRF-Token': racing.body.csrf_token };
  let entered, release;
  const checkpoint = new Promise(resolve => { entered = resolve; });
  pauseIdentity = { enter: entered, wait: new Promise(resolve => { release = resolve; }) };
  const pendingRestore = call('/auth/session','GET',undefined,raceHeaders);
  try {
    await checkpoint;
    assert.equal((await call('/auth/logout','POST',{},raceHeaders)).status,200);
  } finally { release(); }
  assert.equal((await pendingRestore).status,401,'Late restore must not authorize a logged-out cookie');
  const renewed = await call('/auth/exchange','POST',{sk});
  assert.equal(renewed.status,200);
  await f.db.query("UPDATE browser_sessions SET idle_until=now()-interval '1 second'");
  assert.equal((await call('/auth/session','GET',undefined,{Cookie:renewed.cookie.split(';')[0]})).status,401);
});
