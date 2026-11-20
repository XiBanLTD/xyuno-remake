import type { Database } from '../data/database.js';
import { PgDashboardSnapshots } from '../data/repositories/dashboard-snapshots.js';
import { PgDashboardRepository } from '../data/repositories/product-dashboard.js';
import { refreshDashboardSnapshot } from '../business/product/dashboard-snapshots.js';

export async function refreshDueDashboards(db: Database, stopping = () => false) {
    const due = await db.transaction(client => new PgDashboardSnapshots(client).dueSpecs());
    for (const spec of due) {
        if (stopping()) break;
        try {
            await db.transaction(client => refreshDashboardSnapshot(new PgDashboardRepository(client), new PgDashboardSnapshots(client), spec));
        } catch (error) {
            // One bad view must not stop unrelated tenants from receiving updates.
            console.error('Dashboard snapshot refresh failed', error instanceof Error ? error.name : 'unknown error');
        }
    }
}

export function startDashboardRefresh(db: Database) {
    let current: Promise<void> | undefined;
    let stopped = false;
    const tick = () => {
        if (current || stopped) return;
        current = refreshDueDashboards(db, () => stopped)
            .catch(error => console.error('Dashboard refresh scan failed', error instanceof Error ? error.name : 'unknown error'))
            .finally(() => { current = undefined; });
    };
    const timer = setInterval(tick, 5_000);
    tick();
    return async () => {
        stopped = true;
        clearInterval(timer);
        await current;
    };
}
