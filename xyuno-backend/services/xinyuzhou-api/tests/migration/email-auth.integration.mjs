import { betaAccountsWrite } from '../../src/runtime/product-accounts.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import http from 'node:http';
import { EmailAuth } from '../../src/runtime/legacy-auth.js';

import { createXinyuzhouServer } from '../../src/runtime/server.js';

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + server.address().port)));
const close = async server => { if (server) { await new Promise(r => { server.close(r); server.closeAllConnections(); }); await server.businessClosed; } };
import { fixture } from '../helpers/email-fixture.mjs';

test('codes: atomic cooldown, attempts, expiration, provider failure and durable throttle', async t => {
  const f = await fixture(t), email = '100001@qq.com';
  const parallel = await Promise.allSettled(Array.from({ length: 8 }, () => f.auth.code(email, 'ip-a')));
  assert.equal(parallel.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(f.deliveries.length, 1);
  const wrong = f.body(email, { code: f.deliveries[0].code === '0000' ? '9999' : '0000' });
  for (let i = 0; i < 3; i++) await assert.rejects(f.auth.register(wrong, 'ip-a'), { code: 'invalid_code' });
  await assert.rejects(f.auth.register(f.body(email), 'ip-a'), { code: 'invalid_code' });
  assert.equal(f.allocations.size, 0);
  f.advance(61000);
  await f.auth.code(email, 'ip-a');
  f.advance(300001);
  await assert.rejects(f.auth.register(f.body(email), 'ip-a'), { code: 'invalid_code' });
  f.failMail(true);
  await assert.rejects(f.auth.code('100002@qq.com', 'ip-a'), { code: 'email_unavailable' });
  f.failMail(false);
  const restarted = new EmailAuth(f.db, f.credential, f.config);
  await assert.rejects(restarted.code('100002@qq.com', 'ip-b'), { code: 'auth_rate_limited' });
  f.advance(61000);
  await restarted.code('100002@qq.com', 'ip-b');
  assert.equal(f.deliveries.at(-1).email, '100002@qq.com');
  const { rows } = await f.db.query('SELECT * FROM email_challenges');
  assert(rows.every(row => row.digest.length === 64 && !JSON.stringify(row).includes('@qq.com')));
});

test('registration: retry after allocation loss, concurrent replay, encrypted SK and account isolation', async t => {
  const f = await fixture(t), email = '200001@qq.com';
  await f.auth.code(email, 'ip-a');
  f.failAllocation();
  await assert.rejects(f.auth.register(f.body(email), 'ip-a'), /response lost/);
  assert.equal(f.allocations.size, 1);
  assert.equal((await f.db.query('SELECT * FROM email_accounts')).rows.length, 0);
  assert.equal((await f.db.query('SELECT hits FROM email_auth_limits WHERE bucket=$1',
    [f.auth.key('limit', 'register-ip', 'ip-a')])).rows[0].hits, 1, 'Allocation failures still consume admission budget');
  const results = await Promise.all(Array.from({ length: 4 }, () => f.auth.register(f.body(email), 'ip-a')));
  assert(results.every(value => value.issued_sk === results[0].issued_sk));
  assert.equal(f.allocations.size, 1);
  const login = await f.auth.login({ email: ' 200001@QQ.COM ', password: f.body(email).password }, 'ip-b');
  assert.deepEqual(login, results[0]);
  await f.auth.code('200002@qq.com', 'ip-b');
  const other = await f.auth.register(f.body('200002@qq.com'), 'ip-b');
  assert.notEqual(other.issued_sk, login.issued_sk); assert.notEqual(other.account_id, login.account_id);
  const { rows } = await f.db.query('SELECT * FROM email_accounts');
  assert.equal(rows.length, 2);
  assert(rows.every(row => row.password_hash.startsWith('scrypt1$') && !JSON.stringify(row).includes('secret-fixture-Password') && !JSON.stringify(row).includes('sk-')));
  await assert.rejects(f.auth.register(f.body(email, { password: 'attacker-password' }), 'ip-c'), { code: 'invalid_code' });
  assert.equal(f.allocations.size, 2);
  const restarted = new EmailAuth(f.db, f.credential, f.config);
  for (let i = 0; i < 4; i++) await assert.rejects(restarted.login({ email, password: 'wrong-password' }, 'ip-c'), { code: 'invalid_credentials' });
  await assert.rejects(restarted.login({ email, password: f.body(email).password }, 'ip-d'), { code: 'auth_rate_limited' });
});

test('editing a login email preserves the original credential and separates later registrations at the released address', async t => {
  const f = await fixture(t), oldEmail = '230001@qq.com', newEmail = 'updated@example.test';
  await f.auth.code(oldEmail, 'client');
  const first = await f.auth.register(f.body(oldEmail), 'client');
  const original = (await f.db.query('SELECT * FROM email_accounts WHERE account_id=$1', [first.account_id])).rows[0];
  const currentRevision = async () => (await f.db.query('SELECT revision FROM accounts WHERE id=$1', [first.account_id])).rows[0].revision;
  const write = (body, tenant='fixture') => f.db.transaction(c => betaAccountsWrite(c, {
    actor:{id:'operator'}, parts:['accounts',first.account_id], method:'PATCH', tenant, body
  }));
  const revision = await currentRevision(), change = {revision,email:newEmail.toUpperCase(),phone:'+8613800000000'};
  await assert.rejects(write(change,'other'), {code:'not_found'});
  await assert.rejects(write({...change,revision:revision+1}), {code:'revision_conflict'});
  await write(change);
  const saved = (await f.db.query('SELECT * FROM email_accounts WHERE account_id=$1', [first.account_id])).rows[0];
  assert.deepEqual(saved, {...original,email:newEmail});
  assert.deepEqual((await f.db.query("SELECT subject FROM auth_identities WHERE provider='email' AND account_id=$1", [first.account_id])).rows,[{subject:newEmail}]);
  const password = f.body(oldEmail).password;
  assert.deepEqual(await f.auth.login({email:newEmail,password}, 'client'), first);
  await assert.rejects(f.auth.login({email:oldEmail,password}, 'client'), {code:'invalid_credentials'});
  f.advance(61000);
  await f.auth.code(oldEmail, 'client');
  const registration = f.body(oldEmail,{invitation:'',xiaohongshu_id:'new_2300'});
  f.failAllocation(true);
  await assert.rejects(f.auth.register(registration,'client'), /response lost/);
  const second = await f.auth.register(registration,'client');
  assert.notEqual(second.account_id,first.account_id);
  assert.notEqual(second.issued_sk,first.issued_sk);
  assert.equal(f.allocations.size,2);
  await assert.rejects(write({revision:await currentRevision(),email:oldEmail,phone:null}), {code:'email_registered'});
  assert.equal((await f.db.query('SELECT phone FROM account_contact_phones WHERE account_id=$1',[first.account_id])).rows[0].phone,'+8613800000000');
});

test('a grouped code can be redeemed by just one concurrent registrant; historical codes remain usable', async t => {
  const f = await fixture(t);
  const emails = ['311001@qq.com','311002@qq.com'];
  for (const email of emails) await f.auth.code(email, 'setup');
  const invitation = f.invites[0].code;
  const compact = invitation.replaceAll('-', '');
  assert.equal(compact.length, 20);
  const attempts = await Promise.allSettled(emails.map((email, i) =>
    f.auth.register(f.body(email, { invitation:i === 0 ? invitation : compact }), 'fixture')));
  assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1);
  assert.deepEqual(attempts.filter(r => r.status === 'rejected').map(r => r.reason.code), ['invalid_invitation']);
  assert.equal(f.allocations.size, 1);
  const stored = (await f.db.query('SELECT used_by FROM registration_invites WHERE id=$1', [f.invites[0].id])).rows[0];
  const winner = attempts.findIndex(r => r.status === 'fulfilled');
  assert.equal(stored.used_by, attempts[winner].value.account_id);
  const replay = await f.auth.register(f.body(emails[winner], { invitation:winner === 0 ? compact : invitation }), 'fixture');
  assert.equal(replay.account_id, stored.used_by);
  assert.equal(f.allocations.size, 1);

  await f.db.query("UPDATE product_invite_policies SET enabled=false WHERE tenant_id='fixture'");
  const pausedEmail = '311004@qq.com';
  await f.auth.code(pausedEmail, 'setup');
  await assert.rejects(f.auth.register(f.body(pausedEmail, { invitation:f.invites[1].code }), 'fixture'), { code:'invalid_invitation' });
  assert.equal(f.allocations.size, 1);
  const legacy = 'AABBCCDDEEFF11223344';
  await f.db.query('INSERT INTO registration_invites(code,app_id,created_by) VALUES ($1,$2,$3)', [legacy, f.config.appId, 'fixture-admin']);
  const email = '311003@qq.com';
  await f.auth.code(email, 'setup');
  const registered = await f.auth.register(f.body(email, { invitation: legacy.toLowerCase() }), 'fixture');
  assert.equal((await f.db.query('SELECT used_by FROM registration_invites WHERE code=$1', [legacy])).rows[0].used_by, registered.account_id);
});

