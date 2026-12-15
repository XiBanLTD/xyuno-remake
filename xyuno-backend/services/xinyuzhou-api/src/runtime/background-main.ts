import {modelPoller} from './model-sync.js';
import { readFileSync } from 'node:fs';
import { createBusinessApi } from './application.js';
import { serviceConfig } from './config.js';
import { assetStorageFromConfig } from './asset-storage.js';

export async function backgroundMain(role: 'worker' | 'migration') {
    const config = serviceConfig(process.env.CLIENT_DATABASE_URL ? {...process.env, WEBAPP2_DATABASE_URL:process.env.CLIENT_DATABASE_URL} : process.env);
    const mode = process.env.CLIENT_WORKER_MODE || 'full';
    if (mode !== 'full' && mode !== 'ingest-only') throw new Error('CLIENT_WORKER_MODE must be full or ingest-only');
    const origin = role === 'worker' ? process.env.CASE_ARCHIVE_BUSINESS_ORIGIN : undefined;
    const file = role === 'worker' ? process.env.CASE_ARCHIVE_TOKEN_FILE : undefined;
    if (Boolean(origin) !== Boolean(file)) throw new Error('Incomplete Client reporting peer configuration');
    const token = file ? readFileSync(file, 'utf8').trim() : undefined;
    if (file && (!token || Buffer.byteLength(token) < 32)) throw new Error('Invalid Client reporting token');
    const reportingNodeId = process.env.CLIENT_INGEST_NODE_ID;
    if (reportingNodeId !== undefined && (!/^[A-Za-z0-9_.:-]{1,160}$/.test(reportingNodeId) || reportingNodeId === 'local')) throw new Error('CLIENT_INGEST_NODE_ID must identify the registered managed Client');
    const enabled = process.env.CLIENT_INGEST_ENABLED;
    if (enabled !== undefined && enabled !== '0' && enabled !== '1') throw new Error('CLIENT_INGEST_ENABLED must be 0 or 1');
    const syncFile = role === 'worker' && mode === 'full' ? process.env.MODEL_SYNC_CONFIG_FILE : undefined;
    const syncConfig = syncFile ? JSON.parse(readFileSync(syncFile, 'utf8')) : undefined;
    const sync = syncFile ? modelPoller(syncConfig) : undefined;
    if (sync && syncConfig.token === token) throw Error('Model sync requires separate credentials');
    const application = createBusinessApi({ ...config, schema: process.env.XINYUZHOU_SCHEMA || 'webapp2',
        role, modelTarget: sync?.target, workerMode: mode, clientIngestEnabled: enabled !== '0', clientReportingNodeId: reportingNodeId, caseArchivePeer: origin && token ? { origin, token } : undefined,
        assetStorage: role === 'worker' && mode === 'full' ? assetStorageFromConfig({ allowLegacyFiles: false }) : null });
    const shutdown = () => { void (async () => { await application.close(); })().catch(() => { process.exitCode = 1; }); };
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
