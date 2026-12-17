import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { createManagementApp } from '../src/api/app.js';
import { BootstrapService } from '../src/business/bootstrap.js';
import { PgBootstrapRepository } from '../src/data/bootstrap-repository.js';
import { LegacyResponseCleaner, RootAndDigestCredentials } from '../src/infrastructure/credentials.js';
import { temporaryPostgres } from './helpers/postgres.js';

test('management bootstrap grants safety risk review only to the exact active tenant principal', async t => {
    const database = temporaryPostgres();
    const pool = new pg.Pool(database.config);
    t.after(async () => {
        await pool.end();
        database.close();
    });
    const repository = new PgBootstrapRepository(pool);
    const bootstrap = new BootstrapService(repository, new RootAndDigestCredentials('root-fixture'), {
        settings: {}, voices: [], clientUrl: '', promptVariable: '', configuredSnCount: 0,
        securityRiskReviewOperators: [
            { accountId: 'specialist', tenantId: 'specialist' },
            { accountId: 'foreign', tenantId: 'specialist' },
            { accountId: 'disabled', tenantId: 'disabled' },
        ],
    }, () => 1);
    await pool.query(`
        CREATE SCHEMA platform;
        CREATE TABLE platform.accounts(id text primary key,name text,role text,disabled bigint);
        CREATE TABLE platform.access_keys(id text primary key,account_id text,digest text,revoked bigint,expires_at bigint);
        CREATE TABLE platform.app_owners(sn text,code text,creator_id text,user_id text,config text);
    `);
    const tokens = new Map<string, string>();
    for (const [index, id] of ['specialist', 'ordinary', 'foreign', 'disabled'].entries()) {
        const token = 'mk-' + String(index).repeat(40);
        tokens.set(id, token);
        await pool.query("INSERT INTO platform.accounts VALUES($1,$1,'dealer',$2)", [id, Number(id === 'disabled')]);
        await pool.query('INSERT INTO platform.access_keys VALUES($1,$1,$2,0,10)', [id, createHash('sha256').update(token).digest('hex')]);
    }
    const server = createManagementApp(bootstrap, new LegacyResponseCleaner([])).listen(0, '127.0.0.1');
    t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    for (const [id, token] of tokens) {
        const response: Response = await fetch(`http://127.0.0.1:${address.port}/api/bootstrap`, {
            headers: { Authorization: 'Bearer ' + token },
        });
        assert.equal(response.status, id === 'disabled' ? 401 : 200);
        const body = await response.json() as { principal?: { permissions?: string[] } };
        assert.deepEqual(body.principal?.permissions, id === 'specialist' ? ['product.security-risk.review'] : undefined);
    }
});
