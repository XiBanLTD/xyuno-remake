import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { createManagementServer } from '../src/runtime/server.js';
import { migrateAdminAuth } from '../src/data/admin-auth-migration.js';
test('shared admin sessions and account lifecycle over HTTP with isolated PostgreSQL', async (t) => {
  const cluster = temporaryPostgres(),
    pool = new pg.Pool(cluster.config);
  const root = 'test-root-token',
    dealer = 'mk-' + 'd'.repeat(40),
    device = 'sk-' + 's'.repeat(40);
  const options = {
    postgres: cluster.config,
    rootToken: root,
    secrets: [],
    bootstrap: {
      settings: {},
      voices: [],
      clientUrl: '',
      promptVariable: '',
      configuredSnCount: 0,
    },
  };
  const app = createManagementServer(options),
    other = createManagementServer(options),
    rotated = createManagementServer({
      ...options,
      rootToken: 'new-test-root',
    });
  t.after(async () => {
    await app.close();
    await other.close();
    await rotated.close();
    await pool.end();
    cluster.close();
  });
  await pool.query(`CREATE SCHEMA platform;
 CREATE TABLE platform.accounts(id text PRIMARY KEY,name text,role text,parent_id text,disabled integer DEFAULT 0);
 CREATE TABLE platform.dealer_plans(dealer_id text PRIMARY KEY,expires_at bigint,max_devices int,concurrency int);
 CREATE TABLE platform.access_keys(id text PRIMARY KEY,account_id text,digest text,revoked integer DEFAULT 0,expires_at bigint);
 CREATE TABLE platform.access_audit(actor_id text,action text,target text);
 CREATE TABLE platform.app_owners(sn text,config text,creator_id text);
 INSERT INTO platform.accounts(id,name,role) VALUES('root','Root','superadmin'),('dealer','D','dealer'),('device','S','device');`);
  for (const [id, token] of [
    ['dealer', dealer],
    ['device', device],
  ])
    await pool.query(
      'INSERT INTO platform.access_keys(id,account_id,digest,expires_at) VALUES($1,$1,$2,4102444800)',
      [id, createHash('sha256').update(token!).digest('hex')],
    );
  await migrateAdminAuth(pool);
  await migrateAdminAuth(pool);
  for (const server of [app, other, rotated])
    await new Promise<void>((resolve) =>
      server.server.listen(0, '127.0.0.1', resolve),
    );
  const call = async (
    path: string,
    method = 'GET',
    bearer = '',
    body?: unknown,
    server = app,
  ) => {
    const addr = server.server.address();
    assert(addr && typeof addr === 'object');
    const res = await fetch('http://127.0.0.1:' + addr.port + '/api/' + path, {
      method,
      headers: {
        authorization: 'Bearer ' + bearer,
        'content-type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, data: (await res.json()) as any };
  };
  const exchange = (token: string) =>
    call('admin-auth/login/token', 'POST', '', { token });
  const login = (username: string, password: string) =>
    call('admin-auth/login/password', 'POST', '', { username, password });
  assert.equal((await exchange(device)).status, 401);
  const admin = (await exchange(root)).data.session_token,
    agent = (await exchange(dealer)).data.session_token;
  assert.match(admin, /^ams-/);
  assert.equal(
    (await call('admin-auth/me', 'GET', admin, undefined, rotated)).status,
    401,
  );
  assert.equal(
    (await call('admin-auth/me', 'GET', agent, undefined, rotated)).status,
    200,
  );
  assert.equal((await exchange(agent)).status, 401);
  assert.equal(
    (await call('bootstrap', 'GET', agent, undefined, other)).data.principal.id,
    'dealer',
  );
  assert.equal((await call('admin-users/root', 'GET', agent)).status, 403);
  assert.equal((await call('admin-users?limit=1', 'GET', agent)).data.total, 1);
  assert.equal((await call('admin-users?limit=1&cursor=zzzz', 'GET', agent)).data.total, 1);
  const facets = 'admin-users?statuses=enabled,disabled&roles=dealer,superadmin&methods=token,password&limit=1';
  const scopedAdmins = await call(facets, 'GET',admin);
  assert.equal(scopedAdmins.data.total, 2);
  const next = '&cursor=' + encodeURIComponent(scopedAdmins.data.next_cursor);
  assert.notEqual((await call(facets+next,'GET',admin)).data.items[0].id, scopedAdmins.data.items[0].id);
  assert.equal((await call(facets.replace('dealer,superadmin','dealer')+next,'GET',admin)).status,400);
  assert.equal((await call(facets,'GET',agent)).data.total,1);
  assert.equal((await call('admin-users?methods=none,sms','GET',admin)).data.total,0);
  const numbered = 'admin-users?roles=superadmin,dealer&sort=name:desc&limit=1&page=2';
  const secondAdmin = await call(numbered,'GET',admin);
  assert.equal(secondAdmin.data.total,2);
  assert.equal(secondAdmin.data.items[0].id,'dealer');
  assert.deepEqual((await call(numbered,'GET',agent)).data.items,[]);
  assert.equal((await call(numbered+'&cursor=x','GET',admin)).status,400);
  assert.equal((await call('admin-users?page=1.5','GET',admin)).status,400);
  const ordered = await call('admin-users?sort=name:desc&limit=1','GET',admin);
  assert.equal(ordered.data.items[0].id,'root');
  assert.equal(ordered.data.items[0].sort_value,undefined);
  const continuation = ordered.data.next_cursor;
  assert.equal((await call('admin-users?sort=name:desc&limit=1&cursor='+continuation,'GET',admin)).data.items[0].id,'dealer');
  assert.equal((await call('admin-users?sort=name:asc&cursor='+continuation,'GET',admin)).status,400);
  assert.deepEqual(
    (await call('admin-users', 'GET', agent)).data.items.map((v: any) => v.id),
    ['dealer'],
  );
  assert.equal(
    (
      await call('admin-users/root', 'PATCH', admin, {
        username: 'admin',
        revision: 0,
      })
    ).status,
    403,
  );
  const createAdmin = {
    name: '业务管理员', username: 'staff.login', password: 'local-password-test', request_id: randomUUID(),
  };
  assert.equal((await call('admin-users', 'POST', device, createAdmin)).status, 401);
  assert.equal((await call('admin-users', 'POST', agent, createAdmin)).status, 403);
  assert.equal((await call('admin-users', 'POST', admin, { ...createAdmin, role: 'superadmin' })).status, 400);
  const created = await call('admin-users', 'POST', admin, createAdmin);
  assert.equal(created.status, 200);
  const newId = 'dealer_' + createAdmin.request_id.replaceAll('-', '');
  assert.equal(created.data.id, newId);
  assert.equal(created.data.role, 'dealer');
  assert.equal(created.data.password_enabled, true);
  assert.equal((await call('admin-users', 'POST', admin, createAdmin)).status, 409);
  assert.equal((await call('admin-users', 'POST', admin, { ...createAdmin, request_id: randomUUID() })).status, 409);
  const reviewerSearch = 'admin-users?status=enabled&reviewer_tenant=&q=DEALER&limit=1';
  const firstMatch = (await call(reviewerSearch, 'GET', admin)).data;
  assert.deepEqual(firstMatch.items.map((v: any) => v.id), ['dealer']);
  assert.equal(firstMatch.total, 2);
  assert.equal((await call(reviewerSearch + '&cursor=' + firstMatch.next_cursor, 'GET', admin)).data.items[0].id, newId);
  const scoped = 'admin-users?status=enabled&reviewer_tenant=' + newId;
  assert.equal((await call(scoped + '&q=dealer_', 'GET', admin)).data.items[0].id, newId);
  assert.equal((await call(scoped + '&q=staff.', 'GET', admin)).data.items[0].id, newId);
  assert.equal((await call(scoped + '&q=管理', 'GET', admin)).data.items[0].id, newId);
  assert.equal((await call(scoped + '&q=ealer', 'GET', admin)).data.total, 0);
  assert.equal((await call(scoped + '&q=dealer', 'GET', agent)).data.total, 0);
  const createdSession = (await login(createAdmin.username, createAdmin.password)).data.session_token;
  assert.equal((await call('admin-auth/me', 'GET', createdSession)).data.principal.tenant_id, newId);
  assert.equal((await call('admin-users', 'GET', createdSession)).data.can_create, false);
  assert.equal((await call('admin-users/' + newId, 'GET', agent)).status, 403);
  assert.equal((await call('admin-users/' + newId, 'GET', admin)).data.username, createAdmin.username);
  assert.equal((await pool.query('SELECT * FROM platform.dealer_plans')).rowCount, 1);
  assert.equal((await pool.query("SELECT * FROM platform.access_audit WHERE action='admin_create_password_account'")).rowCount, 1);
  const profilePath = 'admin-auth/profile';
  const initialProfile = (await call(profilePath, 'GET', createdSession)).data;
  assert(Number.isFinite(Date.parse(initialProfile.last_login_at)));
  assert.deepEqual(initialProfile, { role: 'dealer', password_enabled: true, last_login_at: initialProfile.last_login_at, id: newId, name: createAdmin.name, username: createAdmin.username,
    email: null, phone: null, avatar: null, phone_masked: null, phone_verified: false, revision: created.data.revision });
  const revision = initialProfile.revision;
  const save = (body: object) => call(profilePath, 'POST', createdSession, { revision, ...body });
  assert.equal((await call(profilePath, 'GET', root)).status, 401);
  assert.equal((await call(profilePath, 'POST', admin, { revision: 0, username: 'root.login' })).status, 403);
  for (const payload of [{ id: 'root' }, { role: 'superadmin' }, { password_enabled: true }, { last_login_at: null }, { name: '   ' }, { name: '名'.repeat(81) }, { phone: '123' }, { contact_phone: '123' }, { phone: 8613800000000 }, { email: 'invalid' }, { avatar: 'https://example.test/a.svg' }])
    assert.equal((await save(payload)).status, 400);
  const avatar = 'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA';
  const changes = { name: '  个人显示名  ', email: 'user@example.test', phone: '  13800000000 ', avatar, username: 'Staff.New' };
  const raceProfile = await Promise.all([save(changes), save(changes)]);
  assert.deepEqual(raceProfile.map(r => r.status).sort(), [200, 409]);
  const updated = { ...initialProfile, ...changes, name: '个人显示名', phone: '+8613800000000', phone_masked: '+86 138****0000', username: 'staff.new', revision: revision + 1 };
  assert.deepEqual((await call(profilePath, 'GET', createdSession, undefined, other)).data, updated);
  assert.deepEqual((await call('admin-auth/me', 'GET', createdSession)).data.profile, updated);
  assert.equal((await call('admin-users/' + newId, 'GET', admin)).data.name, updated.name);
  assert.equal((await call('admin-auth/me', 'GET', createdSession)).data.principal.name, updated.name);
  assert.equal((await login('staff.new', createAdmin.password)).status, 200);
  assert.equal((await call(profilePath, 'GET', admin)).data.email, null);
  assert.equal('avatar' in (await call('admin-users/' + newId, 'GET', admin)).data, false);
  await pool.query("UPDATE platform.admin_sessions SET verified_at=now()-interval '6 minutes' WHERE account_id=$1", [newId]);
  assert.equal((await save({ revision: updated.revision, username: 'staff.again' })).status, 403);
  const cleared = await save({ revision: updated.revision, email: '', avatar: '' });
  assert.deepEqual(cleared.data, { ...updated, last_login_at: cleared.data.last_login_at, revision: updated.revision + 1, email: null, avatar: null });
  const loginPhone = (phone: string) => call('admin-auth/login/password', 'POST', '', {phone, password: createAdmin.password});
  const oldPhoneSession = (await loginPhone('13800000000')).data.session_token;
  assert.equal((await call('admin-auth/me', 'GET', oldPhoneSession)).data.principal.id, newId);
  assert.equal((await login('13800000000', createAdmin.password)).data.principal.id, newId);
  // A historical numeric username still wins for an unqualified login identifier.
  await pool.query("INSERT INTO platform.accounts(id,name,role) VALUES('numeric','Numeric','dealer')");
  await pool.query(`INSERT INTO platform.admin_login_profiles(account_id,username,password_hash)
    SELECT 'numeric','13800000000',password_hash FROM platform.admin_login_profiles WHERE account_id=$1`, [newId]);
  assert.equal((await login('13800000000', createAdmin.password)).data.principal.id, 'numeric');
  assert.equal((await loginPhone('+8613800000000')).data.principal.id, newId);
  assert.equal((await call(profilePath, 'POST', agent, { revision: 0, phone: updated.phone })).status, 409);
  assert.equal((await save({ revision: cleared.data.revision, phone: '' })).status, 403);
  assert.equal((await call('admin-auth/reauth', 'POST', createdSession, { password: createAdmin.password })).status, 200);
  const changedPhone = await save({ revision: cleared.data.revision, phone: '+8613900000000' });
  assert.equal(changedPhone.status, 200);
  assert.equal((await call('admin-auth/me', 'GET', oldPhoneSession)).status, 401);
  assert.equal((await loginPhone('13800000000')).status, 401);
  assert.equal((await loginPhone('13900000000')).data.principal.id, newId);
  const removedPhone = await save({ revision: changedPhone.data.revision, phone: '' });
  assert.deepEqual(removedPhone.data, { ...changedPhone.data, last_login_at: removedPhone.data.last_login_at, phone: null, phone_masked: null, revision: changedPhone.data.revision + 1 });
  assert.equal((await loginPhone('13900000000')).status, 401);
  assert.deepEqual((await call(profilePath, 'GET', createdSession)).data, removedPhone.data);
  await pool.query("DELETE FROM platform.admin_auth_limits WHERE bucket LIKE 'login-ip:%'");
  const tmp = mkdtempSync(join(tmpdir(), 'admin-auth-config-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const filename = join(tmp, 'service.json');
  writeFileSync(filename, JSON.stringify(options), { mode: 0o600 });
  execFileSync(
    process.execPath,
    ['run', 'src/runtime/admin-auth-main.ts', 'init-root', 'root.admin'],
    { env: { ...process.env, SERVICE_ADMIN_CONFIG: filename } },
  );
  const rootRequest = randomUUID();
  const rootSetup = await call(
    'admin-users/root/password-setup',
    'POST',
    admin,
    { revision: 1, request_id: rootRequest },
  );
  assert.equal(rootSetup.status, 200);
  const race = await Promise.all(
    ['one', 'two'].map((username) =>
      call('admin-users/dealer', 'PATCH', admin, { username, revision: 0 }),
    ),
  );
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  const patch = await call('admin-users/dealer', 'PATCH', admin, {
    username: ' Dealer.Test ',
    revision: 1,
  });
  assert.equal(patch.data.username, 'dealer.test');
  assert.equal(
    (
      await call('admin-users/dealer', 'PATCH', admin, {
        username: 'stale',
        revision: 0,
      })
    ).status,
    409,
  );
  const request_id = randomUUID(),
    setupPath = 'admin-users/dealer/password-setup',
    setup = await call(setupPath, 'POST', admin, { revision: 2, request_id });
  assert.match(setup.data.setup_token, /^aps-/);
  assert.equal(
    (await call(setupPath, 'POST', admin, { revision: 2, request_id })).status,
    409,
  );
  assert.equal(
    (await call(setupPath + '/' + request_id, 'GET', admin)).data.consumed,
    false,
  );
  const password = '  password with spaces  ';
  const redeem = () =>
    call('admin-auth/password/setup', 'POST', '', {
      password,
      setup_token: setup.data.setup_token,
    });
  assert.deepEqual(
    (await Promise.all([redeem(), redeem()])).map((r) => r.status).sort(),
    [200, 401],
  );
  assert.equal((await call('admin-auth/me', 'GET', agent)).status, 401);
  assert.equal(
    (await call(setupPath + '/' + request_id, 'GET', admin)).data.consumed,
    true,
  );
  assert.deepEqual(
    (await login('dealer.test', 'wrong')).data,
    (await login('nobody', 'wrong')).data,
  );
  const pw = (await login('Dealer.Test', password)).data.session_token;
  assert.match(pw, /^ams-/);
  const source = (await exchange(dealer)).data.session_token;
  await pool.query(
    "UPDATE platform.access_keys SET revoked=1 WHERE id='dealer'",
  );
  assert.equal((await call('admin-auth/me', 'GET', source)).status, 401);
  assert.equal((await call('admin-auth/me', 'GET', pw)).status, 200);
  await pool.query(
    "UPDATE platform.admin_sessions SET verified_at=now()-interval '1 hour' WHERE account_id='dealer'",
  );
  assert.equal(
    (await call('admin-users/dealer/sessions/revoke-all', 'POST', pw, {}))
      .status,
    403,
  );
  assert.equal(
    (await call('admin-auth/reauth', 'POST', pw, { password })).status,
    200,
  );
  assert.equal(
    (await call('admin-users/dealer/sessions/revoke-all', 'POST', pw, {}))
      .status,
    200,
  );
  const active = (await login('dealer.test', password)).data.session_token;
  await pool.query("UPDATE platform.accounts SET disabled=1 WHERE id='dealer'");
  await pool.query("UPDATE platform.accounts SET disabled=0 WHERE id='dealer'");
  assert.equal((await call('admin-auth/me', 'GET', active)).status, 401);
  assert.equal(
    (await call('admin-auth/sms/challenges', 'POST', '', {})).status,
    503,
  );
  // PG14：会话列表只返回最近 100 个，恰好 100 个时没有更多，多 1 个时 has_more 为 true。
  const sessionRows = async () =>
    Number((await pool.query("SELECT count(*) FROM platform.admin_sessions WHERE account_id='dealer'")).rows[0].count);
  const addSessions = (count: number) =>
    pool.query(
      "INSERT INTO platform.admin_sessions(id,digest,account_id,login_method,root_source,expires_at) SELECT gen_random_uuid(),'bulk-'||gen_random_uuid(),'dealer','password',false,now()+interval '1 hour' FROM generate_series(1,$1)",
      [count],
    );
  await addSessions(100 - (await sessionRows()));
  const hundred = await call('admin-users/dealer/sessions', 'GET', admin);
  assert.equal(hundred.status, 200);
  assert.equal(hundred.data.items.length, 100);
  assert.equal(hundred.data.has_more, false);
  await addSessions(1);
  const truncated = await call('admin-users/dealer/sessions', 'GET', admin);
  assert.equal(truncated.data.items.length, 100);
  assert.equal(truncated.data.has_more, true);
  assert.equal((await call('admin-auth/sessions', 'GET', admin)).data.has_more, false);
  const expiring = (await exchange(root)).data.session_token;
  await pool.query(
    'UPDATE platform.admin_sessions SET expires_at=now() WHERE digest=$1',
    [createHash('sha256').update(expiring).digest('hex')],
  );
  assert.equal((await call('admin-auth/me', 'GET', expiring)).status, 401);
  assert.equal(
    (await call('admin-auth/logout', 'POST', admin, {})).status,
    200,
  );
  assert.equal(
    (await call('admin-auth/logout', 'POST', admin, {})).status,
    200,
  );
  assert.equal(
    (await call('admin-auth/me', 'GET', admin, undefined, other)).status,
    401,
  );
  const initial = 'root initial password';
  assert.equal(
    (
      await call('admin-auth/password/setup', 'POST', '', {
        setup_token: rootSetup.data.setup_token,
        password: initial,
      })
    ).status,
    200,
  );
  const rootPassword = (await login('root.admin', initial)).data.session_token;
  assert.equal(
    (await call('admin-auth/me', 'GET', rootPassword, undefined, rotated)).data
      .principal.id,
    'root',
  );
  // Exercise a local root account with no login profile, including first setup via its own management token.
  await pool.query("DELETE FROM platform.admin_login_profiles WHERE account_id='root'");
  await pool.query("DELETE FROM platform.admin_auth_limits WHERE bucket LIKE 'login-ip:%'");
  const bootstrapSession = (await exchange(root)).data.session_token;
  const choose = { revision: 0, username: 'root.web', new_password: 'first personal password' };
  const setOwn = (session: string, values: object) => call(profilePath, 'POST', session, values);
  assert.equal((await setOwn(bootstrapSession, choose)).status, 400);
  assert.equal((await setOwn(bootstrapSession, { ...choose, current_token: bootstrapSession })).status, 403);
  assert.equal((await setOwn(bootstrapSession, { ...choose, current_token: 'wrong-token' })).status, 403);
  assert.equal((await setOwn(bootstrapSession, { ...choose, current_token: root, new_password: 'short' })).status, 400);
  assert.equal((await setOwn(bootstrapSession, { ...choose, revision: 99, current_token: root })).status, 409);
  const newProfile = await setOwn(bootstrapSession, { ...choose, name: 'Profile Root', current_token: root });
  assert.equal(newProfile.status, 200);
  assert.equal(newProfile.data.name, 'Profile Root');
  assert.equal(newProfile.data.password_enabled, true);
  assert.equal(newProfile.data.requires_login, true);
  assert.equal((await call('admin-auth/me', 'GET', bootstrapSession)).status, 401);
  const newSession = (await login(choose.username, choose.new_password)).data.session_token;
  const rotate = { revision: newProfile.data.revision, new_password: 'changed personal password' };
  const issued = await call('admin-users/root/password-setup', 'POST', newSession, {
    revision: newProfile.data.revision, request_id: randomUUID(),
  });
  assert.equal(issued.status, 200);
  assert.equal((await setOwn(newSession, { ...rotate, email: 'wrong@example.test', current_password: 'bad' })).status, 403);
  assert.equal((await call(profilePath, 'GET', newSession)).data.email, null);
  const changed = await setOwn(newSession, { ...rotate, current_password: choose.new_password });
  assert.equal(changed.data.requires_login, true);
  assert.equal((await call('admin-auth/password/setup', 'POST', '', {
    setup_token: issued.data.setup_token, password: 'previously issued setup',
  })).status, 401);
  assert.equal((await call('admin-auth/me', 'GET', newSession)).status, 401);
  assert.equal((await login(choose.username, choose.new_password)).status, 401);
  assert.equal((await login(choose.username, rotate.new_password)).status, 200);
  for (let i = 0; i < 10; i++)
    assert.equal((await login('throttle-check', 'incorrect')).status, 401);
  assert.equal((await login('throttle-check', 'incorrect')).status, 429);
});
