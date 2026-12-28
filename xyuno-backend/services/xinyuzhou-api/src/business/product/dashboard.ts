import type { DashboardSpec } from '../ports/dashboard-snapshots.js';
import { id } from './values.js';
import { requireValue, text } from '../rules.js';
import type { DashboardRepository, DashboardActor, DashboardQuery, DashboardRange, DashboardFilters, WorkMetricRow, WorkSource, WorkTrend, WeightAudit, UsageEvent } from '../ports/product-dashboard.js';
export const DASHBOARD_FEATURES = [
    ['session_progress', '会话进度'],
    ['session_memory', '会话记忆'],
    ['session_save', '会话存档'],
    ['identity_mask', '身份面具'],
    ['speaker_click', '声音小喇叭'],
    ['conversation_turn', '对话轮次'],
    ['regenerate', '重新生成'],
    ['background_setting', '会话背景'],
    ['inner_os', '内心 OS'],
    ['work_view', '作品查看'],
    ['work_like', '作品点赞'],
    ['work_collection', '作品收藏'],
    ['work_share', '作品分享'],
];
const featureNames: Record<string, string> = Object.fromEntries(DASHBOARD_FEATURES);
// Only explicit product rules belong in the business dashboard.
const businessFailureNames: Record<string, string> = {
    insufficient_balance: '可用积分不足',
    work_unavailable: '角色暂时无法对话',
    youth_restricted: '内容受青少年模式限制',
    save_limit_reached: '会话存档数量已达上限',
    author_background_locked: '作者已锁定会话背景',
    character_card_too_large: '角色卡内容超出字数限制',
    share_too_large: '分享内容过长',
    candidate_stale: '候选回复已失效',
    conversation_busy: '当前会话正在生成或整理',
    work_preview_changed: '作品设定已更新',
    cast_unavailable: '角色未开放参演',
    chapter_mapping_required: '当前章节需要重新选择',
};
const businessFailureCodes = Object.keys(businessFailureNames);
const nameFailures = <T extends {error_code: string}>(items: T[]) =>
    items.map(item => ({ ...item, label: businessFailureNames[item.error_code] }));
