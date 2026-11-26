/** Local analytics fixtures only. Run with: bun scripts/seed-local-dashboard.ts */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { Database } from '../xyuno-backend/services/xinyuzhou-api/src/data/database.ts';
import { refreshDueDashboards } from '../xyuno-backend/services/xinyuzhou-api/src/runtime/dashboard-refresh.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const runtime = resolve(root, '.runtime/business-admin-local');
assert(existsSync(resolve(runtime, 'history-preview.enabled')), 'Local history preview must be enabled');
const host = readFileSync(resolve(root, '.runtime/dev-admin/socket-path'), 'utf8').trim();
assert.match(host, /^\/private\/tmp\/xyuno-admin-pg-[a-zA-Z0-9]+$/);
const db = new Database({ host, user: 'postgres', database: 'xyuno_client_admin_history_20261117' }, 'webapp2');
try {
    const state = (await db.query("SELECT current_database() AS name,current_setting('data_directory') AS directory")).rows[0];
    assert.equal(state.name, 'xyuno_client_admin_history_20261117');
    assert.equal(realpathSync(state.directory), realpathSync(resolve(root, '.runtime/dev-admin/pgdata')));
    await db.transaction(async tx => {
        // Stable IDs make reruns a no-op; no existing account, work or telemetry is changed.
        await tx.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id,display,registration_source,created_at)
            SELECT 'local_analytics_account_'||n,'local-analytics-fixture','fixture-'||n,
                jsonb_build_object('name','【演示】体验用户 '||lpad(n::text,2,'0')),
                (ARRAY['','xiaohongshu','invitation'])[1+n%3],
                now()-make_interval(days=>n%30,hours=>n%10)-interval '2 minutes'
            FROM generate_series(1,60) n ON CONFLICT DO NOTHING`);
        await tx.query(`INSERT INTO shared_works(id,account_id,kind,name,content,visibility,moderation_status,age_rating,read_count,published_at)
            SELECT 'local_analytics_work_'||n,'local_analytics_account_'||(1+n%12),
                CASE WHEN n%3=0 THEN 'story' ELSE 'character' END,
                '【演示】'||(ARRAY['星海旅人','灯塔守望','森林来信','城市漫游','云端列车','月光书店'])[1+n%6]||' '||n,
                jsonb_build_object('identity','本地看板演示素材','opening','欢迎体验这个本地演示故事。',
                    'categories',jsonb_build_array((ARRAY['奇幻','冒险','日常','科幻'])[1+n%4]),
                    'tags',jsonb_build_array('本地演示')),
                'public','approved','general',n*37,
                now()-make_interval(days=>n%20)-interval '3 minutes'
            FROM generate_series(1,24) n ON CONFLICT DO NOTHING`);
        await tx.query(`INSERT INTO account_activity_days(account_id,day,active_ms)
            SELECT a.id,((now() AT TIME ZONE 'Asia/Shanghai')::date-d), (60000+(n*137+d*313)%10800*1000)::bigint
            FROM generate_series(1,60) n JOIN accounts a ON a.id='local_analytics_account_'||n
            CROSS JOIN generate_series(0,29) d
            WHERE ((a.created_at AT TIME ZONE 'Asia/Shanghai')::date<=(now() AT TIME ZONE 'Asia/Shanghai')::date-d)
                AND (n+d)%4<>0 ON CONFLICT DO NOTHING`);
        await tx.query(`INSERT INTO account_activity(account_id,total_ms,last_active_at,accounted_until)
            SELECT d.account_id,sum(d.active_ms),now()-interval '3 minutes',now()-interval '3 minutes'
            FROM account_activity_days d WHERE d.account_id LIKE 'local_analytics_account_%'
            GROUP BY d.account_id ON CONFLICT DO NOTHING`);
        await tx.query(`INSERT INTO product_usage_events(id,account_id,tenant_id,feature,source,result,duration_ms,error_code,publication_id,created_at)
            SELECT 'local_analytics_event_'||n,a.id,a.tenant_id,
                (ARRAY['session_progress','session_memory','session_save','identity_mask','speaker_click','conversation_turn','regenerate','background_setting','inner_os','work_view','work_like','work_collection','work_share'])[1+n%13],
                (ARRAY['conversation','discovery','studio','library','profile'])[1+n%5],
                CASE WHEN n%19=0 THEN 'failure' WHEN n%43=0 THEN 'cancelled' ELSE 'success' END,
                120+n*173%12000,
                CASE WHEN n%19=0 THEN (ARRAY['insufficient_balance','save_limit_reached','conversation_busy'])[1+n%3] ELSE '' END,
                'local_analytics_work_'||(1+n%24),
                now()-make_interval(secs=>(n%30*86400+n*173%82000+120)::double precision)
            FROM generate_series(1,6240) n JOIN accounts a ON a.id='local_analytics_account_'||(1+n%60)
            WHERE a.created_at<=now()-make_interval(secs=>(n%30*86400+n*173%82000+120)::double precision)
            ON CONFLICT DO NOTHING`);
        await tx.query(`INSERT INTO product_likes(account_id,target_type,target_id,like_count)
            SELECT 'local_analytics_account_'||a,'publication','local_analytics_work_'||w,1+(a+w)%5
            FROM generate_series(1,60) a CROSS JOIN generate_series(1,24) w
            WHERE (a+w)%5=0 ON CONFLICT DO NOTHING`);
        await tx.query(`INSERT INTO product_collections(id,account_id,publication_id)
            SELECT 'local_analytics_collection_'||a||'_'||w,'local_analytics_account_'||a,'local_analytics_work_'||w
            FROM generate_series(1,60) a CROSS JOIN generate_series(1,24) w
            WHERE (a+w)%7=0 ON CONFLICT DO NOTHING`);
        await tx.query(`INSERT INTO conversations(id,account_id,title,kind,work_snapshot,next_seq)
            SELECT 'local_analytics_conversation_'||n,'local_analytics_account_'||n,'【演示】看板对话',
                CASE WHEN (1+n%24)%3=0 THEN 'story' ELSE 'character' END,
                jsonb_build_object('publication_id','local_analytics_work_'||(1+n%24)),21
            FROM generate_series(1,60) n ON CONFLICT DO NOTHING`);
        await tx.query(`INSERT INTO messages(id,conversation_id,seq,role,content,created_at)
            SELECT 'local_analytics_message_'||a||'_'||n,'local_analytics_conversation_'||a,n,
                CASE WHEN n%2=1 THEN 'user' ELSE 'assistant' END,'【演示】本地样例消息',
                now()-make_interval(hours=>(a+n)%24,mins=>n)-interval '2 minutes'
            FROM generate_series(1,60) a CROSS JOIN generate_series(1,20) n ON CONFLICT DO NOTHING`);
        // Rebuild cached reads after the fixtures commit, keeping refresh settings intact.
        await tx.query('UPDATE dashboard_read_snapshots SET refreshed_at=NULL');
    });
    await refreshDueDashboards(db);
    const counts = await db.query(`SELECT
        (SELECT count(*) FROM accounts WHERE tenant_id='local-analytics-fixture') AS accounts,
        (SELECT count(*) FROM shared_works WHERE id LIKE 'local_analytics_work_%') AS works,
        (SELECT count(*) FROM account_activity_days WHERE account_id LIKE 'local_analytics_account_%') AS activity_days,
        (SELECT count(*) FROM product_usage_events WHERE tenant_id='local-analytics-fixture') AS usage_events,
        (SELECT count(*) FROM product_likes WHERE account_id LIKE 'local_analytics_account_%') AS likes,
        (SELECT count(*) FROM product_collections WHERE id LIKE 'local_analytics_collection_%') AS collections,
        (SELECT count(*) FROM messages WHERE id LIKE 'local_analytics_message_%') AS messages`);
    console.log(JSON.stringify(counts.rows[0]));
    console.log('Local demo fixtures ready. Online presence is not fabricated. Reruns preserve existing rows.');
} finally {
    await db.close();
}