test('registration rejects missing consent, stale consent and caller-selected APP/identity', async t => {
  const f = await fixture(t), email = '300001@qq.com'; await f.auth.code(email, 'ip-a');
  for (const patch of [{ consent: {} }, { consent: { ...f.body(email).consent, version: 'old' } }])
    await assert.rejects(f.auth.register(f.body(email, patch), 'ip-a'), { code: 'consent_required' });
  for (const patch of [{ app_id: 'other' }, { issued_sk: 'shared' }, { account_id: 'victim' }])
    await assert.rejects(f.auth.register(f.body(email, patch), 'ip-a'), { code: 'unknown_field' });
  assert.equal(f.allocations.size, 0);
  await f.auth.register(f.body(email), 'ip-a');
});

test('blocked source cannot drain global quota or mint unlimited per-email counters', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 20; i++) await f.auth.code(`6000${i}@qq.com`, 'spam-ip');
  for (let i = 20; i < 24; i++) await assert.rejects(f.auth.code(`6000${i}@qq.com`, 'spam-ip'), { code: 'auth_rate_limited' });
  const counter = await f.db.query('SELECT hits FROM email_auth_limits WHERE bucket=$1', [f.auth.key('limit', 'send-global', '')]);
  assert.equal(counter.rows[0].hits, 20);
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM email_challenges')).rows[0].n, 20);
  await f.auth.code('600100@qq.com', 'legitimate-ip');
  assert.equal(f.deliveries.length, 21);
});

