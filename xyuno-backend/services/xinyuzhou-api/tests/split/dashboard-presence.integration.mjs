import test from 'node:test';
import assert from 'node:assert/strict';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';

test('Business reads scoped, dated Client samples independently of cached dashboard aggregates', async t => {
    assert.equal(process.env.XYUNO_SPLIT_ENDPOINTS, '1');
    const f = await endpointFixture(t, 'dashboard-presence', {separateAdminDatabase:true});
    const read = (query='', actor='dealer', expect={}) => f.call('GET',
        '/admin/v1/product/dashboard?view=realtime' + query, undefined, {actor, ...expect});
    const {db} = f;
    await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES ('a','tenant-a','a'),('b','tenant-b','b'),('c','tenant-c','c'),('demo','local-board-demo','demo')");
    const empty = await read();
    assert.equal(empty.sample_status, 'missing');
    assert.equal(empty.sampled_at, null);
    assert.equal(empty.online.running_tasks, null);
    await db.query(`INSERT INTO dashboard_online_snapshots
        (id, tenant_id, captured_at, logged_in_count,guest_count,active_sessions,running_tasks,voice_playing)
        VALUES ('old-a','tenant-a',now()-interval '30 minutes',1,0,0,99,0),
               ('old-null',NULL,now()-interval '30 minutes',0,1,0,99,0),
               ('old-global',NULL,now()-interval '30 minutes',1,1,0,99,0)`);
    // Simulate the pre-upgrade cache containing leaked tenant counts.
    await db.query(`UPDATE dashboard_read_snapshots SET payload=(payload-'online_sample_version') ||
        '{"series":[{"running_tasks":99}]}'::jsonb WHERE spec->>'scope'='tenant-a'`);
    const historic = await read();
    assert.equal(historic.online.logged_in_count, 1);
    assert.equal(historic.sample_status, 'stale');
    assert.equal(historic.series[0].running_tasks, null);
    assert.deepEqual((await read('', 'root')).series, []);
    assert.ok(f.report.at(-1).assertions.includes('authenticated internal HTTP hop'));

    await db.query(`INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status,not_before,lease_until)
        VALUES ('j1','a','r1','polish','fp','{}','running',now()+interval '1 day',now()+interval '1 day'),
               ('j2','b','r2','polish','fp','{}','pending',now()+interval '1 day',NULL),
               ('j3','b','r3','polish','fp','{}','pending',now()+interval '1 day',NULL),
               ('jd','demo','rd','polish','fp','{}','pending',now()+interval '1 day',NULL)`);
    await db.query(`INSERT INTO dashboard_presence(presence_id,tenant_id,kind) VALUES
        ('guest-a','tenant-a','guest'),('unknown-guest',NULL,'guest'),('demo','local-board-demo','guest')`);
    await f.server.business.product.sampleDashboardPresence();
    const a = await read();
    assert.equal(a.refreshed_at, historic.refreshed_at);
    assert.deepEqual(a.series, historic.series);
    assert.equal(a.sample_status, 'fresh');
    assert.equal(a.online.running_tasks, 1);
    assert.equal(a.online.guest_count, 1);
    assert.equal(a.sampled_at, a.online.captured_at);
    const b = await read('&tenant_id=tenant-b','root');
    assert.equal(b.online.running_tasks, 2);
    assert.equal(b.online.guest_count, 0);
    assert.equal((await read('&tenant_id=tenant-c','root')).online.running_tasks, 0);
    const global = await read('', 'root');
    assert.equal(global.online.running_tasks, 3);
    assert.equal(global.online.guest_count, 2);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM dashboard_online_snapshots WHERE starts_with(id,'online2_') AND tenant_id IS NULL")).rows[0].n,1);
    await read('&tenant_id=tenant-b','dealer',{status:403,code:'permission_denied'});

    await db.query("UPDATE dashboard_online_snapshots SET captured_at=now()-interval '5 minutes' WHERE starts_with(id,'online2_')");
    await db.query(`UPDATE dashboard_read_snapshots SET payload=jsonb_set(payload,'{refreshed_at}',to_jsonb(now()-interval '1 hour')),
                       refreshed_at=now()-interval '1 hour' WHERE spec->>'scope'='tenant-a'`);
    const delayed = await read();
    assert.equal(delayed.sample_status, 'stale');
    assert.equal(delayed.snapshot_stale, true);
    assert.equal(delayed.online.running_tasks, 1);
    const last = Date.parse(delayed.sampled_at);
    const window = (from,to) => '&range=custom&from='+new Date(from).toISOString()+'&to='+new Date(to).toISOString();
    assert.equal((await read(window(last-60_000,last+30_000))).sample_status, 'fresh');
    assert.equal((await read(window(last-120_000,last-60_000))).sample_status, 'missing');
});
