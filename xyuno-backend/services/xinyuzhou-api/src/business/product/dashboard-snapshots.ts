import type { DashboardActor, DashboardQuery, DashboardRepository } from '../ports/product-dashboard.js';
import type { DashboardPayload, DashboardSnapshots, DashboardSpec } from '../ports/dashboard-snapshots.js';
import { requireValue } from '../rules.js';
import { calculateDashboard, dashboardSpec } from './dashboard.js';

async function buildSnapshot(repository: DashboardRepository, store: DashboardSnapshots, spec: DashboardSpec) {
    const data = await calculateDashboard(repository, spec);
    const payload: DashboardPayload = { ...data, freshness: 'scheduled' };
    if ('kpis' in data) {
        const end = Date.parse(data.period.from) - 1;
        const start = end - (Date.parse(data.period.to) - Date.parse(data.period.from));
        const previous = await calculateDashboard(repository, { ...spec, query: {
            ...spec.query, range: 'custom', from: new Date(start).toISOString(), to: new Date(end).toISOString(),
        } });
        if ('kpis' in previous) payload.previous_period = {
            kpis: previous.kpis, kpi_samples: previous.kpi_samples,
            online_series: previous.online_series.slice(-1), duration_buckets: previous.duration_buckets,
        };
    }
    payload.refreshed_at = new Date().toISOString();
    await store.save(spec, payload);
    return payload;
}

export async function readDashboardSnapshot(repository: DashboardRepository, store: DashboardSnapshots,
    actor: DashboardActor, tenant: string | null, query: DashboardQuery) {
    const spec = dashboardSpec(actor, tenant, query);
    // The weight editor must read the latest committed state after an operator action.
    if (spec.query.view === 'push') return calculateDashboard(repository, spec);
    const hasCurrentShape = (payload: DashboardPayload | null): payload is DashboardPayload =>
        payload !== null && (spec.query.view !== 'overview' || ('authors_top' in payload && 'genres_top' in payload));
    let payload = await store.read(spec);
    if (!hasCurrentShape(payload)) {
        payload = await store.lockCold(spec);
        if (!hasCurrentShape(payload)) payload = await buildSnapshot(repository, store, spec);
    }
    const {interval_minutes} = await store.settings();
    return {...payload, refresh_interval_minutes: interval_minutes};
}

export async function refreshDashboardSnapshot(repository: DashboardRepository, store: DashboardSnapshots, spec: DashboardSpec) {
    if (await store.claimDue(spec)) await buildSnapshot(repository, store, spec);
}

export async function changeDashboardSettings(store: DashboardSnapshots, actor: DashboardActor, body: Record<string, unknown>) {
    requireValue(actor.role === 'superadmin', 'permission_denied', '只有超级管理员可以修改看板更新间隔。', 'forbidden');
    const minutes = body.interval_minutes, revision = body.revision;
    requireValue(typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440,
        'invalid_interval', '更新间隔须为 1 至 1440 分钟的整数。');
    requireValue(typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0, 'revision_required', '缺少设置版本。');
    const saved = await store.changeSettings(minutes, revision);
    requireValue(saved, 'revision_conflict', '数据更新设置已变更，请重新读取。', 'conflict');
    return saved;
}
