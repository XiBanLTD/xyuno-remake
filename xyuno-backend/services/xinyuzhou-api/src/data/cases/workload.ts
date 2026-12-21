// Crew workload derives everything from work_orders.history, the same audit trail the personal workbench reads.
// Day boundaries and the ownership interval rule are kept identical to PgWorkflowStore.workbench so a person's
// row here matches that person's own workbench numbers.
import { ACTIVE_GAP_MINUTES, ACTIVE_TAIL_MINUTES } from '../../business/ports/workflows.js';
export interface WorkloadFragments {ordersFrom:string;scopeFilter:string;currentRound:string;insufficient:string;titleColumn:string}
const zone = "'Asia/Shanghai'";
const handledKinds = "('check','check_issue','check_resolved','decide')";
const actionKinds = "('claim','check','check_issue','check_resolved','decide')";
const handoverKinds = "('received','configured','claim','assign')";
// $1 tenant, $2 viewer (always null for managers), $3 from, $4 to, $5 source ('' for all)
const base = (f: WorkloadFragments) => `
    win AS (
        SELECT ($3::date)::timestamp AT TIME ZONE ${zone} AS lo, (($4::date)+1)::timestamp AT TIME ZONE ${zone} AS hi
    ), days AS (
        SELECT $3::date + n AS date, ($3::date + n)::timestamp AT TIME ZONE ${zone} AS day_lo,
            ($3::date + n + 1)::timestamp AT TIME ZONE ${zone} AS day_hi
        FROM generate_series(0, $4::date - $3::date) AS n
    ), visible AS (
        SELECT o.id, o.source, o.assignee, o.state, o.history, (${f.currentRound}) AS current_round,
            (${f.insufficient}) AS insufficient
        FROM ${f.ordersFrom} WHERE ${f.scopeFilter} AND ($5::text = '' OR o.source = $5::text)
    ), entries AS (
        SELECT v.id AS order_id, v.source, v.insufficient, h.seq, h.e->>'event' AS kind, (h.e->>'at')::timestamptz AS at,
            h.e->>'actor' AS actor, h.e->>'assignee' AS recipient, h.e->>'previous' AS previous, h.e->>'conclusion' AS conclusion
        FROM visible v CROSS JOIN LATERAL jsonb_array_elements(v.history) WITH ORDINALITY h(e, seq)
    ), acts AS (
        SELECT e.*, (e.at AT TIME ZONE ${zone})::date AS date
        FROM entries e, win WHERE e.actor IS NOT NULL AND e.at >= win.lo AND e.at < win.hi
    )`;