type HeatedWork = WorkMetricRow & {
    heat: number;
    multiplier: number;
};
type HeatRank = { id: string; name: string; heat: number; work_count: number };
function relatedRankings(works: HeatedWork[]) {
    const authors = new Map<string, HeatRank>();
    const genres = new Map<string, HeatRank>();
    function add(group: Map<string, HeatRank>, id: string, name: string, heat: number) {
        const entry = group.get(id);
        if (entry) {
            entry.heat += heat;
            entry.work_count++;
        } else {
            group.set(id, { id, name, heat, work_count: 1 });
        }
    }
    for (const work of works) {
        add(authors, work.author_id, work.author_label, work.heat);
        for (const category of work.categories) add(genres, category, category, work.heat);
    }
    const top = (group: Map<string, HeatRank>) => [...group.values()].sort((a, b) =>
        b.heat - a.heat || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(0, 10);
    return { authors_top: top(authors), genres_top: top(genres) };
}
const sourceNames = new Set(['conversation', 'discovery', 'studio', 'library', 'profile', 'system', 'unknown']);
const featureNamesSet = new Set(Object.keys(featureNames));
export async function recordUsage(repository: DashboardRepository, event: UsageEvent | undefined) {
    if (!event?.feature || !featureNamesSet.has(event.feature))
        return;
    const duration = Math.max(0, Math.min(300000, Math.round(Number(event.duration_ms) || 0)));
    const result = typeof event.result === 'string' && ['success', 'failure', 'cancelled'].includes(event.result) ? event.result : 'success';
    const source = typeof event.source === 'string' && sourceNames.has(event.source) ? event.source : 'unknown';
    const errorCode = typeof event.error_code === 'string' ? event.error_code.slice(0, 120) : '';
    const account = event.account || {};
    try {
        await repository.recordUsage([id('usage'), account.id || null, account.tenant_id || null, event.feature, source, result, duration, errorCode, event.publication_id || null]);
    }
    catch {
        // Telemetry must never change the business response or make a request fail.
    }
}
/** Version of the heat formula; bump when weights, decay or normalization change. */
export const HEAT_VERSION = 1;
const WORK_LIST_LIMIT = 500;
const WEIGHT_AUDIT_LIMIT = 100;
const MAX_CUSTOM_DAYS = 92, DAY_MS = 86400000, DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const shanghaiDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayText = (date: Date) => shanghaiDay.format(date);
/** Start of the current Shanghai natural day. */
const shanghaiToday = (now = new Date()) => new Date(dayText(now) + 'T00:00:00+08:00');
export function dashboardRange(query: DashboardQuery): DashboardRange {
    const value = query['range'] || '24h';
    const now = Date.now();
    if (['24h', '3d', '7d', '15d', '30d', '90d'].includes(value)) {
        const hours = new Map([['24h', 24], ['3d', 72], ['7d', 168], ['15d', 360], ['30d', 720], ['90d', 2160]]).get(value)!;
        return { value, from: new Date(now - hours * 3600000), to: new Date(now) };
    }
    requireValue(value === 'custom', 'invalid_range', '时间范围无效。');
    const fromText = query['from'] || '', toText = query['to'] || '';
    // Dates are Shanghai natural days with an inclusive end; instants (older links, comparison windows) stay as given.
    const days = DAY_ONLY.test(fromText) && DAY_ONLY.test(toText);
    const from = new Date(days ? fromText + 'T00:00:00+08:00' : fromText);
    const to = new Date(days ? toText + 'T00:00:00+08:00' : toText);
    if (days) to.setTime(to.getTime() + DAY_MS);
    requireValue(Number.isFinite(from.getTime()) && Number.isFinite(to.getTime()) && to > from && (!days || dayText(from) === fromText && dayText(new Date(+to - DAY_MS)) === toText),
        'invalid_range', '自定义时间范围无效。');
    requireValue(to.getTime() - from.getTime() <= MAX_CUSTOM_DAYS * DAY_MS, 'range_too_large', '自定义时间范围最多' + MAX_CUSTOM_DAYS + '天。');
    return { value, from, to };
}
function dashboardFilters(query: DashboardQuery, scope: string | null): DashboardFilters {
    const tenant = query['tenant_id'] || '';
    const result: DashboardFilters = { scope };
    if (scope === null && tenant)
        result.tenant = text(tenant, 'tenant_id', 120, true);
    const kind = query['kind'] || '';
    if (kind)
        result.kind = ['character', 'story'].includes(kind) ? kind : text(kind, '作品类型', 40, true);
    const moderation = query['moderation_status'] || '';
    if (moderation)
        result.moderation = text(moderation, '审核状态', 40, true);
    const tag = query['tag'] || '';
    if (tag)
        result.tag = text(tag, '标签', 80, true);
    const author = query['author'] || '';
    if (author)
        result.author = text(author, '作者', 200, true);
    const workName = query['push_q'] || '';
    if (workName)
        result.workName = text(workName, '作品名称', 200, true);
    return result;
}
function tableRange(rangeValue: string) {
    if (rangeValue === '24h')
        return 'hour';
    if (rangeValue === '7d')
        return 'day';
    if (rangeValue === '30d')
        return 'day';
    return 'week';
}
async function onlineSeries(repository: DashboardRepository, scope: string | null, r: DashboardRange, minutes: number | null = null) {
    const from = minutes ? new Date(Math.max(+r.from, +r.to - minutes * 60000)) : r.from;
    return (await repository.onlineSeries([scope, from, r.to])).rows;
}
async function workRows(repository: DashboardRepository, scope: string | null, r: DashboardRange, query: DashboardQuery) {
    const f = dashboardFilters(query, scope);
    const status = query['moderation_status'] || 'approved';
    // Heat ranks every work in the filtered range, not a candidate subset (heat_version 1).
    const rows = (await repository.workRows(f, status, r.from, r.to)).rows;
    const keys = ['conversation_turns', 'likes', 'collections'] as const;
    const sorted = Object.fromEntries(keys.map(key => [key, rows.map(x => Number(x[key] || 0)).sort((a, b) => a - b)])) as Record<typeof keys[number], number[]>;
    const normalize = (key: typeof keys[number], row: WorkMetricRow) => {
        const values = sorted[key];
        if (values.length <= 1)
            return values.length ? 1 : 0;
        // Share of works whose value does not exceed this one (upper bound by binary search).
        const value = Number(row[key] || 0);
        let low = 0, high = values.length;
        while (low < high) { const mid = (low + high) >> 1; if (values[mid] <= value) low = mid + 1; else high = mid; }
        return low / values.length;
    };
    return rows.map(row => {
        const age = Math.max(0, (Date.now() - new Date(row.published_at || Date.now()).getTime()) / 86400000);
        const decay = Math.pow(0.5, age / 14);
        const heat = Math.round((normalize('conversation_turns', row) * .45 + normalize('likes', row) * .3 + normalize('collections', row) * .25) * 100 * decay * Number(row.multiplier_bps || 10000) / 10000);
        return { ...row, heat, multiplier: Number(row.multiplier_bps || 10000) / 10000 };
    });
}
async function enrichWorkRows(repository: DashboardRepository, rows: HeatedWork[], scope: string | null) {
    if (!rows.length)
        return rows;
    const ids = rows.map(x => x.id);
    const [sources, audits, trends] = await Promise.all([
        repository.workSources([ids, scope]),
        repository.weightAuditsForWorks([ids]),
        repository.workTrends([ids]),
    ]);
    return rows.map(({author_id, author_label, categories, ...row}) => ({ ...row,
        interaction_sources: sources.rows.filter(x => x.publication_id === row.id),
        weight_audits: audits.rows.filter(x => x.publication_id === row.id).slice(0, 3),
        trend_7d: trends.rows.filter(x => x.publication_id === row.id),
    }));
}
async function overview(repository: DashboardRepository, scope: string | null, r: DashboardRange, query: DashboardQuery) {
    const online = await onlineSeries(repository, scope, r);
    // Under 24h, user metrics cover today (Shanghai natural day) rather than a rolling window.
    const userPeriod = r.value === '24h' ? { from: shanghaiToday(new Date(r.to)), to: r.to } : r;
    const [active, users, usage, durations, features, works, funnel, alerts, retention, cards, daily] = await Promise.all([
        repository.onlineAggregates([scope, r.from, r.to]),
        repository.userAggregates([scope, userPeriod.from, userPeriod.to]),
        repository.usageAggregates([scope, r.from, r.to]),
        repository.durationAggregates([scope, r.from, r.to]),
        repository.topFeatures([scope, r.from, r.to]),
        workRows(repository, scope, r, query),
        repository.funnelAccounts([scope, r.from, r.to]),
        repository.topErrors([scope, r.from, r.to], businessFailureCodes),
        repository.retention([scope, r.from, r.to]),
        repository.cardRows(dashboardFilters(query, scope), r.from, r.to),
        repository.kpiDaily(dashboardFilters(query, scope), r.from, r.to),
    ]);
    const a = active.rows[0] || {}, u = users.rows[0] || {}, q = usage.rows[0] || {}, d = durations.rows[0] || {}, fn = funnel.rows[0] || {}, rt = retention.rows[0] || {};
    const topWorks = await enrichWorkRows(repository, [...works].sort((x, y) => y.heat - x.heat || x.id.localeCompare(y.id)).slice(0, 10), scope);
    return {
        range: r.value, refreshed_at: new Date().toISOString(), freshness: 'near_realtime', heat_version: HEAT_VERSION,
        period: { from: r.from.toISOString(), to: r.to.toISOString() },
        user_period: { from: userPeriod.from.toISOString(), to: userPeriod.to.toISOString(), today: r.value === '24h' },
        kpi_samples: { d1_retention: Number(rt.registered || 0), api_success_rate: Number(q.calls || 0) },
        kpi_daily: daily.rows,
        kpi_daily_version: 1,
        kpis: { feature_calls: Number(q.calls || 0), online: online.at(-1)?.logged_in_count || 0, online_peak: Number(a.online_peak || 0), average_online_minutes: Number(d.total_ms || 0) / 60000, dau: Number(u.dau || 0), new_users: Number(u.new_users || 0), d1_retention: Number(rt.registered || 0) ? Number(rt.retained || 0) / Number(rt.registered) : 0, active_works: works.filter(x => x.conversation_turns > 0).length, api_success_rate: q.calls ? Number(q.successes || 0) / Number(q.calls) : 1 },
        online_series: online, duration_buckets: [{ label: '0–1分钟', value: Number(d.zero_one || 0) }, { label: '1–5分钟', value: Number(d.one_five || 0) }, { label: '5–15分钟', value: Number(d.five_fifteen || 0) }, { label: '15分钟以上', value: Number(d.over_fifteen || 0) }],
        feature_top: features.rows.map(x => ({ ...x, label: featureNames[x.feature] || x.feature })), works_top: topWorks,
        ...relatedRankings(works),
        cards_top: [...cards.rows].sort((a,b)=>b.views-a.views || a.id.localeCompare(b.id)).slice(0,10),
        cards_top_by_usage: [...cards.rows].sort((a,b)=>b.uses-a.uses || a.id.localeCompare(b.id)).slice(0,10),
        card_metrics_version: 1,
        card_metrics: {views: '所选周期内成功记录的角色卡浏览事件次数，不去重；未采集的历史浏览不回填。', uses: '所选周期内已保存且仍有效的用户对话消息数，每条计一次；按发布角色归属统计。'},
        funnel: [{ label: '注册', value: Number(fn.registered || 0) }, { label: '活跃', value: Number(fn.active || 0) }, { label: '开始会话', value: Number((await repository.startedConversations([scope, r.from, r.to])).rows[0]?.n || 0) }, { label: '完成对话', value: Number((await repository.finishedConversations([scope, r.from, r.to])).rows[0]?.n || 0) }],
        alerts: nameFailures(alerts.rows),
    };
}
async function realtime(repository: DashboardRepository, scope: string | null, r: DashboardRange) {
    const [series, statuses, latency, failures] = await Promise.all([
        onlineSeries(repository, scope, r, 60),
        repository.taskStatuses([scope, r.from, r.to]),
        repository.latencies([scope, r.from, r.to]),
        repository.errors([scope, r.from, r.to], businessFailureCodes),
    ]);
    const latest = series.at(-1) || { logged_in_count: 0, guest_count: 0, active_sessions: 0, running_tasks: 0, voice_playing: 0 };
    return { range: r.value, period: {from:r.from.toISOString(),to:r.to.toISOString()}, refreshed_at: new Date().toISOString(), online: latest, series, task_status: statuses.rows, latency: latency.rows.map(x => ({ ...x, label: featureNames[x.feature] || x.feature })), errors: nameFailures(failures.rows) };
}
async function features(repository: DashboardRepository, scope: string | null, r: DashboardRange) {
    const [stats, trends, heat, errors] = await Promise.all([
        repository.featureStats([scope, r.from, r.to]),
        repository.featureTrends([scope, r.from, r.to], tableRange(r.value)),
        repository.featureHeat([scope, r.from, r.to]),
        repository.featureErrors([scope, r.from, r.to], businessFailureCodes),
    ]);
    return { range: r.value, period: {from:r.from.toISOString(),to:r.to.toISOString()}, refreshed_at: new Date().toISOString(), features: stats.rows.map(x => ({ ...x, label: featureNames[x.feature] || x.feature, success_rate: x.calls ? Number(x.successes) / Number(x.calls) : 1, failure_reasons: nameFailures(errors.rows.filter(e => e.feature === x.feature).slice(0, 5)) })), trends: trends.rows, heatmap: heat.rows };
}
async function users(repository: DashboardRepository, scope: string | null, r: DashboardRange) {
    const [daily, wau, mau, sources, cohorts, segments] = await Promise.all([
        repository.activitySeries([scope, r.from, r.to], 'dau', 0),
        repository.activitySeries([scope, r.from, r.to], 'wau', 6),
        repository.activitySeries([scope, r.from, r.to], 'mau', 29),
        repository.registrationSources([scope, r.from, r.to]),
        repository.cohorts([scope, r.from, r.to]),
        repository.segments([scope]),
    ]);
    const last = daily.rows.at(-1)?.dau || 0;
    const lastW = wau.rows.at(-1)?.wau || 0;
    const lastM = mau.rows.at(-1)?.mau || 0;
    return { range: r.value, refreshed_at: new Date().toISOString(), dau: daily.rows, wau: wau.rows, mau: mau.rows,
        stickiness: lastM ? Number(last) / Number(lastM) : 0, sources: sources.rows,
        cohorts: cohorts.rows.map(x => ({ ...x, ...Object.fromEntries([1, 3, 7, 14, 30].map(day => ['d' + day + '_rate', Date.now() < Date.parse(x.cohort + 'T00:00:00+08:00') + (day + 1) * 86400000 ? null : x.registered ? Number(x['d' + day]) / Number(x.registered) : null])) })),
        segments: segments.rows, wau_latest: lastW, mau_latest: lastM };
}
export function dashboardSpec(actor: DashboardActor, tenant: string | null, input: DashboardQuery) {
    requireValue(actor.role === 'superadmin' || (tenant && (!input.tenant_id || input.tenant_id === tenant)), 'permission_denied', '只能查看当前租户的数据。', 'forbidden');
    const scope = actor.role === 'superadmin' && input.tenant_id ? text(input.tenant_id, 'tenant_id', 120, true) : tenant;
    const window = dashboardRange(input);
    const view = input.view || 'overview';
    requireValue(['overview', 'realtime', 'features', 'users', 'works', 'push', 'failures'].includes(view), 'invalid_view', '数据看板页面不存在。', 'missing');
    const query: DashboardQuery = { view, range: window.value };
    if (window.value === 'custom') {
        query.from = window.from.toISOString();
        query.to = window.to.toISOString();
    }
    if (['overview', 'works', 'push'].includes(view)) {
        dashboardFilters(input, scope);
        for (const key of ['kind', 'moderation_status', 'tag', 'author', 'push_q']) {
            if (input[key]) query[key] = input[key];
        }
    }
    if (view === 'push' && input.push_limit) {
        const limit = Number(input.push_limit);
        requireValue(Number.isInteger(limit) && limit >= 1 && limit <= 100, 'invalid_pagination', '每页条数应为 1 至 100。');
        query.push_limit = String(limit);
    }
    if (view === 'push' && input.sort) {
        requireValue(/^(name|published_at|conversation_turns|likes|collections|heat|multiplier):(asc|desc)$/.test(input.sort),
            'invalid_sort', '推流排序字段或方向无效。');
        query.sort = input.sort;
    }
    // Q13/D3 (PG15): like failure_page, an empty push_page is 1; otherwise a decimal integer from 1 to 100000, anything else is 400 instead of being corrected.
    if (view === 'push' && input.push_page) {
        requireValue(/^\d{1,6}$/.test(input.push_page) && Number(input.push_page) >= 1 && Number(input.push_page) <= 100000, 'invalid_pagination', '分页参数无效。');
        query.push_page = input.push_page;
    }
    if (view === 'failures') {
        requireValue(businessFailureCodes.includes(input.error_code || ''), 'invalid_error_code', '业务异常错误码无效。');
        query.error_code = input.error_code;
        if (input.feature) query.feature = text(input.feature, 'feature', 120, true);
        for (const [key, fallback, max] of [['failure_page', 1, 100000], ['failure_limit', 10, 100]] as const) {
            const value = Number(input[key] || fallback);
            requireValue(Number.isInteger(value) && value >= 1 && value <= max, 'invalid_pagination', '分页参数无效。');
            query[key] = String(value);
        }
    }
    return {scope, query};
}

export async function dashboardRead(repository: DashboardRepository, { actor, query, tenant }: {
    actor: DashboardActor; query: DashboardQuery; tenant: string | null;
}) {
    return calculateDashboard(repository, dashboardSpec(actor, tenant, query));
}

export async function calculateDashboard(repository: DashboardRepository, {scope, query}: DashboardSpec) {
    const r = dashboardRange(query);
    const view = query.view;
    if (view === 'failures') {
        const page = Number(query.failure_page), pageSize = Number(query.failure_limit);
        return {range: r.value, period: {from: r.from.toISOString(), to: r.to.toISOString()}, error_code: query.error_code,
            page, page_size: pageSize, ...(await repository.failureDetails([scope, r.from, r.to], query.error_code!, query.feature || null, pageSize, (page - 1) * pageSize))};
    }
    if (view === 'overview')
        return overview(repository, scope, r, query);
    if (view === 'realtime')
        return realtime(repository, scope, r);
    if (view === 'features')
        return features(repository, scope, r);
    if (view === 'users')
        return users(repository, scope, r);
    if (view === 'works' || view === 'push') {
        const rows = await workRows(repository, scope, r, query);
        if (view === 'push') {
            // The latest 100 adjustments; one more is read to tell whether older ones exist (PG14).
            const recent = (await repository.recentWeightAudits([scope, WEIGHT_AUDIT_LIMIT + 1])).rows;
            const audits = recent.slice(0, WEIGHT_AUDIT_LIMIT);
            const [field,direction] = (query.sort || 'heat:desc').split(':') as ['name'|'published_at'|'heat'|'conversation_turns'|'likes'|'collections'|'multiplier','asc'|'desc'];
            const sorted = rows.sort((a,b) => {
                if (!query.sort) return b.heat - a.heat;
                const x = a[field], y = b[field];
                if (x == null || y == null) return Number(x == null) - Number(y == null) || a.id.localeCompare(b.id);
                const comparison = field === 'name' ? String(x).localeCompare(String(y),'zh-CN',{numeric:true})
                    : field === 'published_at' ? +new Date(a.published_at!) - +new Date(b.published_at!) : Number(x) - Number(y);
                return comparison * (direction === 'asc' ? 1 : -1) || a.id.localeCompare(b.id);
            });
            const page = Math.max(1, Math.min(100000, Number.parseInt(query['push_page'] || '1', 10) || 1));
            const pageSize = Number(query.push_limit || 10);
            const start = (page - 1) * pageSize;
            const pageRows = await enrichWorkRows(repository, sorted.slice(start, start + pageSize), scope);
            return { range: r.value, refreshed_at: new Date().toISOString(), heat_version: HEAT_VERSION, works: pageRows, push_page: page, push_page_size: pageSize, push_total: sorted.length, push_has_more: start + pageSize < sorted.length, can_write: true, audits, audits_has_more: recent.length > WEIGHT_AUDIT_LIMIT };
        }
        // The list keeps its previous size bound, now taken from the top of the global ranking.
        const top = rows.sort((a, b) => b.heat - a.heat || a.id.localeCompare(b.id)).slice(0, WORK_LIST_LIMIT);
        return { range: r.value, refreshed_at: new Date().toISOString(), heat_version: HEAT_VERSION, works: await enrichWorkRows(repository, top, scope) };
    }
    requireValue(false, 'invalid_view', '数据看板页面不存在。', 'missing');
}
function writable(actor: DashboardActor) {
    const permissions = new Set([...(Array.isArray(actor.permissions) ? actor.permissions : []), ...(Array.isArray(actor.capabilities) ? actor.capabilities : [])]);
    requireValue(actor.role === 'dealer' || actor.role === 'superadmin' || permissions.has('product.push_weight.write'), 'permission_denied', '当前运营身份没有调节推流权重权限。', 'forbidden');
}
export async function dashboardWrite(repository: DashboardRepository, { actor, tenant, body }: {
    actor: DashboardActor;
    tenant: string | null;
    body: Record<string, unknown>;
}) {
    writable(actor);
    const ids = Array.isArray(body.publication_ids) ? [...new Set(body.publication_ids)] : [body.publication_id];
    requireValue(ids.length >= 1 && ids.length <= 200 && ids.every(x => typeof x === 'string' && x.length > 0 && x.length <= 120), 'invalid_publications', '一次最多调整200个作品。');
    const action = body.action || 'boost';
    requireValue(typeof action === 'string' && ['boost', 'revoke'].includes(action), 'invalid_action', '权重操作无效。');
    const reason = text(body.reason, 'reason', 2000, true).trim();
    requireValue(reason.length > 0, 'reason_required', '请填写调整理由。');
    const multiplier = action === 'revoke' ? 10000 : Number(body.multiplier_bps);
    requireValue((action === 'revoke' ? [10000] : [15000, 20000, 25000, 30000]).includes(multiplier), 'invalid_multiplier', '倍率只能是1.5、2.0、2.5或3.0。');
    let expiresAt = null;
    if (action === 'boost') {
        const expiry = body.expires_in || 'permanent';
        requireValue(typeof expiry === 'string' && ['7d', '30d', 'permanent'].includes(expiry), 'invalid_expiry', '有效期只能是7日、30日或永久。');
        if (expiry !== 'permanent')
            expiresAt = new Date(Date.now() + (expiry === '7d' ? 7 : 30) * 86400000);
    }
    const result = [];
    for (const publicationId of ids) {
        const publication = (await repository.lockPublication([publicationId, tenant])).rows[0];
        requireValue(publication, 'not_found', '作品不存在或不在当前运营范围内。', 'missing');
        const recent = (await repository.recentBoost([publicationId])).rows.length;
        requireValue(!recent || action === 'revoke', 'weight_cooldown', '同一作品加精后24小时内不能再次加精。', 'conflict');
        const old = (await repository.lockWeight([publicationId])).rows[0]?.multiplier_bps || 10000;
        await repository.saveWeight([publicationId, publication.tenant_id || tenant || '*', multiplier, expiresAt, reason, actor.id]);
        await repository.auditWeight([id('weight'), actor.id, publication.tenant_id || tenant || '*', publicationId, action, old, multiplier, reason]);
        result.push({ publication_id: publicationId, old_multiplier_bps: old, new_multiplier_bps: multiplier, expires_at: expiresAt });
    }
    return { items: result };
}
