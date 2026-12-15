import type {Pool} from 'pg';
import {activeSnapshot, synchronizeModels, type ModelTarget, type SnapshotStore} from '../business/model-sync.js';
import {readAuthorizedModelSnapshot, snapshotStore} from '../data/model-sync.js';
import {modelPeer} from '../infrastructure/http/model-sync.js';

type SyncConfig = ModelTarget & {origin: string; token: string; interval_ms?: number};

export async function readActiveModelSnapshot(pool: Pool, schema: string, target: ModelTarget) {
    return activeSnapshot(await readAuthorizedModelSnapshot(pool, schema, target), target);
}

export function modelPoller(config: SyncConfig) {
    const peer = modelPeer(config.origin, config.token);
    const interval = config.interval_ms ?? 5000;
    if (![config.node_id, config.tenant_id].every(s => typeof s === 'string' && s.trim() && s.length <= 200)
        || !Number.isSafeInteger(interval) || interval < 1000 || interval > 300000) {
        throw Error('Invalid model sync configuration');
    }
    let store: Promise<SnapshotStore> | undefined;
    function getStore(pool: Pool, schema: string) {
        store ??= snapshotStore(pool, schema, config).catch(error => {
            store = undefined;
            throw error;
        });
        return store;
    }
    async function once(pool: Pool, schema: string) {
        return synchronizeModels(config, peer, await getStore(pool, schema));
    }
    function start(pool: Pool, schema: string, ready: Promise<unknown>) {
        let stopped = false;
        let timer: NodeJS.Timeout | undefined;
        // Starting the runtime is a cold start; individual one-shot synchronizations are not.
        let cold = true;
        async function run() {
            try {
                await ready;
                if (stopped) return;
                if (cold) {
                    await (await getStore(pool, schema)).invalidate();
                    cold = false;
                }
                await once(pool, schema);
            } catch {
                console.error('Model synchronization failed');
            } finally {
                if (!stopped) timer = setTimeout(() => {pending = run();}, Math.min(interval, 10000));
            }
        }
        let pending = run();
        return async () => {
            stopped = true;
            clearTimeout(timer);
            await pending;
        };
    }
    return {once, start, target: {node_id: config.node_id, tenant_id: config.tenant_id}};
}

export function syncModelsOnce(pool: Pool, config: SyncConfig, schema = 'public') {
    return modelPoller(config).once(pool, schema);
}
