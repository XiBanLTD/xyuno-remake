import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { temporaryPostgres } from '../helpers/postgres.mjs';
import { createBusinessApi } from '../../src/runtime/application.js';
import { JobsFacade } from '../../src/runtime/jobs.js';
import { WorkerLease } from '../../src/runtime/worker-lease.js';
import { ControlService } from '../../src/runtime/admin-control.js';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test('explicit roles: migration only, HTTP without execution/DDL, exclusive worker and shutdown', { timeout: 30000 }, async t => {
    const pg = temporaryPostgres(), directory = mkdtempSync(join(tmpdir(), 'xyuno-roles-'));
    const credentialFile = join(directory, 'key');
    writeFileSync(credentialFile, 'e'.repeat(64), { mode: 0o600 });
    const applications = [];
    t.after(async () => {
        await Promise.allSettled(applications.map(app => app.close()));
        pg.close(); rmSync(directory, { recursive: true, force: true });
    });
    const options = { postgres: pg.config, schema: 'runtime_roles', upstream: 'http://127.0.0.1:1', credentialFile, assetStorage: null };
    const make = role => { const app = createBusinessApi({ ...options, role }); applications.push(app); return app; };
    const absent = make('client');
    await assert.rejects(absent.ready, /migration first/);
    await absent.close();
    const migration = make('migration');
    await migration.ready;
    assert.equal(migration.product.dashboardSampler, undefined);
    await migration.db.query(`CREATE FUNCTION public.reject_online_ddl() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'online DDL forbidden'; END $$;
        CREATE EVENT TRIGGER reject_online_ddl ON ddl_command_start EXECUTE FUNCTION public.reject_online_ddl()`);
    await migration.close();
    const clients = [make('client'), make('client'), make('business-admin'), make('service-admin')];
    await Promise.all(clients.map(app => app.ready));
    for (const app of clients) {
        assert.equal(await app.health(), true);
        assert.equal(app.product.dashboardSampler, undefined);
    }
    const db = clients[0].db;
    await new ControlService(db, { onlineMigration: false }).adminHandle({ actor: { role: 'superadmin', id: 'test' }, method: 'GET', path: '/admin/v1/capabilities' });
    const account = (await db.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('alice','fixture','alice') RETURNING *`)).rows[0];
    Object.assign(account, { credential: 'test', grants: ['chat:text', 'history:read', 'history:write'] });
    let executions = 0;
    const submit = new JobsFacade({ db, executionEnabled: false, credential: { seal: x => x, open: x => x },
        identity: { authenticate: async () => account }, inference: { generate: async () => { executions++; return { text: 'done' }; }, budget: async () => ({}), cancel: async () => {} } });
    t.after(() => submit.close());
    const job = await submit.assist(account, 'polish', { text: 'pending task' }, randomUUID());
    submit.start(); submit.kick(); await submit.scan(); await delay(350);
    assert.equal(executions, 0);
    assert.equal((await submit.get(account, job.id)).status, 'pending');
    assert.equal(submit.timer, null);
    await submit.close();
    // Eliminate this fixture's pending job before enabling the real worker runtime.
    await db.query("UPDATE generation_jobs SET status='cancelled' WHERE id=$1", [job.id]);
    const first = make('worker'); await first.ready;
    assert.equal(await first.health(), true);
    const second = make('worker');
    await assert.rejects(second.ready, /already owns/); await second.close();
    await first.close();
    const replacement = make('worker'); await replacement.ready; await replacement.close();
    const interrupted = make('worker');
    const earlyClose = interrupted.close();
    await interrupted.ready; await earlyClose;
    assert.equal(await interrupted.health(), false);
    assert.equal(interrupted.product.dashboardSampler, undefined);
    // One resource throwing must not skip pool/lock release.
    const cleanupFailure = make('worker'); await cleanupFailure.ready;
    cleanupFailure.product.events.close = async () => { throw new Error('injected cleanup failure'); };
    await assert.rejects(cleanupFailure.close(), AggregateError);
    assert.equal(cleanupFailure.db.pool.ended, true);
    const afterFailure = make('worker'); await afterFailure.ready; await afterFailure.close();
    await Promise.all(clients.map(app => app.close()));
    assert.equal(await clients[0].health(), false);
});

test('worker session loss invokes stop once and never automatically reacquires', { timeout: 15000 }, async t => {
    const pg = temporaryPostgres();
    let losses = 0;
    const lease = new WorkerLease(pg.config, 'loss_test', () => losses++);
    t.after(async () => { await lease.close(); pg.close(); });
    await lease.acquire();
    const { default: driver } = await import('pg');
    const killer = new driver.Client(pg.config); await killer.connect();
    const rows = await killer.query("SELECT pid FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND query LIKE 'SELECT pg_try_advisory_lock%'");
    assert.equal(rows.rowCount, 1);
    await killer.query('SELECT pg_terminate_backend($1)', [rows.rows[0].pid]);
    for (let i = 0; i < 100 && losses === 0; i++) await delay(10);
    assert.equal(losses, 1); assert.equal(lease.held, false);
    await delay(1100); assert.equal(losses, 1);
    await killer.end();
});
