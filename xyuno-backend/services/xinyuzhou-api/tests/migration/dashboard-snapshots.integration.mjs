import test from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '../../src/data/database.js';
import { migrateComponent } from '../../src/data/migrations/runner.js';
import { PgDashboardSnapshots } from '../../src/data/repositories/dashboard-snapshots.js';
import { PgDashboardRepository } from '../../src/data/repositories/product-dashboard.js';
import { readDashboardSnapshot, changeDashboardSettings, refreshDashboardSnapshot } from '../../src/business/product/dashboard-snapshots.js';
import { refreshDueDashboards } from '../../src/runtime/dashboard-refresh.js';
import { temporaryPostgres } from '../helpers/postgres.mjs';
import { localPilotDatabase } from '../helpers/local-pilot-database.mjs';

test('dashboard snapshots share reads, respect scope and refresh atomically in the background', async t => {
    const pg = process.env.XYUNO_PILOT_LOCAL_PG === '1' ? await localPilotDatabase() : temporaryPostgres();
    const db = new Database(pg.config, 'dashboard_refresh');
    t.after(async () => { await db.close(); await pg.close(); });
    await db.migrate();
    await db.transaction(client => migrateComponent(client, 'product'));
    const root = {id:'root',role:'superadmin'};
    const admin = {id:'a',role:'admin'};
    const read = (actor, tenant, query) => db.transaction(client => readDashboardSnapshot(new PgDashboardRepository(client),
        new PgDashboardSnapshots(client), actor, tenant, query));
    const change = (actor, revision, minutes) => db.transaction(client => changeDashboardSettings(new PgDashboardSnapshots(client),
        actor, {revision, interval_minutes:minutes}));
    const insert = tenant => db.query("INSERT INTO product_usage_events(id, tenant_id, feature,source,result,duration_ms,created_at) VALUES (gen_random_uuid()::text,$1,'work_view','discovery','success',8,now()-interval '1 second')", [tenant]);
    const query = {view:'features',range:'24h'};
    const a = () => read(admin, 'a', query);
    // Prewarms the default overview with no browser request.
    await refreshDueDashboards(db);
    const warmed = (await db.query('SELECT payload FROM dashboard_read_snapshots WHERE pinned')).rows[0].payload;
    assert.equal(warmed.range,'30d');
    assert.ok(warmed.previous_period.kpis);
    await db.query("UPDATE dashboard_read_snapshots SET payload=payload-'authors_top'-'genres_top' WHERE pinned");
    const upgraded = await read(root, null, {view:'overview', range:'30d'});
    assert.deepEqual(upgraded.authors_top, []);
    assert.deepEqual(upgraded.genres_top, []);
    await insert('a');
    const [one,two] = await Promise.all([a(),a()]);
    assert.equal(one.refreshed_at,two.refreshed_at);
    assert.equal(one.refresh_interval_minutes,15);
    assert.equal(one.features[0].calls,1);
    await insert('a');
    await insert('b');
    await insert('local-board-demo');
    assert.equal((await a()).features[0].calls,1);
    assert.equal((await read(root,null,query)).features[0].calls,3);
    assert.equal((await read(root,null,{...query,tenant_id:'b'})).features[0].calls,1);
    await assert.rejects(read(admin,'a',{...query,tenant_id:'b'}),{code:'permission_denied'});
    await assert.rejects(change(admin,0,1),{code:'permission_denied'});
    await assert.rejects(change(root,0,0),{code:'invalid_interval'});
    assert.deepEqual(await change(root,0,1),{interval_minutes:1, revision:1});
    await assert.rejects(change(root,0,30),{code:'revision_conflict'});
    const spec = {scope:'a',query};
    const key = JSON.stringify(spec);
    await db.query("UPDATE dashboard_read_snapshots SET refreshed_at=now()-interval '2 minutes' WHERE spec=$1", [key]);
    await assert.rejects(db.transaction(client => refreshDashboardSnapshot({featureStats(){throw Error('unavailable');}},
        new PgDashboardSnapshots(client), spec)), /unavailable/);
    assert.equal((await a()).refreshed_at,one.refreshed_at);
    await refreshDueDashboards(db);
    const fresh = await a();
    assert.notEqual(fresh.refreshed_at,one.refreshed_at);
    assert.equal(fresh.features[0].calls,2);
    assert.equal(fresh.refresh_interval_minutes,1);
    await db.query("UPDATE dashboard_read_snapshots SET last_read_at=now()-interval '3 days' WHERE spec=$1", [key]);
    await refreshDueDashboards(db);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM dashboard_read_snapshots WHERE spec=$1',[key])).rows[0].n,0);
});
