/** Synthetic online chart samples for the isolated local analytics tenant only.
 * Run: bun scripts/local/seed-local-dashboard-online.ts
 * Open: http://127.0.0.1:5175/dashboard?view=overview&range=30d&tenant_id=local-analytics-fixture
 * These are demonstration readings, never real online presence or global totals.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Database } from '../../xyuno-backend/services/xinyuzhou-api/src/data/database.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
assert(existsSync(resolve(root, '.runtime/business-admin-local/history-preview.enabled')), 'Local history preview must be enabled');
const host = readFileSync(resolve(root, '.runtime/dev-admin/socket-path'), 'utf8').trim();
assert.match(host, /^\/private\/tmp\/xyuno-admin-pg-[a-zA-Z0-9]+$/);
const tenant = 'local-analytics-fixture';
const db = new Database({ host, user: 'postgres', database: 'xyuno_client_admin_history_20261117' }, 'webapp2');
try {
    const state = (await db.query("SELECT current_database() AS name,current_setting('data_directory') AS directory")).rows[0];
    assert.equal(state.name, 'xyuno_client_admin_history_20261117');
    assert.equal(realpathSync(state.directory), realpathSync(resolve(root, '.runtime/dev-admin/pgdata')));
    assert(Number((await db.query('SELECT count(*) AS n FROM accounts WHERE tenant_id=$1', [tenant])).rows[0].n) > 0,
        'Seed the local analytics accounts first with scripts/local/seed-local-dashboard.ts');
    await db.transaction(async tx => {
        // Hourly timestamps make 24h and multi-day charts useful; daily and weekly
        // waves put the peak before the last reading and cover the previous 30d.
        // Reserved fixture IDs never impersonate versioned online2_ samples.
        const inserted = await tx.query(`WITH times AS (
            SELECT h, date_trunc('hour', now())-make_interval(hours=>h)-interval '2 minutes' AS stamp
            FROM generate_series(0,2159) h
        ), readings AS (
            SELECT *, round((84+(2159-h)*0.035)
                *(1+0.27*sin(h/24.0*0.72))
                *(0.65+0.35*(1+cos((extract(hour FROM stamp AT TIME ZONE 'Asia/Shanghai')-20)*pi()/12))/2))::integer AS logged
            FROM times
        )
        INSERT INTO dashboard_online_snapshots(id,tenant_id,captured_at,logged_in_count,guest_count,active_sessions,running_tasks,voice_playing)
        SELECT 'local_analytics_online_demo_'||to_char(stamp AT TIME ZONE 'UTC','YYYYMMDDHH24'),$1,stamp,
            logged,round(logged*0.28)::integer,round(logged*0.72)::integer,0,round(logged*0.15)::integer
        FROM readings ON CONFLICT (id) DO NOTHING RETURNING id`, [tenant]);
        // Invalidate this demo tenant only. The running API rebuilds on its next
        // read, preserving all refresh settings and other tenants' snapshots.
        if (inserted.rows.length) {
            await tx.query("UPDATE dashboard_read_snapshots SET payload=NULL,refreshed_at=NULL WHERE spec->>'scope'=$1", [tenant]);
        }
        console.log(`Added ${inserted.rows.length} demonstration samples.`);
    });
    const result = await db.query(`SELECT count(*) AS samples,min(captured_at) AS first,max(captured_at) AS last,
        max(logged_in_count) AS peak,
        (array_agg(logged_in_count ORDER BY captured_at DESC))[1] AS latest
        FROM dashboard_online_snapshots WHERE tenant_id=$1 AND starts_with(id,'local_analytics_online_demo_')`, [tenant]);
    assert(Number(result.rows[0].peak) > Number(result.rows[0].latest));
    console.log(JSON.stringify({ tenant, synthetic: true, ...result.rows[0] }));
    console.log('Local demonstration tenant only; no global online samples, presence records, or production data changed.');
} finally {
    await db.close();
}
