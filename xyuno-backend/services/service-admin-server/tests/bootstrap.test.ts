import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { createManagementServer } from '../src/runtime/server.js';
import { temporaryPostgres } from './helpers/postgres.js';
test('Bun HTTP bootstrap uses real Drizzle/PG and preserves legacy management admission and payload', async (t) => {
    const database = temporaryPostgres(), seed = new pg.Pool(database.config);
    const now = 1700000000;
    const root = 'root-test-only', dealer = 'mk-' + 'd'.repeat(40), admin = 'sk-' + 'a'.repeat(40), device = 'sk-' + 's'.repeat(40), expired = 'mk-' + 'e'.repeat(40), revoked = 'mk-' + 'r'.repeat(40), disabled = 'mk-' + 'x'.repeat(40);
    const app = createManagementServer({ postgres: database.config, rootToken: root, secrets: ['license-test-only', 'enterprise-test-only'], bootstrap: { settings: { app_id: 'app-1', app_key: 'must disappear', nested: { LICENSE_KEY: 'must disappear', description: 'prefix license-test-only suffix' } }, voices: ['voice-a'], clientUrl: 'https://client.invalid', promptVariable: 'test-var', configuredSnCount: 3, creditGrantOperatorIds: ['dealer'] }, nowSeconds: () => now });
    t.after(async () => { await app.close(); await seed.end(); database.close(); });
    await seed.query(`CREATE SCHEMA platform; CREATE TABLE platform.accounts(id text primary key,name text,role text,disabled bigint);
 CREATE TABLE platform.access_keys(id text primary key,account_id text,digest text,revoked bigint,expires_at bigint);
 CREATE TABLE platform.app_owners(sn text,code text,creator_id text,user_id text,config text);`);
    for (const [id, token, role, expires, revoke, disable] of [['dealer', dealer, 'dealer', now + 1, 0, 0], ['admin', admin, 'superadmin', now + 1, 0, 0], ['device', device, 'device', now + 1, 0, 0], ['expired', expired, 'dealer', now, 0, 0], ['revoked', revoked, 'dealer', now + 1, 1, 0], ['disabled', disabled, 'dealer', now + 1, 0, 1]] as const) {
        await seed.query('INSERT INTO platform.accounts VALUES($1,$2,$3,$4)', [id, '名称-' + id, role, disable]);
        await seed.query('INSERT INTO platform.access_keys VALUES($1,$2,$3,$4,$5)', ['key-' + id, id, createHash('sha256').update(token).digest('hex'), revoke, expires]);
    }
    await seed.query("INSERT INTO platform.app_owners VALUES('sn-a','app_u_1','dealer',NULL,'{}'),('sn-a','app_u_2','dealer',NULL,'{}'),('sn-b','app_u_3','dealer',NULL,'{}'),('sn-c','app_u_4','other',NULL,'{}')");
    await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const address = app.server.address();
    assert(address && typeof address === 'object');
    const base = 'http://127.0.0.1:' + address.port;
    const call = async (token: string, path = '/api/bootstrap', headers: Record<string, string> = {}) => { const response = await fetch(base + path, { headers: { Authorization: 'Bearer ' + token, ...headers } }); return { response, body: await response.json() as Record<string, any> }; };
    await t.test('root credential precedes normal token format and redacts secrets recursively', async () => { const { response, body } = await call(root); assert.equal(response.status, 200); assert.deepEqual(body, { settings: { app_id: 'app-1', nested: { description: 'prefix [已隐藏] suffix' } }, voices: ['voice-a'], client_url: 'https://client.invalid', prompt_variable: 'test-var', principal: { id: 'root', name: '超级管理员', role: 'superadmin' }, sn_count: 3, credential_source: '仅服务端读取 keys / keyready' }); for (const h of ['cache-control', 'x-content-type-options', 'referrer-policy', 'content-security-policy'])
        assert(response.headers.get(h)); assert.equal(response.headers.get('x-powered-by'), null); });
    await t.test('dealer sees only distinct owned SNs and no root settings; stored superadmin sees configured inventory', async () => { let result = await call(dealer); assert.equal(result.response.status, 200); assert.deepEqual(result.body.settings, {}); assert.equal(result.body.sn_count, 2); assert.equal(result.body.principal.id, 'dealer'); assert.deepEqual(result.body.principal.permissions, ['product.account.credit.grant']); result = await call(admin); assert.equal(result.response.status, 200); assert.equal(result.body.sn_count, 3); });
    await t.test('bad format, expired boundary, revoked, disabled and device credentials are rejected', async () => { for (const key of ['', 'bad', 'mk-short', device, expired, revoked, disabled]) {
        const r = await call(key);
        assert.equal(r.response.status, 401);
        assert.equal(typeof r.body.error.message, 'string');
    } });
    await t.test('authentication runs before Origin validation and existing Host-based origin guard remains', async () => { assert.equal((await call('invalid', '/api/bootstrap', { Origin: 'https://other.invalid' })).response.status, 401); assert.equal((await call(root, '/api/bootstrap', { Origin: 'https://other.invalid' })).response.status, 403); assert.equal((await call(root, '/api/bootstrap', { Origin: 'http://[invalid]' })).response.status, 400); assert.equal((await call(root, '/api/bootstrap', { Origin: base })).response.status, 200); assert.equal((await call(root, '/api/bootstrap', { 'Sec-Fetch-Site': 'cross-site' })).response.status, 403); });
    await t.test('token revocation is observed on the next request without process cache', async () => { await seed.query("UPDATE platform.access_keys SET revoked=1 WHERE account_id='dealer'"); assert.equal((await call(dealer)).response.status, 401); await seed.query("UPDATE platform.access_keys SET revoked=0 WHERE account_id='dealer'"); assert.equal((await call(dealer)).response.status, 200); });
    await t.test('parallel authenticated requests retain tenant scope', async () => { for (let wave = 0; wave < 4; wave++) {
        const results = await Promise.all(Array.from({ length: 12 }, (_, i) => call(i % 2 ? dealer : root)));
        for (let i = 0; i < results.length; i++) {
            assert.equal(results[i].response.status, 200);
            assert.equal(results[i].body.sn_count, i % 2 ? 2 : 3);
            assert.equal(results[i].body.principal.id, i % 2 ? 'dealer' : 'root');
        }
    } });
    await t.test('the read-only slice serves scoped application ownership independently of the full control plane', async () => {
        await seed.query("CREATE TABLE platform.managed_apps(id text primary key,dealer_id text,disabled bigint,deleted_at bigint); INSERT INTO platform.managed_apps VALUES ('owned','dealer',0,0),('foreign','other',0,0),('off','dealer',1,0),('gone','dealer',0,123)");
        const lookup = (id: string) => call(dealer, '/api/access?application_id=' + id);
        const owned = await lookup('owned');
        assert.equal(owned.response.status, 200);
        assert.deepEqual(owned.body, { applications: [{id:'owned',dealer_id:'dealer',disabled:false}] });
        for (const id of ['foreign', 'gone', 'missing']) assert.deepEqual((await lookup(id)).body, {applications:[]});
        assert.equal((await lookup('off')).body.applications[0].disabled, true);
        assert.equal((await call(device, '/api/access?application_id=owned')).response.status, 401);
    });
    await t.test('legacy malformed stored application config remains an error, and unported routes never masquerade as success', async () => { await seed.query("UPDATE platform.app_owners SET config='broken' WHERE code='app_u_1'"); assert.equal((await call(dealer)).response.status, 400); assert.equal((await call(root)).response.status, 200); assert.equal((await call(root, '/api/access')).response.status, 503); });
});
