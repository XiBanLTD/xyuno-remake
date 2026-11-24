import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { migrateAdminAuth } from '../src/data/admin-auth-migration.js';
import { PgAuthRepository } from '../src/data/admin-auth.js';
import { PgBootstrapRepository } from '../src/data/bootstrap-repository.js';
import { createManagementApp } from '../src/api/app.js';
import { BootstrapService } from '../src/business/bootstrap.js';
import { AdminAuthService } from '../src/business/admin-auth.js';
import { AdminPasswords } from '../src/infrastructure/admin-passwords.js';
import { RootAndDigestCredentials, LegacyResponseCleaner } from '../src/infrastructure/credentials.js';
import type { AdminSms, SmsDelivery } from '../src/ports/admin-sms.js';

test('admin SMS binding, exchange, concurrent limits and one-time proofs over HTTP', async t => {
  const cluster = temporaryPostgres();
  const pool = new pg.Pool(cluster.config);
  t.after(async () => { await pool.end(); cluster.close(); });
  await pool.query(`CREATE SCHEMA platform;
    CREATE TABLE platform.accounts(id text PRIMARY KEY,name text,role text,disabled integer DEFAULT 0);
    CREATE TABLE platform.access_keys(id text PRIMARY KEY,account_id text,digest text,revoked integer,expires_at bigint);
    CREATE TABLE platform.access_audit(actor_id text,action text,target text);
    INSERT INTO platform.accounts(id,name,role) VALUES ('root','Root','superadmin'),('dealer','Dealer','dealer'),('other','Other','dealer');`);
  await migrateAdminAuth(pool);
  await migrateAdminAuth(pool);
  const root = 'test-only-root';
  const legacy = new BootstrapService(new PgBootstrapRepository(pool), new RootAndDigestCredentials(root),
    { settings: {}, voices: [], clientUrl: '', promptVariable: '', configuredSnCount: 0 });
  const codes = new Map<string,string>();
  let delivery: SmsDelivery = 'sent';
  const hash = (s: string) => createHash('sha256').update(s).digest('hex');
  const sms: AdminSms = {
    budget: 100,
    phoneHash: hash,
    codeHash: (id, code) => hash(id + code),
    async send(_phone, code, id) { codes.set(id, code); return delivery; },
  };
  const svc = new AdminAuthService(new PgAuthRepository(pool), legacy, new AdminPasswords(), root, sms);
  const server = createManagementApp(legacy, new LegacyResponseCleaner([]), { adminAuth: svc }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve,reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address();
  assert(address && typeof address === 'object');
  async function call(path: string, body?: unknown, token = '') {
    const r = await fetch('http://127.0.0.1:' + (address as {port:number}).port + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return {status:r.status, data:await r.json() as any};
  }
  const loginPath = 'admin-auth/login/sms';
  const sendPath = 'admin-auth/sms/challenges';
  const binding = 'admin-users/dealer/phone/';
  const token = (await call('admin-auth/login/token', { token: root })).data.session_token;
  const phone = '+8613900000001', replacement = '+8613900000002';
  const sendLogin = (phone: string, request_id = randomUUID()) => call(sendPath, {phone,purpose:'login',request_id});
  const verify = (id: string, code = codes.get(id)) => call(loginPath, {challenge_id:id,code});
  const bind = (phone:string, purpose:string, revision:number) =>
    call(binding+'challenges', { phone, purpose, revision, request_id:randomUUID() }, token);
  const age = () => pool.query("UPDATE platform.admin_sms_challenges SET created_at=created_at-interval '1 hour'");
  const wrong = (id: string) => codes.get(id) === '000000' ? '000001' : '000000';
  await pool.query("UPDATE platform.admin_sessions SET verified_at=now()-interval '6 minutes' WHERE account_id='root'");
  const staleSession = await bind(phone,'bind-new',0);
  assert.equal(staleSession.status,403);
  assert.equal(staleSession.data.error.code,'reauth_required');
  assert.equal((await call('admin-auth/reauth',{token:root},token)).status,200);
  assert.equal((await call('admin-auth/config')).data.methods.sms, true);
  assert.equal((await sendLogin('+100')).status,400);
  const unbound = await sendLogin(replacement);
  assert.equal(unbound.status,200);
  assert.equal(codes.size,0);
  assert.equal((await verify(unbound.data.challenge_id,'000000')).status,401);
  assert.equal((await sendLogin(replacement)).status,429);
  const first = (await bind(phone,'bind-new',0)).data.challenge_id;
  assert(codes.has(first));
  assert.equal((await verify(first)).status,401);
  assert.equal((await call(binding+'confirm/'+first,undefined,token)).data.bound,false);
  const proof = { revision:0, challenge_id:first, code:codes.get(first) };
  const secondSession = (await call('admin-auth/login/token', { token:root })).data.session_token;
  assert.equal((await call(binding+'confirm',proof,secondSession)).status,400);
  const bound = await call(binding+'confirm',proof,token);
  assert.equal(bound.status,200);
  assert.equal((await call(binding+'confirm/'+first,undefined,secondSession)).data.bound,true);
  assert.equal(bound.data.phone_masked,'+86 139****0001');
  await age();

  const request = randomUUID();
  const simultaneous = await Promise.all([sendLogin(phone,request),sendLogin(phone,request)]);
  assert.deepEqual(simultaneous.map(r=>r.status),[200,200]);
  const challenge = simultaneous[0]!.data.challenge_id;
  assert.equal(simultaneous[1]!.data.challenge_id,challenge);
  assert.equal(codes.size,2);
  await pool.query("UPDATE platform.admin_sms_challenges SET created_at=clock_timestamp()-interval '40 seconds' WHERE id=$1",[challenge]);
  const replay = await sendLogin(phone,request);
  assert.equal(replay.data.challenge_id,challenge);
  assert(replay.data.retry_after >= 18 && replay.data.retry_after <= 20);
  assert.equal(codes.size,2);
  assert.equal((await sendLogin(replacement,request)).status,409);
  const attempts = await Promise.all([verify(challenge),verify(challenge)]);
  assert.deepEqual(attempts.map(r=>r.status).sort(),[200,401]);
  const session = attempts.find(r=>r.status===200)!.data;
  assert.equal(session.principal.tenant_id,'dealer');
  const beforeChange = (await call('admin-auth/profile',undefined,session.session_token)).data;
  assert.equal(beforeChange.phone_masked,'+86 139****0001');
  assert.equal((await call('admin-auth/profile',{ revision:beforeChange.revision,phone:'+8613900000003' },session.session_token)).status,403);
  assert.equal((await call('admin-auth/me',undefined,session.session_token)).data.login_method,'sms');
  assert.equal((await call('admin-users/other',undefined,session.session_token)).status,403);
  assert.equal((await verify(challenge)).status,401);
  await age();

  const old = (await bind(phone,'bind-old',1)).data.challenge_id;
  const next = (await bind(replacement,'bind-new',1)).data.challenge_id;
  const change = {revision:1,phone:replacement,challenge_id:next,code:codes.get(next),old_challenge_id:old,old_code:codes.get(old)};
  assert.equal((await call(binding+'confirm',{...change,phone},token)).status,400);
  assert.equal((await call(binding+'confirm',{...change,old_code:undefined},token)).status,400);
  assert.equal((await call(binding+'confirm',{...change,code:wrong(next)},token)).status,400);
  assert.equal((await call(binding+'confirm',change,token)).status,200);
  assert.equal((await call('admin-auth/me',undefined,session.session_token)).status,401);
  await age();

  delivery = 'unknown';
  const uncertainId = randomUUID();
  const uncertain = await sendLogin(replacement,uncertainId);
  const count = codes.size;
  assert.equal((await sendLogin(replacement,uncertainId)).data.challenge_id, uncertain.data.challenge_id);
  await pool.query("UPDATE platform.admin_sms_challenges SET created_at=now()-interval '2 min' WHERE id=$1",[uncertain.data.challenge_id]);
  assert.equal((await sendLogin(replacement)).status,429);
  assert.equal(codes.size,count);
  assert.equal((await verify(uncertain.data.challenge_id)).status,200);
  delivery = 'sent';
  await age();
  const race = await Promise.all([sendLogin(replacement),sendLogin(replacement)]);
  assert.deepEqual(race.map(r=>r.status).sort(),[200,429]);
  const guess = race.find(r=>r.status===200)!.data.challenge_id;
  for(let i=0;i<5;i++) assert.equal((await verify(guess,wrong(guess))).status,401);
  assert.equal((await verify(guess)).status,401);
  await age();
  const expired = (await sendLogin(replacement)).data.challenge_id;
  await pool.query('UPDATE platform.admin_sms_challenges SET expires_at=now() WHERE id=$1',[expired]);
  assert.equal((await verify(expired)).status,401);
  await age();
  const stale = (await sendLogin(replacement)).data.challenge_id;
  await pool.query("UPDATE platform.accounts SET disabled=1 WHERE id='dealer'");
  await pool.query("UPDATE platform.accounts SET disabled=0 WHERE id='dealer'");
  assert.equal((await verify(stale)).status,401);

  await age();
  const numbered = (index:number) => '+86138000' + String(index).padStart(5,'0');
  const concurrent = await Promise.all(Array.from({length:21},(_,index) => sendLogin(numbered(index))));
  assert.equal(concurrent.filter(r=>r.status===200).length,20);
  assert.equal(concurrent.filter(r=>r.status===429).length,1);
  await age();

  const limitedPhone = numbered(30);
  for (let i=0;i<5;i++) {
    const response = await sendLogin(limitedPhone);
    assert.equal(response.status,200);
    await pool.query("UPDATE platform.admin_sms_challenges SET created_at=now()-interval '2 minutes' WHERE id=$1",
      [response.data.challenge_id]);
  }
  assert.equal((await sendLogin(limitedPhone)).status,429);
  // Saving while SMS is disabled enables password login only. OTP requires proof of possession.
  await age();
  const offline = new AdminAuthService(new PgAuthRepository(pool), legacy, new AdminPasswords(), root);
  const profile = await offline.profile('Bearer ' + token);
  const saved = await offline.updateProfile('Bearer ' + token, {revision:profile.revision, phone:'13812345678'}, '127.0.0.1');
  assert.equal(saved.phone, '+8613812345678');
  assert.equal(saved.phone_verified, false);
  const unverified = await sendLogin(saved.phone!);
  assert.equal(codes.has(unverified.data.challenge_id), false);
  assert.equal((await verify(unverified.data.challenge_id, '000000')).status, 401);
  await age();
  const verifyPath = 'admin-users/root/phone/';
  const sent = await call(verifyPath+'challenges', {phone:saved.phone, purpose:'bind-new', revision:saved.revision, request_id:randomUUID()},token);
  const proofId = sent.data.challenge_id;
  assert.equal((await call(verifyPath+'confirm',{revision:saved.revision, phone:saved.phone,
    challenge_id:proofId,code:codes.get(proofId)},token)).data.phone_verified,true);
  await age();
  const fresh = await sendLogin(saved.phone!);
  assert.equal((await verify(fresh.data.challenge_id)).data.principal.id, 'root');
  await age();
  const obsolete = await sendLogin(saved.phone!);
  const newSession = (await call('admin-auth/login/token', {token:root})).data.session_token;
  const before = (await call('admin-auth/profile',undefined,newSession)).data;
  assert.equal(before.phone_verified,true);
  const replaced = await call('admin-auth/profile',{revision:before.revision,phone:'13812345679'},newSession);
  assert.equal(replaced.data.phone_verified,false);
  assert.equal((await verify(obsolete.data.challenge_id)).status,401);
  const changed = await sendLogin('13812345679');
  assert.equal(codes.has(changed.data.challenge_id),false);

});
