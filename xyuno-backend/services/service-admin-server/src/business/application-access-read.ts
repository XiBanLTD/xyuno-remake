import type { Principal } from '../ports/bootstrap.js';
import type { ApplicationSkRepository } from '../ports/application-sk.js';
import { applicationConfigurations } from './application-sk-runtime.js';
import { ManagementFailure } from './errors.js';

/** Shared access projection; reading accounts/apps/devices never needs SK decryption. */
export async function readApplicationAccess(repository: ApplicationSkRepository, actor: Principal) {
    if (!['superadmin', 'dealer'].includes(actor.role)) throw new ManagementFailure('forbidden', '设备不能调用管理接口。');
    return repository.read(async db => {
        const dealer = actor.role === 'superadmin' ? undefined : actor.id;
        const applications = [], devices = [], accounts = [];
        for (const app of await db.listApps(dealer)) {
            const config = JSON.parse(app.config), routes = (await db.routes(app.id, false)).map(({ app_id, ...route }) => route);
            applications.push({ ...app, config, device_count: await db.deviceCount(app.id), routes,
                configurations: applicationConfigurations(app.id, config, routes, await db.routes(app.id, true)) });
        }
        for (const device of await db.listDevices(dealer)) {
            const { deleted, ...row } = device;
            devices.push({ ...row, concurrency: 1, overrides: JSON.parse(device.overrides), keys: await db.listKeys(device.id, true) });
        }
        for (const account of await db.listAccounts(dealer)) {
            const plan = await db.plan(account.id);
            accounts.push({ ...account, plan: plan ?? null, keys: await db.listKeys(account.id as string, false) });
        }
        return { accounts, applications, devices };
    });
}