test('shared IP: valid logins refund only their own failure slot; brute force and request budgets remain durable', async t => {
  const f = await fixture(t), email = '510001@qq.com', other = '510002@qq.com';
  for (const address of [email,other]) { await f.auth.code(address,'setup'); await f.auth.register(f.body(address),'setup'); }
  const login = address => f.auth.login({email:address,password:f.body(address).password},'office');
  const hits = async name => (await f.db.query('SELECT hits FROM email_auth_limits WHERE bucket=$1',[f.auth.key('limit',name,'office')])).rows[0]?.hits;
  for(let i=0;i<3;i++) await assert.rejects(f.auth.login({email:other,password:'wrong-password'},'office'),{code:'invalid_credentials'});
  for(let i=0;i<50;i++) await login(email);
  assert.equal(await hits('login-ip'),3,'Valid logins must not reset other accounts\' failures');
  await Promise.all(Array.from({length:8},()=>login(email)));
  assert.equal(await hits('login-ip'),3,'Concurrent refunds must not go negative or lose failures');
  const restarted = new EmailAuth(f.db,f.credential,f.config);
  for(let i=0;i<2;i++) await assert.rejects(restarted.login({email:other,password:'wrong-password'},'other-ip'),{code:'invalid_credentials'});
  await assert.rejects(login(other),{code:'auth_rate_limited'},'Account failures follow the email across IPs and restart');
  await f.db.query('UPDATE email_auth_limits SET hits=600 WHERE bucket=$1',[f.auth.key('limit','login-requests-ip','office')]);
  await assert.rejects(login(email),{code:'auth_rate_limited'},'Even valid credentials retain a broad hashing budget');
  f.advance(900001);
  await login(email); await login(other);
  assert.equal(await hits('login-ip'),0);
});


