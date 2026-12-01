/** Seven-day business facts for the isolated local analytics tenant.
 * Run after seed-local-dashboard.ts: bun scripts/local/seed-local-dashboard-kpi.ts
 * Reuses demo accounts/publications, never changes existing day facts or messages.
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
const prefix = 'local_analytics_kpi_';
const db = new Database({ host, user: 'postgres', database: 'xyuno_client_admin_history_20261117' }, 'webapp2');
const added = { accounts: 0, activity_days: 0, usage_events: 0, conversations: 0, messages: 0 };
try {
    const state = (await db.query("SELECT current_database() AS name,current_setting('data_directory') AS directory")).rows[0];
    assert.equal(state.name, 'xyuno_client_admin_history_20261117');
    assert.equal(realpathSync(state.directory), realpathSync(resolve(root, '.runtime/dev-admin/pgdata')));
    const seeds = (await db.query(`SELECT
        (SELECT count(*) FROM accounts WHERE tenant_id=$1 AND starts_with(id,'local_analytics_account_')) AS accounts,
        (SELECT count(*) FROM shared_works p JOIN accounts a ON a.id=p.account_id
            WHERE a.tenant_id=$1 AND starts_with(p.id,'local_analytics_work_')) AS works`, [tenant])).rows[0];
    assert(Number(seeds.accounts) >= 1000 && Number(seeds.works) >= 200, 'Seed local demo accounts and works first');
    const days = (await db.query(`SELECT ((now() AT TIME ZONE 'Asia/Shanghai')::date-d)::text AS day
        FROM generate_series(6,0,-1) d`)).rows.map(row => String(row.day));
    // Variation comes from persisted registrations, visits, calls, and user turns.
    const registrations = [12, 22, 16, 28, 19, 34, 25];
    const retained = [5, 15, 7, 20, 9, 24, 0];
    const baseActive = [820, 930, 860, 760, 640, 900, 790];
    const minutes = [18, 36, 24, 43, 20, 49, 31];
    const calls = [700, 1100, 800, 1450, 900, 1600, 1200];
    const works = [18, 32, 24, 41, 22, 48, 35];
    await db.transaction(async tx => {
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [prefix]);
        const affected = new Set<string>();
        for (const [index, day] of days.entries()) {
            const dayPrefix = `${prefix}${day}_`;
            const accounts = await tx.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id,display,registration_source,created_at)
                SELECT $1||'account_'||n,$2,$1||'user_'||n,
                    jsonb_build_object('name','【演示】七日体验 '||$3||' '||n),'invitation',
                    ($3::date::timestamp AT TIME ZONE 'Asia/Shanghai')+interval '1 second'
                FROM generate_series(1,$4::integer) n ON CONFLICT DO NOTHING RETURNING id`,
                [dayPrefix, tenant, day, registrations[index]]);
            added.accounts += accounts.rows.length;
            const newActivity = await tx.query(`INSERT INTO account_activity_days(account_id,day,active_ms)
                SELECT a.id,$3::date+d,($5::integer+n%9)*60000::bigint
                FROM generate_series(1,$4::integer) n JOIN accounts a ON a.id=$1||'account_'||n AND a.tenant_id=$2
                CROSS JOIN generate_series(0,1) d
                WHERE (d=0 OR n<=$6::integer) AND $3::date+d<=(now() AT TIME ZONE 'Asia/Shanghai')::date
                ON CONFLICT DO NOTHING RETURNING account_id`,
                [dayPrefix, tenant, day, registrations[index], minutes[index], retained[index]]);
            added.activity_days += newActivity.rows.length;
            for (const row of newActivity.rows) affected.add(String(row.account_id));
            // Fill only missing activity rows; original fixtures remain byte-for-byte intact.
            const oldActivity = await tx.query(`WITH missing AS (
                SELECT a.id FROM accounts a WHERE a.tenant_id=$1 AND starts_with(a.id,'local_analytics_account_')
                    AND (a.created_at AT TIME ZONE 'Asia/Shanghai')::date<=$2::date
                    AND NOT EXISTS (SELECT 1 FROM account_activity_days d WHERE d.account_id=a.id AND d.day=$2::date)
                ORDER BY a.id LIMIT greatest(0,$3::integer-(SELECT count(*)::integer FROM account_activity_days d
                    JOIN accounts a ON a.id=d.account_id WHERE a.tenant_id=$1
                    AND starts_with(a.id,'local_analytics_account_') AND d.day=$2::date))
            ) INSERT INTO account_activity_days(account_id,day,active_ms)
                SELECT id,$2::date,($4::integer+length(id)%7)*60000::bigint FROM missing
                ON CONFLICT DO NOTHING RETURNING account_id`, [tenant, day, baseActive[index], minutes[index]]);
            added.activity_days += oldActivity.rows.length;
            for (const row of oldActivity.rows) affected.add(String(row.account_id));
            const usage = await tx.query(`WITH eligible AS (
                SELECT ARRAY(SELECT id FROM accounts WHERE tenant_id=$2 AND starts_with(id,'local_analytics_account_')
                    AND created_at<($3::date::timestamp AT TIME ZONE 'Asia/Shanghai') ORDER BY id) AS users,
                    ARRAY(SELECT p.id FROM shared_works p JOIN accounts a ON a.id=p.account_id WHERE a.tenant_id=$2
                        AND starts_with(p.id,'local_analytics_work_') AND p.published_at<($3::date::timestamp AT TIME ZONE 'Asia/Shanghai')
                        ORDER BY p.id) AS works
            ) INSERT INTO product_usage_events(id,account_id,tenant_id,feature,source,result,duration_ms,error_code,publication_id,created_at)
                SELECT $1||'usage_'||n,users[1+n%cardinality(users)],$2,
                    (ARRAY['conversation_turn','work_view','session_save','work_like'])[1+n%4],'conversation',
                    CASE WHEN n%29=0 THEN 'failure' ELSE 'success' END,250+n*137%14000,
                    CASE WHEN n%29=0 THEN 'conversation_busy' ELSE '' END,works[1+n%cardinality(works)],
                    ($3::date::timestamp AT TIME ZONE 'Asia/Shanghai')+
                        least(interval '12 hours',now()-($3::date::timestamp AT TIME ZONE 'Asia/Shanghai'))*(n::double precision/($4::integer+1))
                FROM eligible CROSS JOIN generate_series(1,$4::integer) n
                ON CONFLICT DO NOTHING RETURNING id`, [dayPrefix, tenant, day, calls[index]]);
            added.usage_events += usage.rows.length;
            const conversations = await tx.query(`WITH eligible AS (
                SELECT p.*,row_number() OVER (ORDER BY p.id) AS n FROM shared_works p JOIN accounts a ON a.id=p.account_id
                WHERE a.tenant_id=$2 AND starts_with(p.id,'local_analytics_work_')
                    AND p.published_at<($3::date::timestamp AT TIME ZONE 'Asia/Shanghai')
                ORDER BY p.id LIMIT $4::integer
            ) INSERT INTO conversations(id,account_id,title,kind,work_snapshot,next_seq,created_at,updated_at)
                SELECT $1||'conversation_'||n,p.account_id,'【演示】七日看板体验',p.kind,
                    jsonb_build_object('publication_id',p.id),3,
                    ($3::date::timestamp AT TIME ZONE 'Asia/Shanghai')+interval '1 second',
                    ($3::date::timestamp AT TIME ZONE 'Asia/Shanghai')+interval '1 second'
                FROM eligible p ON CONFLICT DO NOTHING RETURNING id`, [dayPrefix, tenant, day, works[index]]);
            added.conversations += conversations.rows.length;
            const messages = await tx.query(`INSERT INTO messages(id,conversation_id,seq,role,content,created_at)
                SELECT c.id||'_message_'||n,c.id,n,CASE WHEN n=1 THEN 'user' ELSE 'assistant' END,
                    CASE WHEN n=1 THEN '【演示】一起继续这个故事吧。' ELSE '【演示】新的冒险从这里开始。' END,c.created_at
                FROM conversations c JOIN accounts a ON a.id=c.account_id CROSS JOIN generate_series(1,2) n
                WHERE a.tenant_id=$2 AND starts_with(c.id,$1||'conversation_')
                ON CONFLICT DO NOTHING RETURNING id`, [dayPrefix, tenant]);
            added.messages += messages.rows.length;
        }
        if (affected.size) {
            // The lifetime read is derived from exactly the same persisted day facts.
            await tx.query(`INSERT INTO account_activity(account_id,total_ms,last_active_at,accounted_until)
                SELECT d.account_id,sum(d.active_ms),least(now(),max(d.day)::timestamp AT TIME ZONE 'Asia/Shanghai'+interval '12 hours'),
                    least(now(),max(d.day)::timestamp AT TIME ZONE 'Asia/Shanghai'+interval '12 hours')
                FROM account_activity_days d JOIN accounts a ON a.id=d.account_id
                WHERE a.tenant_id=$1 AND d.account_id=ANY($2::text[]) GROUP BY d.account_id
                ON CONFLICT (account_id) DO UPDATE SET total_ms=EXCLUDED.total_ms,
                    last_active_at=greatest(account_activity.last_active_at,EXCLUDED.last_active_at),
                    accounted_until=greatest(account_activity.accounted_until,EXCLUDED.accounted_until)`, [tenant, [...affected]]);
        }
        if (Object.values(added).some(Boolean)) {
            // The local global overview includes this fixture tenant as well.
            // Preserve other global views and every other tenant's caches.
            await tx.query(`UPDATE dashboard_read_snapshots SET payload=NULL,refreshed_at=NULL
                WHERE spec->>'scope'=$1 OR (spec->>'scope' IS NULL AND spec->'query'->>'view'='overview')`, [tenant]);
        }
    });
    console.log(JSON.stringify({ tenant, days, added }));
    console.log('Demo tenant business facts only; existing records are preserved and a same-day rerun inserts zero rows.');
} finally {
    await db.close();
}
