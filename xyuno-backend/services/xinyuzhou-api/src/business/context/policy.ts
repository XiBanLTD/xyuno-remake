export interface ContextPolicy {
    compressionTrigger: number;
    compressionTarget: number;
    recentTurns: number;
    maxInput?: number;
    summaryTrigger?: number;
    recentMessages?: number;
}
export interface PolicySnapshot {
    work_snapshot?: {
        context_policy?: unknown;
        content?: {
            contextPolicy?: unknown;
        };
    };
    context_policy?: unknown;
    content?: {
        contextPolicy?: unknown;
    };
    contextPolicy?: unknown;
}
import { requireValue } from '../rules.js';
// Ratios apply to the history capacity left after fixed card/persona/memory,
// the current input, application instructions and protocol framing. The card
// itself is never shortened by a history compression policy.
export const DEFAULT_CONTEXT_POLICY = Object.freeze({
    compressionTrigger: 0.8,
    // A soft target for summary plus recent turns after fixed content. Planning
    // may use more space to preserve facts, within the trigger and hard limits.
    compressionTarget: 0.6,
    recentTurns: 4,
});
export { CHAT_INPUT_LIMIT } from '@xinyuzhou/contracts/context-policy';
const keys = new Set([...Object.keys(DEFAULT_CONTEXT_POLICY), 'recentMessages', 'maxInput', 'summaryTrigger']);
/**
 * Validate and normalize the context policy stored on a role/story card.
 *
 * This is deliberately independent from the works API so callers can use the
 * same validation when importing a card, applying a snapshot, or exposing an
 * API error.  Unknown keys are rejected rather than silently ignored; a typo
 * in a production card should never change its compression behavior.
 */
export function validateContextPolicy(input: unknown) {
    const value = input as Record<string, unknown> | null | undefined;
    if (value === undefined || value === null)
        return { ...DEFAULT_CONTEXT_POLICY };
    requireValue(value && typeof value === 'object' && !Array.isArray(value), 'invalid_context_policy', 'contextPolicy 必须是对象。');
    for (const key of Object.keys(value))
        requireValue(keys.has(key), 'invalid_context_policy', `contextPolicy 不支持字段：${key}。`);
    const result: ContextPolicy = { ...DEFAULT_CONTEXT_POLICY };
    for (const field of ['maxInput', 'summaryTrigger'] as const) {
        if (value[field] !== undefined) {
            requireValue(typeof value[field] === 'number' && Number.isSafeInteger(value[field]) && value[field] >= 1 && value[field] <= 100000, 'invalid_context_policy', `${field} 必须是 1 到 100000 之间的整数。`);
            result[field] = value[field];
        }
    }
    if (value.recentMessages !== undefined) {
        requireValue(typeof value.recentMessages === 'number' && Number.isSafeInteger(value.recentMessages) && value.recentMessages >= 1 && value.recentMessages <= 30, 'invalid_context_policy', 'recentMessages 必须是 1 到 30 之间的整数。');
        result.recentMessages = value.recentMessages;
    }
    if (value.compressionTrigger !== undefined) {
        requireValue(typeof value.compressionTrigger === 'number' &&
            Number.isFinite(value.compressionTrigger) &&
            value.compressionTrigger >= 0.6 &&
            value.compressionTrigger <= 0.95, 'invalid_context_policy', 'compressionTrigger 必须在 0.6 到 0.95 之间。');
        result.compressionTrigger = value.compressionTrigger;
    }
    // Legacy cards may specify only a trigger below the new default target.
    // Preserve their old target instead of making a previously valid card fail.
    if (value.compressionTarget === undefined && result.compressionTarget >= result.compressionTrigger)
        result.compressionTarget = 0.5;
    if (value.compressionTarget !== undefined) {
        requireValue(typeof value.compressionTarget === 'number' &&
            Number.isFinite(value.compressionTarget) &&
            value.compressionTarget >= 0.3 &&
            value.compressionTarget <= 0.8, 'invalid_context_policy', 'compressionTarget 必须在 0.3 到 0.8 之间。');
        result.compressionTarget = value.compressionTarget;
        // A target-only legacy policy could use 80% under the old 90% trigger.
        // Keep it readable without changing its explicit target.
        if (value.compressionTrigger === undefined && result.compressionTarget >= result.compressionTrigger)
            result.compressionTrigger = 0.9;
    }
    if (value.recentTurns !== undefined) {
        requireValue(typeof value.recentTurns === 'number' && Number.isSafeInteger(value.recentTurns) &&
            value.recentTurns >= 1 &&
            value.recentTurns <= 20, 'invalid_context_policy', 'recentTurns 必须是 1 到 20 之间的整数。');
        result.recentTurns = value.recentTurns;
    }
    requireValue(result.compressionTarget < result.compressionTrigger, 'invalid_context_policy', 'compressionTarget 必须小于 compressionTrigger。');
    return result;
}
/** Read the policy from either a work snapshot or a raw work card. */
export function contextPolicy(snapshot: PolicySnapshot | null | undefined) {
    const direct = snapshot &&
        typeof snapshot === 'object' &&
        Object.keys(snapshot).some((key) => keys.has(key)) &&
        !('content' in snapshot) &&
        !('work_snapshot' in snapshot) &&
        !('contextPolicy' in snapshot)
        ? snapshot
        : undefined;
    return validateContextPolicy(direct ??
        snapshot?.work_snapshot?.context_policy ??
        snapshot?.context_policy ??
        snapshot?.work_snapshot?.content?.contextPolicy ??
        snapshot?.content?.contextPolicy ??
        snapshot?.contextPolicy);
}
