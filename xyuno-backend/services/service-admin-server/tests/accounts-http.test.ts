import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createManagementServer } from '../src/runtime/server.js';
import { temporaryPostgres } from './helpers/postgres.js';

test('account HTTP writes persist, authenticate rotated keys, preserve parsing and rollback boundaries', async t => {
    const temp = temporaryPostgres(), pool = new pg.Pool(temp.config);
    const app = createManagementServer({ postgres: temp.config, rootToken: 'root-test-http', secrets: [], bootstrap: { settings: {}, voices: [], clientUrl: '', promptVariable: '', configuredSnCount: 0 } });
    t.after(async () => { await app.close(); await pool.end(); temp.close(); });
    await pool.query(`CREATE SCHEMA platform;
        CREATE TABLE platform.accounts(id text primary key,name text,role text,parent_id text,disabled bigint default 0);
        CREATE TABLE platform.dealer_plans(dealer_id text primary key,expires_at bigint,max_apps bigint default 10,max_devices bigint default 0,concurrency bigint default 10,request_quota bigint default 0,concurrency_max bigint default 10,concurrency_editable bigint default 0);
        CREATE TABLE platform.access_keys(id text primary key,account_id text,digest text,expires_at bigint,revoked bigint default 0);
        CREATE TABLE platform.access_audit(actor_id text,action text,target text);`);
    await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const address = app.server.address(); assert(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;
    async function post(body: unknown, token = 'root-test-http', headers: Record<string, string> = {}, path = '/api/access') {
        const response = await fetch(base + path, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
        return { status: response.status, body: await response.json() as Record<string, any> };
    }
    const created = await post({ action: 'create_dealer', name: 'HTTP dealer' });
    assert.equal(created.status, 200); assert.match(created.body.issued_login, /^mk-/);
    const id = created.body.dealer_id, login = created.body.issued_login;
    assert.equal((await post({ action: 'set_plan', dealer_id: id, concurrency: 3 }, login)).status, 403);
    assert.equal((await post({ action: 'set_plan', dealer_id: id, concurrency_max: 20, concurrency_editable: true })).status, 200);
    assert.equal((await post({ action: 'set_plan', dealer_id: id, concurrency: 12 }, login)).status, 200);
    assert.equal((await post(`{"action":"set_plan","dealer_id":"${id}","concurrency":12.0}`)).status, 400);
    assert.equal((await post({ action: 'set_plan', dealer_id: id, concurrency_max: 99, concurrency_editable: 'bad' })).status, 400);
    assert.equal((await pool.query('SELECT concurrency_max FROM platform.dealer_plans WHERE dealer_id=$1', [id])).rows[0].concurrency_max, '20');
    const rotated = await post({ action: 'rotate_login', dealer_id: id });
    assert.equal(rotated.status, 200);
    assert.equal((await post({ action: 'set_plan', dealer_id: id, concurrency: 9 }, login)).status, 401);
    assert.equal((await post({ action: 'set_plan', dealer_id: id, concurrency: 9 }, rotated.body.issued_login)).status, 200);
    assert.equal((await post({ action: 'disable_dealer', dealer_id: id, disabled: true })).status, 200);
    assert.equal((await post({ action: 'set_plan', dealer_id: id, concurrency: 8 }, rotated.body.issued_login)).status, 401);
    assert.equal((await post('{}', 'bad', { 'content-type': 'text/plain' })).status, 401);
    assert.equal((await post('{}', 'root-test-http', { origin: 'https://foreign.example' })).status, 403);
    assert.equal((await post('{}', 'root-test-http', { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await post('{broken')).status, 400);
    assert.equal((await post('')).status, 413);
    assert.equal((await post('{}', 'root-test-http', { 'content-type': 'text/plain' }, '/api/unknown')).status, 404);
    assert.equal((await post('"' + 'x'.repeat(65536) + '"')).status, 413);
});
