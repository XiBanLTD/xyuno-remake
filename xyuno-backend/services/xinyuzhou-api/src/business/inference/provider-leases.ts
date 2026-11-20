import type { ProviderLeasesUnit } from '../ports/inference-repositories.js';
import type { InferenceAccount, ResolvedRoute } from '../ports/inference.js';
import { randomUUID } from 'node:crypto';
import { requireValue } from '../rules.js';
// PostgreSQL serializes admission across workers, accounts and model aliases.
// Unknown remote results retain their slot for the request timeout plus grace;
// expiry bounds quarantine but cannot prove a remote provider has stopped.
export class ProviderLeases {
    readonly duration: number;
    constructor(private readonly unit: ProviderLeasesUnit, timeout: number) { this.duration = timeout + 30000; }
    async acquire(account: InferenceAccount, requestId: string, route: ResolvedRoute) {
        const owner = randomUUID();
        await this.unit.transaction(async (c) => {
            const provider = (await c.lockProvider([route.provider_id])).rows[0];
            requireValue(provider?.enabled && provider.revision === route.provider_revision, 'model_configuration_changed', '供应商配置已改变，请重新发起请求。', 'conflict');
            const execution = (await c.lockExecution([account.id, requestId])).rows[0];
            requireValue(execution?.status === 'prepared', 'provider_result_unknown', '该请求已提交，不会重复发送；请查询原任务。', 'conflict');
            await c.expire([route.provider_id, account.id, requestId]);
            requireValue(!(await c.hasLease([account.id, requestId])).rows.length, 'request_in_progress', '该请求正在执行，请查询原任务。', 'conflict');
            const used = Number((await c.used([route.provider_id])).rows[0].n);
            requireValue(!provider.concurrency_limit || used < provider.concurrency_limit, 'provider_concurrency_exceeded', '模型供应商并发已满，请稍后再试。', 'rate_limited');
            await c.insert([account.id, requestId, route.provider_id, owner, this.duration]);
        });
        return owner;
    }
    async submit(account: InferenceAccount, requestId: string, owner: string, upstreamModel?: string) {
        return this.unit.transaction(async (c) => {
            const held = await c.renew([account.id, requestId, owner, this.duration]);
            requireValue(held.rows.length, 'provider_lease_lost', '供应商执行占用已失效，本次未发送。', 'conflict');
            const claimed = await c.submit([account.id, requestId, upstreamModel]);
            requireValue(claimed.rows.length, 'provider_result_unknown', '该请求已提交，不会重复发送。', 'conflict');
        });
    }
    async release(account: InferenceAccount, requestId: string, owner: string) {
        await this.unit.repository.release([account.id, requestId, owner]);
    }
    async releaseCompleted(account: InferenceAccount, requestId: string) {
        await this.unit.repository.releaseCompleted([account.id, requestId]);
    }
}