test('operator creates a local customer without registration or resource allocation', async t => {
  const f = await fixture(t);
  const actor = { id: 'operator', role: 'dealer', tenant_id: 'fixture' };
  const body = { name: '运营创建', email: 'customer@example.test', password: 'test-password-123', is_beta: false,
    phone: '+8613800000000', display_bio: '用户简介', display_avatar: 'data:image/webp;base64,AAAA', xiaohongshu_id: 'Reader_01' };
  const input = { actor, method: 'POST', path: '/admin/v1/product/accounts/create', body, requestId: 'admin-create-customer-01' };
  const create = (overrides = {}) => f.auth.createCustomer({ ...input, ...overrides });
  await assert.rejects(create({ actor: { ...actor, role: 'customer' } }), { code: 'permission_denied' });
  await assert.rejects(create({ actor: { id: 'operator', role: 'dealer' } }), { code: 'permission_denied' });
  await assert.rejects(create({ body: { ...body, tenant_id: 'other' } }), { code: 'unknown_field' });
  await assert.rejects(create({ body: { ...body, role: 'superadmin' } }), { code: 'unknown_field' });

  await assert.rejects(create({ body: { ...body, phone: '12' } }), { code: 'invalid_phone' });
  await assert.rejects(create({ body: { ...body, xiaohongshu_id: 'xy' } }), { code: 'invalid_xiaohongshu' });
  const [a, b] = await Promise.all([create(), create()]);
  assert.deepEqual(a, b);
  assert.deepEqual(Object.keys(a), ['id']);
  assert.equal(f.allocations.size, 0);
  const owner = (await f.db.query('SELECT tenant_id,upstream_user_id,display,xiaohongshu_id,phone FROM accounts LEFT JOIN account_contact_phones ON account_id=id WHERE id=$1', [a.id])).rows[0];
  assert.deepEqual(owner, { tenant_id: 'fixture', upstream_user_id: null, display: { name: body.name, bio: body.display_bio, avatar: body.display_avatar },
    xiaohongshu_id: 'reader_01', phone: body.phone });
  const session = await f.auth.login({ email: body.email, password: body.password }, 'fixture-ip');
  assert.equal(session.account_id, a.id);
  assert.equal(session.issued_sk, null);
  assert.deepEqual((await f.db.query('SELECT created_by_admin,is_beta FROM account_management WHERE account_id=$1', [a.id])).rows[0], { created_by_admin: true, is_beta: false });
  const audit = (await f.db.query('SELECT * FROM product_operations WHERE resource_id=$1', [a.id])).rows;
  assert.equal(audit.length, 1);
  assert.equal(JSON.stringify(audit).includes(body.password), false);
  await assert.rejects(create({ body: { ...body, password: 'different-secret' } }), { code: 'idempotency_conflict' });
  await assert.rejects(create({ body: { ...body, display_bio: '另一份资料' } }), { code: 'idempotency_conflict' });
  await assert.rejects(create({ requestId: 'other-customer-account', body: { ...body, email: 'other@example.test' } }), { code: 'xiaohongshu_registered' });
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM email_accounts')).rows[0].n, 1);
  await assert.rejects(create({ requestId: 'another-create-customer' }), { code: 'email_registered' });
});

