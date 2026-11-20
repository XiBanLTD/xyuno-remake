import { createBusinessApi } from './application.js';
import { serviceConfig } from './config.js';
import { assetStorageFromConfig } from './asset-storage.js';

export async function backgroundMain(role: 'worker' | 'migration') {
    const config = serviceConfig(process.env.CLIENT_DATABASE_URL ? {...process.env, WEBAPP2_DATABASE_URL:process.env.CLIENT_DATABASE_URL} : process.env);
    const application = createBusinessApi({ ...config, schema: process.env.XINYUZHOU_SCHEMA || 'webapp2',
        role, assetStorage: role === 'worker' ? assetStorageFromConfig({ allowLegacyFiles: false }) : null });
    const shutdown = () => { void application.close().catch(() => { process.exitCode = 1; }); };
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, shutdown);
    try {
        await application.ready;
        if (role === 'migration') await application.close();
    } catch {
        await application.close().catch(() => { });
        process.exitCode = 1;
        console.error(`${role} initialization failed`);
    } finally {
        if (role === 'migration' || process.exitCode) {
            for (const signal of ['SIGINT', 'SIGTERM'] as const) process.off(signal, shutdown);
        }
    }
}
