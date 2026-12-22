import type { PoolConfig } from 'pg';
import { BusinessError } from '../api/errors.js';
import type { BusinessHttpPort } from '../api/business-http-port.js';
import { moderationListener } from '../api/security-audit/moderation-listener.js';
import { assertCaseSchema } from '../data/cases/migrations.js';
import { createGuardrailRuntime } from './guardrail-runtime.js';
import { moderationNode } from './moderation-monitor.js';

/**
 * Optional guardrail-only role: one Guardrail_Pool, the four guardrail routes on a dedicated internal listener, and nothing else.
 * It runs no timers and no migrations (it only asserts that the business schema is already current) and has no Admin_Pool,
 * so there is no ModerationMonitor: that monitor publishes from a timer into the Admin_Pool, and neither exists here.
 * A reclaimed detection record is logged instead of counted.
 */
export function createModerationRole(postgres: string | PoolConfig, guardrailPoolMax: number, token: string, env: NodeJS.ProcessEnv = process.env) {
    const guardrail = createGuardrailRuntime({
        postgres, poolMax: guardrailPoolMax, node: moderationNode(), env,
        onReclaimed: () => console.log(JSON.stringify({ event: 'guardrail.claim_reclaimed', service: 'moderation-server', timestamp: new Date().toISOString() })),
    });
    let available = false;
    let closed = false;
    const health = async () => {
        available = !closed && await guardrail.health();
        if (available) {
            try { await assertCaseSchema(guardrail.guardDb); }
            catch { available = false; }
        }
        return available && !closed;
    };
    async function ensureReady() {
        if (!available && !await health())
            throw new BusinessError(503, 'database_unavailable', '服务暂时无法处理请求，请稍后重试。');
    }
    // The listener may start before the first health probe completes.
    const ready = ensureReady();
    void ready.catch(() => {});
    const listener = moderationListener(token, guardrail.moderation, ensureReady);
    return {
        ready, listener, health,
        // The public entry owns no business path; route-policy answers 404 before this is reached.
        route: (async () => { throw new BusinessError(404, 'not_found', '业务接口不存在。'); }) as BusinessHttpPort['route'],
        close: async () => { closed = true; available = false; await guardrail.close(); },
    };
}