export const workloadSql = (f: WorkloadFragments) => `WITH ${base(f)},
    handled_day AS MATERIALIZED (
        SELECT actor, date, count(DISTINCT order_id) FILTER (WHERE kind IN ${handledKinds})::int AS handled,
            count(DISTINCT order_id) FILTER (WHERE kind = 'decide')::int AS decided
        FROM acts GROUP BY actor, date
    ), per_actor AS (
        SELECT actor AS person,
            ${['approved', 'rejected', 'upheld', 'dismissed'].map(c =>
                `count(DISTINCT order_id) FILTER (WHERE kind = 'decide' AND conclusion = '${c}')::int AS ${c}`).join(',')},
            count(*) FILTER (WHERE kind = 'check_issue')::int AS issues
        FROM acts GROUP BY actor
    ), transfers AS (
        SELECT person, count(*) FILTER (WHERE dir = 'in')::int AS tin, count(*) FILTER (WHERE dir = 'out')::int AS tout FROM (
            SELECT recipient AS person, 'in' AS dir FROM acts WHERE kind = 'assign' AND recipient IS NOT NULL AND previous IS DISTINCT FROM recipient
            UNION ALL
            SELECT previous, 'out' FROM acts WHERE kind = 'assign' AND previous IS NOT NULL AND recipient IS DISTINCT FROM previous
        ) t GROUP BY person
    ), own AS (
        SELECT order_id, at, lead(at) OVER (PARTITION BY order_id ORDER BY at, seq) AS next_at,
            (kind IN ${handoverKinds} AND recipient IS NOT NULL) AS taken, recipient
        FROM entries WHERE NOT insufficient AND kind IN ('received','configured','claim','assign','decide','superseded','completed')
    ), hold_day AS MATERIALIZED (
        -- Read once per person by the daily rows below; materialize so the window runs once.
        SELECT o.recipient AS person, d.date, count(*)::int AS n FROM own o
        JOIN days d ON o.at < d.day_hi AND (o.next_at IS NULL OR o.next_at >= d.day_hi) WHERE o.taken GROUP BY 1, 2
    ), handovers AS MATERIALIZED (
        -- Handover times per order and recipient; joined by equality instead of a per-row scan of entries.
        SELECT order_id, recipient, at FROM entries WHERE kind IN ${handoverKinds} AND recipient IS NOT NULL
    ), held AS (
        SELECT v.assignee AS person, v.id, h.since
        FROM visible v LEFT JOIN (SELECT order_id, recipient, max(at) AS since FROM handovers GROUP BY 1, 2) h
            ON h.order_id = v.id AND h.recipient = v.assignee
        WHERE v.state = 'assigned' AND v.current_round AND v.assignee IS NOT NULL
    ), hold_now AS (
        SELECT person, count(*)::int AS n, min(since) AS oldest FROM held GROUP BY person
    ), exceptions AS (
        SELECT assignee AS person, count(*)::int AS n FROM visible WHERE state IN ('unknown','failed') AND assignee IS NOT NULL GROUP BY 1
    ), decided_last AS (
        SELECT DISTINCT ON (order_id, actor) order_id, actor, at FROM acts WHERE kind = 'decide' ORDER BY order_id, actor, at DESC
    ), dur AS (
        SELECT d.actor AS person, extract(epoch FROM d.at - max(h.at))::float AS secs FROM decided_last d
        JOIN handovers h ON h.order_id = d.order_id AND h.recipient = d.actor AND h.at <= d.at
        GROUP BY d.order_id, d.actor, d.at
    ), dur_person AS (
        SELECT person, round(percentile_cont(0.5) WITHIN GROUP (ORDER BY secs))::int AS med,
            round(percentile_cont(0.9) WITHIN GROUP (ORDER BY secs))::int AS p90 FROM dur GROUP BY person
    ), marks AS (
        SELECT actor, at, order_id, seq FROM acts WHERE kind IN ${actionKinds}
    ), gaps AS (
        SELECT actor, at, CASE WHEN lag(at) OVER w IS NULL OR at - lag(at) OVER w > interval '${ACTIVE_GAP_MINUTES} minutes' THEN 1 ELSE 0 END AS starts
        FROM marks WINDOW w AS (PARTITION BY actor ORDER BY at, order_id, seq)
    ), grouped AS (
        SELECT actor, at, sum(starts) OVER (PARTITION BY actor ORDER BY at ROWS UNBOUNDED PRECEDING) AS g FROM gaps
    ), sessions AS (
        SELECT actor, g, min(at) AS s, max(at) + interval '${ACTIVE_TAIL_MINUTES} minutes' AS e FROM grouped GROUP BY actor, g
    ), active_day AS MATERIALIZED (
        SELECT s.actor, d.date, sum(extract(epoch FROM least(s.e, d.day_hi) - greatest(s.s, d.day_lo)))::int AS secs
        FROM sessions s JOIN days d ON s.s < d.day_hi AND s.e > d.day_lo GROUP BY 1, 2
    ), reviewers AS (
        SELECT jsonb_array_elements_text(w.published->'reviewers') AS person FROM business_archive.workflows w
        WHERE w.enabled AND w.published IS NOT NULL AND ($1::text IS NULL OR w.tenant_id = $1::text) AND ($5::text = '' OR w.source = $5::text)
    ), people AS (
        SELECT actor AS person FROM acts WHERE kind IN ${actionKinds}
        UNION SELECT person FROM transfers UNION SELECT person FROM hold_now UNION SELECT person FROM reviewers
    )
    SELECT
        coalesce((SELECT jsonb_agg(row ORDER BY row->>'admin_id') FROM (
            SELECT jsonb_build_object(
                'admin_id', p.person,
                'conclusions', jsonb_build_object('approved', coalesce(a.approved, 0), 'rejected', coalesce(a.rejected, 0),
                    'upheld', coalesce(a.upheld, 0), 'dismissed', coalesce(a.dismissed, 0)),
                'check_issues', coalesce(a.issues, 0), 'transferred_in', coalesce(t.tin, 0), 'transferred_out', coalesce(t.tout, 0),
                'holding', coalesce(h.n, 0), 'oldest_holding_since', to_char(h.oldest AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'exception', coalesce(x.n, 0),
                'duration_median_seconds', dp.med, 'duration_p90_seconds', dp.p90,
                'daily', (SELECT jsonb_agg(jsonb_build_object('day', to_char(d.date, 'YYYY-MM-DD'),
                        'handled', coalesce(hd.handled, 0), 'decided', coalesce(hd.decided, 0),
                        'active_seconds', coalesce(ad.secs, 0), 'holding_end', coalesce(hl.n, 0)) ORDER BY d.date)
                    FROM days d
                    LEFT JOIN handled_day hd ON hd.actor = p.person AND hd.date = d.date
                    LEFT JOIN active_day ad ON ad.actor = p.person AND ad.date = d.date
                    LEFT JOIN hold_day hl ON hl.person = p.person AND hl.date = d.date)
            ) AS row
            FROM people p LEFT JOIN per_actor a USING (person) LEFT JOIN transfers t USING (person)
            LEFT JOIN hold_now h USING (person) LEFT JOIN exceptions x USING (person) LEFT JOIN dur_person dp USING (person)
        ) q), '[]'::jsonb) AS people,
        (SELECT round(percentile_cont(0.5) WITHIN GROUP (ORDER BY secs))::int FROM dur) AS duration_median_seconds`;
// $6 admin
export const workloadDetailSql = (f: WorkloadFragments) => ({
    bySource: `WITH ${base(f)}
        SELECT to_char(date, 'YYYY-MM-DD') AS day, source, count(DISTINCT order_id)::int AS handled FROM acts
        WHERE actor = $6::text AND kind IN ${handledKinds} GROUP BY date, source ORDER BY date, source`,
    holding: `SELECT o.id, o.source, ${f.titleColumn} AS display_title,
            (SELECT max((h.e->>'at')::timestamptz) FROM jsonb_array_elements(o.history) h(e)
                WHERE h.e->>'event' IN ${handoverKinds} AND h.e->>'assignee' = o.assignee) AS assigned_at
        FROM ${f.ordersFrom} WHERE ${f.scopeFilter} AND ($5::text = '' OR o.source = $5::text)
            AND o.state = 'assigned' AND o.assignee = $6::text AND ${f.currentRound}
            AND $3::date IS NOT NULL AND $4::date IS NOT NULL
        ORDER BY assigned_at NULLS LAST, o.id LIMIT 20`,
    recent: `WITH ${base(f)}
        SELECT e.order_id, ${f.titleColumn} AS title, e.kind AS event, e.at, e.conclusion
        FROM acts e JOIN ${f.ordersFrom} ON o.id = e.order_id
        WHERE e.actor = $6::text AND e.kind IN ${actionKinds} ORDER BY e.at DESC, e.order_id, e.seq DESC LIMIT 20`,
});
