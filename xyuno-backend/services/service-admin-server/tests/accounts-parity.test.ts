import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { AccountsService } from '../src/business/accounts.js';
import { PgAccountsRepository } from '../src/data/accounts-repository.js';
import { ManagementFailure } from '../src/business/errors.js';
import { parseRequestJson } from '../src/api/request-body.js';
import type { Principal } from '../src/ports/bootstrap.js';

const root: Principal = { id: 'root', name: '超级管理员', role: 'superadmin' };
const dealer: Principal = { id: 'dealer_' + '1'.padStart(24, '0'), name: '甲', role: 'dealer' };
const ddl = `CREATE SCHEMA platform;
CREATE TABLE platform.accounts(id text primary key,name text NOT NULL,role text NOT NULL,parent_id text,disabled bigint NOT NULL default 0);
CREATE TABLE platform.dealer_plans(dealer_id text primary key REFERENCES platform.accounts(id),expires_at bigint NOT NULL,max_apps bigint NOT NULL default 10,max_devices bigint NOT NULL default 0,concurrency bigint NOT NULL default 10,request_quota bigint NOT NULL default 0,concurrency_max bigint NOT NULL default 10,concurrency_editable bigint NOT NULL default 0);
CREATE TABLE platform.access_keys(id text primary key,account_id text NOT NULL REFERENCES platform.accounts(id),digest text UNIQUE NOT NULL,expires_at bigint NOT NULL,revoked bigint NOT NULL default 0);
CREATE TABLE platform.access_audit(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,actor_id text NOT NULL,action text NOT NULL,target text NOT NULL);
INSERT INTO platform.accounts(id,name,role) VALUES('root','超级管理员','superadmin');
INSERT INTO platform.dealer_plans(dealer_id,expires_at,concurrency,concurrency_max) VALUES('root',0,0,0);`;
const query = {
    accounts: 'SELECT id,name,role,parent_id,disabled FROM platform.accounts ORDER BY id',
    plans: 'SELECT dealer_id,expires_at,max_apps,max_devices,concurrency,request_quota,concurrency_max,concurrency_editable FROM platform.dealer_plans ORDER BY dealer_id',
    keys: 'SELECT id,account_id,digest,expires_at,revoked FROM platform.access_keys ORDER BY id',
    audit: 'SELECT actor_id,action,target FROM platform.access_audit ORDER BY id',
};
async function setup(t: { after: (callback: () => Promise<void>) => void }) {
    const temporary = temporaryPostgres(), pool = new pg.Pool(temporary.config);
    t.after(async () => { await pool.end(); temporary.close(); });
    await pool.query(ddl);
    let counter = 0;
    const service = new AccountsService(new PgAccountsRepository(pool), { hex: size => (++counter).toString(16).padStart(size * 2, '0'), now: () => 1800000000,
        digest: value => createHash('sha256').update(value).digest('hex') });
    return { pool, service };
}
test('accounts PG transitions match the original Python results and full persisted account state', { timeout: 30000 }, async t => {
    const { pool, service } = await setup(t);
    const cases: { actor: Principal; body: unknown }[] = [];
    const step = (body: unknown, actor = root) => cases.push({ actor, body });
    step({ action: 'create_dealer', name: '\u001c 甲\u0085' });
    step({ action: 'set_plan', dealer_id: dealer.id, concurrency: 3 }, dealer);
    step({ action: 'set_plan', dealer_id: dealer.id, concurrency: 30, concurrency_editable: true });
    step({ action: 'set_plan', dealer_id: dealer.id, concurrency: 7 }, dealer);
    step({ action: 'set_plan', dealer_id: dealer.id, concurrency: 31 }, dealer);
    step({ action: 'set_plan', dealer_id: 'root', concurrency: 1 }, dealer);
    step({ action: 'set_plan', dealer_id: dealer.id, concurrency: 4, expires_at: 10 }, dealer);
    step({ action: 'set_plan', dealer_id: dealer.id, concurrency_max: 6 });
    step({ action: 'set_plan', dealer_id: dealer.id, concurrency_max: 99, concurrency_editable: 'bad' });
    step({ action: 'set_plan', dealer_id: dealer.id, concurrency_max: 0 });
    step({ action: 'set_plan', dealer_id: dealer.id, concurrency: 1000000 }, dealer);
    step({ action: 'set_plan', dealer_id: dealer.id, concurrency: 0 }, dealer);
    step({ action: 'set_plan', dealer_id: dealer.id, concurrency: 5, concurrency_max: 10, max_apps: 0, expires_at: 4102444800, max_devices: 0, request_quota: 0 });
    for (const field of ['concurrency', 'max_apps', 'expires_at']) {
        for (const value of [-1, 4102444801, true, '1', null]) step({ action: 'set_plan', dealer_id: dealer.id, [field]: value });
    }
    for (const value of [true, [], {}, false]) step({ action: 'set_plan', dealer_id: 'root', concurrency_editable: value });
    step({ action: 'set_plan', dealer_id: 'root', concurrency: 1 });
    step({ action: 'set_plan', dealer_id: 'root', concurrency_max: 1 });
    step({ action: 'rotate_login', dealer_id: dealer.id });
    step({ action: 'disable_dealer', dealer_id: dealer.id, disabled: true });
    step({ action: 'disable_dealer', dealer_id: dealer.id, disabled: false });
    step({ action: 'disable_dealer', dealer_id: dealer.id, disabled: 1 });
    step({ action: 'rotate_login', dealer_id: 'root' });
    step({ action: 'disable_dealer', dealer_id: 'root', disabled: true });
    step({ action: 'rotate_login', dealer_id: 'missing' });
    step({ action: 'create_dealer', name: 'forbidden' }, dealer);
    step({ action: 'create_account', role: 'admin', name: '兼容', ignored: 'legacy alias discards extras' });
    step({ action: 'create_account', role: ['admin'], name: 'invalid alias' });
    step({ action: 'create_dealer', name: '\ufeff' });
    step({ action: 'create_dealer', name: '🙂'.repeat(80) });
    step({ action: 'create_dealer', name: '🙂'.repeat(81) });
    step({ action: 'set_plan', dealer_id: dealer.id, max_devices: false });
    step(null);
    const legacyRoot = process.env.XYUNO_LEGACY_ROOT || '/Users/markqin/xb-project/xyuno';
    const expected = JSON.parse(execFileSync(process.env.XYUNO_TEST_PYTHON || 'python3', ['-B', fileURLToPath(new URL('./helpers/accounts-oracle.py', import.meta.url))], {
        env: { ...process.env, XYUNO_LEGACY_ROOT: legacyRoot }, input: JSON.stringify(cases), encoding: 'utf8', maxBuffer: 10 * 1024 * 1024,
    }));
    for (const [index, current] of cases.entries()) {
        let outcome;
        try { outcome = { status: 200, body: await service.mutate(current.actor, current.body) }; }
        catch (error) {
            assert(error instanceof ManagementFailure);
            outcome = { status: { invalid: 400, forbidden: 403, not_found: 404 }[error.kind as 'invalid' | 'forbidden' | 'not_found'], message: error.message };
        }
        const snapshot: Record<string, unknown> = {};
        for (const [name, sql] of Object.entries(query)) {
            const result = await pool.query(sql);
            snapshot[name] = result.rows.map(row => Object.fromEntries(result.fields.map(field => [field.name, field.dataTypeID === 20 ? Number(row[field.name]) : row[field.name]])));
        }
        assert.deepEqual({ outcome, snapshot }, expected[index], `Python parity at case ${index}: ${JSON.stringify(current.body)}`);
    }
});

