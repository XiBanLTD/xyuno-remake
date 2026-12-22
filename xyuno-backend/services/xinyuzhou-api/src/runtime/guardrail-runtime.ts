import type { PoolConfig } from 'pg';
import { ModerationService, type ModerationPolicy } from '../business/moderation/service.js';
import { Database } from '../data/database.js';
import { PgModerationStore } from '../data/security-audit/moderation.js';
import { PgGuardrailPolicies } from '../data/security-audit/policies.js';
import { PgModerationQuota } from '../data/security-audit/provider-quota.js';
import { aliyunActiveGuardFromEnv, aliyunApprovedContextScopes, aliyunTextDetector } from '../infrastructure/security-audit/aliyun-active.js';
import { GatewayTextDetector } from '../infrastructure/security-audit/text-detector.js';
import type { ModerationMonitor } from './moderation-monitor.js';

export interface GuardrailRuntimeOptions {
    postgres: string | PoolConfig;
    poolMax: number;
    /** Node name of the owning process; the guardrail pool is named `<node>:guardrail`. */
    node: string;
    /** Created by the caller (it also records the Admin_Pool); the runtime wires the guardrail pool's acquisition waits into it. Omitted by roles that run no timers. */
    monitor?: ModerationMonitor;
    /** Called when a stuck detection record is claimed again; defaults to the monitor's retry counter. */
    onReclaimed?: () => void;
    env?: NodeJS.ProcessEnv;
}

/**
 * Guardrail dependencies on their own Guardrail_Pool: realtime provider guard and quota, text detector,
 * read-only policy store and the moderation service. Shared by business-admin and the optional moderation role.
 */
export function createGuardrailRuntime({ postgres, poolMax, node, monitor, onReclaimed, env = process.env }: GuardrailRuntimeOptions) {
    const guardDb = new Database(typeof postgres === 'string' ? { connectionString: postgres, max: poolMax } : { ...postgres, max: poolMax }, 'public', node + ':guardrail');
    monitor?.watchGuardrail(guardDb);
    const guardrailStore = new PgGuardrailPolicies(guardDb);
    const realtimeGuard = aliyunActiveGuardFromEnv(env, { quota: new PgModerationQuota(guardDb), observeProvider: monitor?.provider });
    const textDetector = realtimeGuard
        ? aliyunTextDetector(realtimeGuard, aliyunApprovedContextScopes())
        : new GatewayTextDetector(env.GUARDRAIL_GATEWAY_URL, env.GUARDRAIL_GATEWAY_TOKEN);
    const moderation = new ModerationService(JSON.parse(env.GUARDRAIL_POLICIES_JSON ?? '[]') as ModerationPolicy[], textDetector,
        new PgModerationStore(guardDb), guardrailStore, onReclaimed ?? monitor?.retry);
    return {
        moderation,
        guardDb,
        health: () => guardDb.ping(),
        close: () => guardDb.close(),
    };
}
