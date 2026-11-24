import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { fixture } from '../helpers/email-fixture.mjs';
import { createEmail } from '../../src/runtime/email.js';
import { migrateComponent } from '../../src/data/migrations/runner.js';

const digest = value => createHash('sha256').update(value).digest('hex');
test('durable SK rotation resumes after lost platform response and never transfers device identity', async t => {
  const f = await fixture(t);
  await f.db.transaction(db => migrateComponent(db, 'sessions', f.db.schema));
  const address = '98911@qq.com';
  await f.auth.code(address, 'setup');
  const { account_id: accountId, issued_sk: original } = await f.auth.register(f.body(address), 'setup');
  const [allocated] = f.allocations.values();
  const session = digest('first browser'), other = digest('second browser');
  await f.db.query("INSERT INTO browser_sessions(digest,account_id,credential,idle_until,expires_at) SELECT s,$1,$2,now()+interval '1 day',now()+interval '2 days' FROM unnest($3::text[]) AS s",
    [accountId, f.credential.seal(original), [session, other]]);
  const requests = [], results = new Map();
  let loseResponse = true, wrongOwner = false;
  const rotateSk = async input => {
    requests.push({...input});
    if (!results.has(input.operation_id)) {
      const keyId = randomBytes(12).toString('hex');
      results.set(input.operation_id, { ...allocated, key_id: keyId, issued_sk: 'sk-'+keyId+'.'+randomBytes(32).toString('hex') });
    }
    if (loseResponse) { loseResponse=false; throw Error('response lost after platform commit'); }
    const result = results.get(input.operation_id);
    return wrongOwner ? {...result,device_id:'another-device'} : result;
  };
  const verified = [];
  const auth = () => createEmail(f.db, f.credential, {...f.config, rotateSk, verifyLoginDevice: async binding => { verified.push(binding); }});
  const id = randomUUID(), send = (auth, sid=session, op=id) => auth.rotateSk(accountId, sid, op);
  await assert.rejects(send(auth(), digest('other account')), {code:'session_expired'});
  assert.equal(requests.length, 0);
  await assert.rejects(send(auth()), /response lost/);
  assert.equal(requests[0].key_id, allocated.key_id);
  assert.equal(requests[0].device_id, allocated.device_id);
  await assert.rejects(send(auth(),session,randomUUID()), {code:'sk_rotation_pending'});
  wrongOwner=true;
  await assert.rejects(send(auth()), {code:'sk_rotation_identity_mismatch'});
  const login = { email: address, password:f.body(address).password };
  await assert.rejects(auth().login({...login,password:'not-this-password'},'test'), {code:'invalid_credentials'});
  assert.equal(requests.length, 2);
  wrongOwner=false;
  const loggedIn=await auth().login(login,'test');
  const current=results.get(id);
  assert.equal(loggedIn.account_id,accountId);
  assert.equal(loggedIn.issued_sk,current.issued_sk);
  assert.deepEqual(verified,[{key_id:current.key_id,tenant_id:allocated.tenant_id,device_id:allocated.device_id}]);
  assert.notEqual(current.issued_sk,original);
  assert.equal(results.size,1);
  assert.deepEqual(requests[0],requests[2]);
  assert.equal((await f.db.query('SELECT count(*) AS n FROM browser_sessions WHERE account_id=$1',[accountId])).rows[0].n,'0');
  await assert.rejects(send(auth(),other), {code:'session_expired'});
  const [binding]=(await f.db.query('SELECT a.upstream_user_id,e.credential,t.upstream_token_id FROM accounts a JOIN email_accounts e ON e.account_id=a.id JOIN account_tokens t ON t.account_id=a.id AND t.digest=$2 WHERE a.id=$1',[accountId,digest(current.issued_sk)])).rows;
  assert.equal(binding.upstream_user_id,allocated.device_id);
  assert.equal(binding.upstream_token_id,current.key_id);
  assert.notEqual(binding.credential,current.issued_sk);
  const [intent]=(await f.db.query('SELECT * FROM email_sk_rotations WHERE account_id=$1',[accountId])).rows;
  assert.ok(intent.completed_at);
  assert(!JSON.stringify(intent).includes('sk-'));
});

test('login resolves only the stored key ID and distinguishes revoked or disabled devices from service failures', async t => {
  const { platformLoginVerifier } = await import('../../src/infrastructure/auth/email-provider.js');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = mkdtempSync(join(tmpdir(), 'login-resolve-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const tokenFile = join(directory, 'management');
  writeFileSync(tokenFile, randomBytes(32).toString('hex'), {mode:0o600});
  const binding={key_id:'k',tenant_id:'dealer',device_id:'d'};
  const principal={role:'device',key_id:'k',tenant:'dealer',user:'d',device_id:'d'};
  let status=200, body=principal;
  const verify=platformLoginVerifier({management:'http://localhost',managementTokenFile:tokenFile}, async (url, opts) => {
    assert.equal(url, 'http://localhost/api/internal/resolve');
    assert.deepEqual(JSON.parse(opts.body), {key_id:'k'});
    return Response.json(body,{status});
  });
  await verify(binding);
  body={...principal,tenant:'other'};
  await assert.rejects(verify(binding), {code:'sk_binding_changed'});
  for (const [http,message,code] of [
    [401,'设备 SK 无效、过期或已撤销。','authorization_failed'],
    [403,'设备或应用已停用，或设备权益已到期。','device_disabled'],
    [401,'管理口令无效或已停用；设备 SK 仅用于 API/WS。','authorization_unavailable'],
    [503,'暂不可用','authorization_unavailable']
  ]) {
    status=http; body={error:{message}};
    await assert.rejects(verify(binding),{code});
  }
});
