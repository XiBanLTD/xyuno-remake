import type { Principal } from '../ports/bootstrap.js';
import type { ApplicationSkRepository } from '../ports/application-sk.js';
import { applicationConfigurations } from './application-sk-runtime.js';
import { ManagementFailure } from './errors.js';

/** Shared access projection; reading accounts/apps/devices never needs SK decryption. */
export async function readApplicationAccess(repository: ApplicationSkRepository, actor: Principal) {
    if (!['superadmin', 'dealer'].includes(actor.role)) throw new ManagementFailure('forbidden', '设备不能调用管理接口。');
    return repository.read(async db => {
        const dealer = actor.role === 'superadmin' ? undefined : actor.id;
        // Per-row lookups are fetched once per kind for the whole listing instead of once per row.
        const apps = await db.listApps(dealer), appIds = apps.map(app => app.id);
        const appRoutes = await db.routesByApp(appIds, false), voiceRoutes = await db.routesByApp(appIds, true), deviceCounts = await db.deviceCounts(appIds);
        const applications = apps.map(app => {
            const config = JSON.parse(app.config), routes = (appRoutes.get(app.id) ?? []).map(({ app_id, ...route }) => route);
            return { ...app, config, device_count: deviceCounts.get(app.id) ?? 0, routes,
                configurations: applicationConfigurations(app.id, config, routes, voiceRoutes.get(app.id) ?? []) };
        });
        const deviceRows = await db.listDevices(dealer), deviceKeys = await db.keysByOwner(deviceRows.map(device => device.id), true);
        const devices = deviceRows.map(device => {
            const { deleted, ...row } = device;
            return { ...row, concurrency: 1, overrides: JSON.parse(device.overrides), keys: deviceKeys.get(device.id) ?? [] };
        });
        const accountRows = await db.listAccounts(dealer), accountIds = accountRows.map(account => account.id as string);
        const plans = await db.plans(accountIds), accountKeys = await db.keysByOwner(accountIds, false);
        const accounts = accountRows.map(account => ({ ...account, plan: plans.get(account.id as string) ?? null, keys: accountKeys.get(account.id as string) ?? [] }));
        return { accounts, applications, devices };
    });
}
