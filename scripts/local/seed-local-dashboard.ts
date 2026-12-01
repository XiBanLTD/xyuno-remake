/** Local analytics fixtures only. Run with: bun scripts/local/seed-local-dashboard.ts */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { Database } from '../../xyuno-backend/services/xinyuzhou-api/src/data/database.ts';
import { refreshDueDashboards } from '../../xyuno-backend/services/xinyuzhou-api/src/runtime/dashboard-refresh.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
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
        // Stable IDs preserve the original small sample and make repeat runs a no-op.
        await tx.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id,display,registration_source,created_at)
            SELECT 'local_analytics_account_'||n,'local-analytics-fixture','fixture-'||n,
                jsonb_build_object('name','【演示】体验用户 '||lpad(n::text,4,'0')),
                (ARRAY['','xiaohongshu','invitation'])[1+n%3],
                now()-make_interval(days=>1+n*37%90,hours=>n%10)-interval '2 minutes'
            FROM generate_series(1,1000) n ON CONFLICT DO NOTHING`);
        await tx.query(`INSERT INTO shared_works(id,account_id,kind,name,content,visibility,moderation_status,age_rating,read_count,published_at)
            SELECT 'local_analytics_work_'||n,
                (SELECT id FROM accounts WHERE tenant_id='local-analytics-fixture' ORDER BY created_at,id OFFSET n%10 LIMIT 1),
                CASE WHEN n%3=0 THEN 'story' ELSE 'character' END,
                '【演示】'||(ARRAY['星海旅人','灯塔守望','森林来信','城市漫游','云端列车','月光书店'])[1+n%6]||' '||n,
                jsonb_build_object('identity','本地看板演示素材','opening','欢迎体验这个本地演示故事。',
                    'categories',jsonb_build_array((ARRAY['奇幻','冒险','日常','科幻'])[1+n%4]),
                    'tags',jsonb_build_array('本地演示')),
                'public','approved','general',n*n*13,
                now()-make_interval(days=>n%90)-interval '3 minutes'
            FROM generate_series(1,200) n ON CONFLICT DO NOTHING`);
        await tx.query(`INSERT INTO account_activity_days(account_id,day,active_ms)
            SELECT a.id,((now() AT TIME ZONE 'Asia/Shanghai')::date-d), (45000+(n*137+d*313)%5400*1000)::bigint
            FROM generate_series(1,1000) n JOIN accounts a ON a.id='local_analytics_account_'||n
            CROSS JOIN generate_series(0,89) d
            WHERE ((a.created_at AT TIME ZONE 'Asia/Shanghai')::date<=(now() AT TIME ZONE 'Asia/Shanghai')::date-d)
                AND (n*17+d*13)%100 <
                    (38+(89-d)/3+CASE WHEN extract(isodow FROM (now() AT TIME ZONE 'Asia/Shanghai')::date-d) IN (6,7) THEN 16 ELSE 0 END
                    +round(9*sin(d*0.7))) ON CONFLICT DO NOTHING`);
        await tx.query(`INSERT INTO account_activity(account_id,total_ms,last_active_at,accounted_until)
            SELECT d.account_id,sum(d.active_ms),now()-interval '3 minutes',now()-interval '3 minutes'
            FROM account_activity_days d WHERE d.account_id LIKE 'local_analytics_account_%'
            GROUP BY d.account_id ON CONFLICT (account_id) DO UPDATE SET total_ms=EXCLUDED.total_ms`);
        await tx.query(`WITH days AS (
                SELECT d,now()-make_interval(days=>d)-interval '2 minutes' AS stamp,
                    round((1100+(89-d)*11)*(1+0.23*sin(d*0.65))
                        *CASE WHEN extract(isodow FROM (now() AT TIME ZONE 'Asia/Shanghai')::date-d) IN (6,7) THEN 1.3 ELSE 1 END)::integer AS calls
                FROM generate_series(0,89) d
            ), eligible AS MATERIALIZED (
                SELECT days.*,
                    ARRAY(SELECT id FROM accounts WHERE tenant_id='local-analytics-fixture' AND created_at<stamp-interval '24 hours' ORDER BY id) AS users,
                    ARRAY(SELECT id FROM shared_works WHERE starts_with(id,'local_analytics_work_') AND published_at<stamp-interval '24 hours' ORDER BY id) AS works
                FROM days
            ), events AS (
                SELECT d,n,users[1+(n*37+d*17)%cardinality(users)] AS account_id,
                    works[1+(n*7+d*13)%cardinality(works)] AS publication_id,
                    stamp-make_interval(secs=>(n*127%85000)::double precision) AS created_at
                FROM eligible CROSS JOIN LATERAL generate_series(1,calls) n WHERE cardinality(users)>0 AND cardinality(works)>0
            )
            INSERT INTO product_usage_events(id,account_id,tenant_id,feature,source,result,duration_ms,error_code,publication_id,created_at)
            SELECT 'local_analytics_v2_event_'||d||'_'||n,account_id,'local-analytics-fixture',
                (ARRAY['conversation_turn','conversation_turn','conversation_turn','work_view','work_view','session_progress','session_memory','session_save','identity_mask','speaker_click','regenerate','background_setting','inner_os','work_like','work_collection','work_share'])[1+(n*7+d)%16],
                (ARRAY['conversation','discovery','studio','library','profile'])[1+(n+d)%5],
                CASE WHEN (n+d)%31=0 THEN 'failure' WHEN (n+d)%79=0 THEN 'cancelled' ELSE 'success' END,
                180+(n*173+d*211)%18000,
                CASE WHEN (n+d)%31=0 THEN (ARRAY['insufficient_balance','save_limit_reached','conversation_busy','candidate_stale','work_unavailable'])[1+n%5] ELSE '' END,
                publication_id,created_at FROM events ON CONFLICT DO NOTHING`);
        await tx.query(`INSERT INTO product_likes(account_id,target_type,target_id,like_count)
            SELECT 'local_analytics_account_'||a,'publication','local_analytics_work_'||w,1+(a*7+w)%9
            FROM generate_series(1,1000) a CROSS JOIN generate_series(1,200) w
            WHERE (a*13+w*7)%23=0 ON CONFLICT DO NOTHING`);
        await tx.query(`INSERT INTO product_collections(id,account_id,publication_id)
            SELECT 'local_analytics_collection_'||a||'_'||w,'local_analytics_account_'||a,'local_analytics_work_'||w
            FROM generate_series(1,1000) a CROSS JOIN generate_series(1,200) w
            WHERE (a*17+w*11)%37=0 ON CONFLICT DO NOTHING`);
        await tx.query(`INSERT INTO conversations(id,account_id,title,kind,work_snapshot,next_seq,created_at,updated_at)
            SELECT 'local_analytics_conversation_'||n,'local_analytics_account_'||n,'【演示】看板对话',
                CASE WHEN (1+n%200)%3=0 THEN 'story' ELSE 'character' END,
                jsonb_build_object('publication_id',w.id),61,
                greatest(a.created_at,w.published_at,now()-interval '30 days'),now()
            FROM generate_series(1,1000) n JOIN accounts a ON a.id='local_analytics_account_'||n
            JOIN shared_works w ON w.id='local_analytics_work_'||(1+n%200) ON CONFLICT DO NOTHING`);
        await tx.query(`UPDATE conversations SET next_seq=61 WHERE starts_with(id,'local_analytics_conversation_') AND next_seq<61`);
        await tx.query(`INSERT INTO messages(id,conversation_id,seq,role,content,created_at)
            SELECT 'local_analytics_message_'||a||'_'||n,'local_analytics_conversation_'||a,n,
                CASE WHEN n%2=1 THEN 'user' ELSE 'assistant' END,'【演示】本地样例消息',
                c.created_at+(now()-c.created_at)*(n::double precision/61)
            FROM generate_series(1,1000) a JOIN conversations c ON c.id='local_analytics_conversation_'||a
            CROSS JOIN generate_series(1,60) n ON CONFLICT DO NOTHING`);
        // Rebuild cached reads after the fixtures commit, keeping refresh settings intact.
        await tx.query('UPDATE dashboard_read_snapshots SET refreshed_at=NULL');
    });
    // These indexes belong only to this disposable local preview, never a production migration.
    await db.query(`CREATE INDEX IF NOT EXISTS local_analytics_conversation_work ON conversations(work_id);
        CREATE INDEX IF NOT EXISTS local_analytics_conversation_publication ON conversations((work_snapshot->>'publication_id'));
        CREATE INDEX IF NOT EXISTS local_analytics_likes_target ON product_likes(target_type,target_id);
        CREATE INDEX IF NOT EXISTS local_analytics_collection_publication ON product_collections(publication_id)`);
    // Bulk inserts change table sizes substantially; let local analytics use current planner statistics.
    for (const table of ['accounts','shared_works','conversations','messages','product_usage_events',
        'product_likes','product_collections','account_activity_days']) {
        await db.query(`ANALYZE ${table}`);
    }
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
    console.log('Local demo fixtures ready. Online presence is not fabricated. Reruns preserve existing rows and do not duplicate fixtures.');
} finally {
    await db.close();
}