test('creation through admin HTTP → local password login → account session → logout with registration offline', async t => {
  const f = await fixture(t);
  const management = http.createServer((req, res) => {
    if (req.url === '/api/bootstrap' && req.headers.authorization === 'Bearer fixture-admin') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ principal: { id: 'operator', role: 'dealer' } }));
    } else { res.writeHead(403); res.end(); }
  });
  const managementOrigin = await listen(management);
  const browserSession = { publicOrigin: 'https://client.example.test' };
  const server = createXinyuzhouServer({ config: { postgres: f.postgres, upstream: 'http://127.0.0.1:1',
    management: managementOrigin, credentialFile: join(f.dir, 'service.token'), legacyMode: 'none', browserSession },
    schema: f.schema, assetStorage: null });
  f.cleanup.push(async () => { await close(server); await close(management); });
  const origin = await listen(server);
  const call = async (path, body, headers = {}) => {
    const res = await fetch(origin + path, { method: body ? 'POST' : 'GET', headers: { Origin: browserSession.publicOrigin, 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  const credentials = { email: 'local@example.test', password: 'local-fixture-password' };
  const create = await call('/admin/v1/product/accounts/create', { ...credentials, name: '本地账号', is_beta: true }, { Authorization: 'Bearer fixture-admin', 'Idempotency-Key': 'local-admin-create' });
  assert.equal(create.status, 200, JSON.stringify(create.body));
  const auth = '/api/v1/auth/';
  assert.equal((await call(auth + 'capabilities')).body.registration, false);
  assert.equal((await call(auth + 'login', { ...credentials, password: 'incorrect-password' })).status, 401);
  const login = await call(auth + 'login', credentials);
  assert.equal(login.status, 200, JSON.stringify(login.body));
  assert.equal(login.body.account_id, create.body.id);
  assert.ok(login.cookie);
  assert.equal('issued_sk' in login.body, false);
  const headers = { Cookie: login.cookie, 'X-CSRF-Token': login.body.csrf_token };
  assert.deepEqual((await call(auth + 'session', null, headers)).body, login.body);
  // The web client completes this sequence before displaying the signed-in home.
  const read = (path) => call('/api/v1/' + path, null, headers);
  const capability = await read('platform/capabilities');
  assert.equal(capability.status, 200);
  assert.deepEqual(capability.body.models, []);
  assert.equal((await read('platform/configurations')).body.data.length, 0);
  const consent = (await read('platform/webapp/consent')).body;
  assert.equal(consent.accepted, false);
  assert.equal((await call('/api/v1/platform/webapp/consent', { version: 'old', accepted: true }, headers)).status, 400);
  assert.equal((await call('/api/v1/platform/webapp/consent', { version: consent.version, accepted: true }, headers)).status, 200);
  assert.equal((await read('platform/webapp/consent')).body.accepted, true);
  const workspace = await call('/api/v1/migration/workspace', {}, { ...headers, 'Idempotency-Key': 'local-home-initialize' });
  assert.equal(workspace.body.status, 'not_applicable', JSON.stringify(workspace.body));
  for (const path of ['works', 'personas', 'conversations', 'catalog/works?kind=character', 'catalog/tags?kind=character', 'library/collections', 'social/relations', 'social/inbox']) {
    const result = await read(path);
    assert.equal(result.status, 200, path + ' ' + JSON.stringify(result.body));
  }
  assert.equal((await read('me')).body.account_id, create.body.id);
  assert.equal((await read('models')).status, 403);
  assert.equal((await call('/v1/chat/completions', {}, headers)).status, 403);
  assert.equal((await call('/admin/v1/product/accounts', null, headers)).status, 401);
  assert.equal((await call(auth + 'logout', {}, headers)).status, 200);
  assert.equal((await call(auth + 'session', null, headers)).status, 401);
  await f.db.query("UPDATE accounts SET product_status='suspended' WHERE id=$1", [create.body.id]);
  assert.equal((await call(auth + 'login', credentials)).status, 403);
  const appeal = await call(auth + 'appeal', credentials);
  assert.equal(appeal.body.support_only, true);
  const support = { Cookie: appeal.cookie, 'X-CSRF-Token': appeal.body.csrf_token };
  assert.equal((await call('/api/v1/me', null, support)).status, 403);
  const ticket = await call('/api/v1/support/tickets', { subject: '请求复核', text: '请复核账号状态。' }, { ...support, 'Idempotency-Key': 'local-customer-appeal' });
  assert.equal(ticket.status, 200, JSON.stringify(ticket.body));
  assert.equal(ticket.body.account_id, create.body.id);
});