test('accounts same PG transaction rolls back issued keys on audit failure and serializes concurrent rotations', { timeout: 30000 }, async t => {
    const { pool, service } = await setup(t);
    const initial = await service.mutate(root, { action: 'create_dealer', name: 'atomic' });
    await pool.query("ALTER TABLE platform.access_audit ADD CONSTRAINT fixture_reject_rotation CHECK(action <> 'rotate_login')");
    await assert.rejects(service.mutate(root, { action: 'rotate_login', dealer_id: initial.dealer_id }));
    assert.deepEqual((await pool.query('SELECT revoked FROM platform.access_keys')).rows, [{ revoked: '0' }]);
    await pool.query('ALTER TABLE platform.access_audit DROP CONSTRAINT fixture_reject_rotation');
    const outputs = await Promise.all(Array.from({ length: 16 }, () => service.mutate(root, { action: 'rotate_login', dealer_id: initial.dealer_id })));
    assert.equal(new Set(outputs.map(result => result.key_id)).size, 16);
    assert.equal((await pool.query('SELECT count(*) FROM platform.access_keys WHERE revoked=0')).rows[0].count, '1');
    assert.equal((await pool.query("SELECT count(*) FROM platform.access_audit WHERE action='rotate_login'")).rows[0].count, '16');
    for (const field of ['concurrency', 'max_devices', 'request_quota']) {
        await assert.rejects(service.mutate(root, parseRequestJson(`{"action":"set_plan","dealer_id":"${initial.dealer_id}","${field}":0.0}`)), { kind: 'invalid' });
    }
});
