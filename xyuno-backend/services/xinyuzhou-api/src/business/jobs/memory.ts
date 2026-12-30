import { createHash } from 'node:crypto';
import { DEFAULT_MEMORY_TEMPLATES, longSources, memoryLimit, nextShortRange, selectBlocks } from '@xinyuzhou/contracts/memory-blocks';
import { plainProse } from '@xinyuzhou/contracts/semantic-prose';
import { stripInnerOs } from '@xinyuzhou/contracts/inner-os';
import type { Budget, ContextData, Job, JobAccount, JobConversation, JobsScope, MemoryBlockRow, MemoryMessageRow, RunningEntry } from '../ports/jobs.js';
import type { JobsService } from './service.js';
import { BusinessError, requireValue } from '../rules.js';
import { fingerprint } from '../idempotency/mutation.js';
import { id, owned } from './support.js';
/** The material of a block is cut into slices this long: the guardrail checks a request's user message up to 2000 characters, and the slice shares it with the running summary. */
const SLICE = 1000;
/** The share of the model window that blocks may take as fixed context. */
const ALLOWANCE = 0.2;
/** Blocks never squeeze the room left for history below this. */
const HISTORY_FLOOR = 1200;
const md5 = (value: string) => createHash('md5').update(value, 'utf8').digest('hex');
/** The fingerprint of the active messages of a range; the same expression as `memoryBlocks` computes in SQL. */
export const rangeHash = (rows: readonly Pick<MemoryMessageRow, 'id' | 'content'>[]) => rows.length ? md5(rows.map(row => `${row.id}:${md5(row.content)}`).join(',')) : '';
const turnText = (rows: readonly MemoryMessageRow[]) => {
    const turns: string[] = [];
    for (let i = 0; i + 1 < rows.length; i++)
        if (rows[i].role === 'user' && rows[i + 1].role === 'assistant') { turns.push('玩家：' + rows[i].content + '\n角色：' + plainProse(stripInnerOs(rows[i + 1].content))); i++; }
    return turns.join('\n\n');
};
/**
 * After a turn is saved: queue at most one block of memory for the conversation. A short block when `interval` complete turns that no block
 * holds yet are waiting; otherwise a long block when three adjacent short blocks are done. Runs inside the turn's transaction, and only queues.
 */
export async function planMemory(service: JobsService, c: JobsScope, job: Job, account: JobAccount, conversation: JobConversation, revision: number, covered: number, interval: number) {
    if ((await c.jobs.pendingMemory([conversation.id])).rows.length) return;
    const blocks = (await c.jobs.memoryBlocks([conversation.id])).rows;
    // A block whose range no longer reads as it did keeps its place (it is not made again) but takes no part in a long block.
    const standing = blocks.map(block => block.current ? block : { ...block, status: 'skipped' as const });
    const messages = (await c.jobs.memoryCandidates([conversation.id, covered])).rows;
    const short = nextShortRange(messages, blocks, interval);
    const sources = short ? [] : longSources(standing);
    if (!short && !sources.length) return;
    const kind = short ? 'short' : 'long';
    const from = short ? short.from_seq : sources[0].from_seq, through = short ? short.through_seq : sources.at(-1)!.through_seq;
    if (!short && blocks.some(block => block.kind === 'long' && block.from_seq === from)) return;
    const rows = (await c.jobs.memoryRange([conversation.id, from, through])).rows;
    const builtin = DEFAULT_MEMORY_TEMPLATES[kind];
    const template = service.templates ? await service.templates.resolve(kind === 'long' ? 'memory_long' : 'memory_short', account.tenant_id, builtin) : { text: builtin, source: 'builtin' };
    const memory = { kind, from_seq: from, through_seq: through, source_hash: rangeHash(rows), interval, template, ...(short ? {} : { source_block_ids: sources.map(block => block.id) }) } as const;
    const input = { text: '', conversation: { ...conversation, revision }, ...(service.modelTarget ? { model_target: service.modelTarget } : {}), automatic: true, memory };
    await c.jobs.scheduleMemory([id('task'), account.id, conversation.id, `memory:${kind}:${conversation.id}:${from}-${through}:${revision}`,
        fingerprint(memory), JSON.stringify(input), revision, job.credential]);
}
/**
 * The blocks to send with a request, and the messages they replace. Only while the history is whole (a longer history is first reduced by the
 * rolling summary), only blocks whose range still reads as it did, and only as many as leave room for history; the rest stay as raw messages.
 */
export function applyBlocks(service: JobsService, data: ContextData, blocks: readonly MemoryBlockRow[], before: number, budget: Budget) {
    if (!blocks.length || data.historyHasMore) return;
    const measure = budget.measure ?? ((value: string) => value.length);
    let chosen = selectBlocks(blocks.filter(block => block.current), { before, allowance: Math.floor(budget.budget * ALLOWANCE), measure });
    const fits = (picked: typeof chosen) => {
        try {
            const plan = service.algorithms.compressionPlan(service.algorithms.assemble({ ...data, blocks: picked.map(block => block.text), messages: [], summary: null, forSummary: true }), { ...budget, force: true });
            return (plan.history_budget ?? 0) >= HISTORY_FLOOR;
        }
        catch (error) {
            if (error instanceof BusinessError && error.code === 'context_length_exceeded') return false;
            throw error;
        }
    };
    while (chosen.length && !fits(chosen)) chosen = chosen.slice(1);
    if (!chosen.length) return;
    data.blocks = chosen.map(block => block.text);
    data.messages = data.messages.filter(message => !chosen.some(block => message.seq >= block.from_seq && message.seq <= block.through_seq));
}
/** Failures that are not a verdict on the block: the task is kept and tried again as it is. */
const retained = ['lease_lost', 'lease_unconfirmed', 'database_unavailable', 'inference_timeout', 'inference_unavailable', 'inference_capacity', 'rate_limited',
    'provider_concurrency_exceeded', 'request_in_progress', 'authorization_unavailable', 'identity_unavailable', 'control_unavailable', 'configuration_sync_pending'];
/** Refusals of the block's own order: nothing is written and nothing is charged, and the next turn tries again. */
const unbilled = ['insufficient_balance', 'free_balance_insufficient', 'price_conflict', 'chat_price_unavailable', 'timed_balance_limit'];
/**
 * One block of memory (batch 6, C4). The range and the text it read are fixed when the task is queued; the answer goes through the
 * guardrail like every model step, and a block that cannot be made (refused, empty, invalid after one repair) is recorded as skipped,
 * never retried by itself and never charged. Nothing here touches the turn that caused it.
 */
export async function executeMemory(service: JobsService, job: Job, entry: RunningEntry) {
    const plan = job.input.memory!;
    const account = entry.account!;
    const conversation = job.input.conversation;
    const done = (result: Record<string, unknown>) => service.unit.jobs.completeAssist([job.id, service.owner, JSON.stringify({ conversation_id: conversation.id, kind: plan.kind, from_seq: plan.from_seq, through_seq: plan.through_seq, ...result })]);
    const model = (await service.executionModel?.(plan.kind, conversation.model)) ?? conversation.model;
    const rows = (await service.unit.jobs.memoryRange([conversation.id, plan.from_seq, plan.through_seq])).rows;
    let material: string;
    if (plan.kind === 'short') {
        if (rangeHash(rows) !== plan.source_hash) return void await done({ memory: 'source_changed' });
        material = turnText(rows);
    }
    else {
        const sources = (await service.unit.jobs.memoryBlockTexts([conversation.id, plan.source_block_ids ?? []])).rows;
        if (rangeHash(rows) !== plan.source_hash || sources.length !== 3 || sources.some(block => !block.current || block.status !== 'ok')) return void await done({ memory: 'source_changed' });
        material = sources.map(block => block.text).join('\n\n');
    }
    if (!material.trim()) return void await done({ memory: 'source_changed' });
    let charged = false, order = '';
    try {
        const admitted = await service.turnBilling?.admitMemory?.(account, { key: job.request_id, model, operation: plan.kind, interval: plan.interval });
        charged = !!admitted;
        order = admitted?.action_id ?? '';
    }
    catch (error) {
        if (error instanceof BusinessError && unbilled.includes(error.code)) return void await done({ memory: 'unbilled', code: error.code });
        throw error;
    }
    const outcome = await generate(service, job, entry, model, material).catch((error: unknown) => {
        const failure = error as { code?: string };
        if (entry.controller.signal.aborted || retained.includes(String(failure.code)) || !(error instanceof BusinessError)) throw error;
        return { skipped: String(failure.code) };
    });
    const complete = (c: JobsScope, result: Record<string, unknown>) => c.jobs.completeAssist([job.id, service.owner, JSON.stringify({ conversation_id: conversation.id, kind: plan.kind, from_seq: plan.from_seq, through_seq: plan.through_seq, ...result })]);
    // A block that was not made is not paid for. The order is released before the task completes: a completed task would be settled by the sweep.
    const unpaid = async (why: string) => { if (charged) await service.turnBilling!.release!(account, job.request_id, `memory_${why}`); };
    if ('skipped' in outcome) {
        await unpaid('skipped');
        await service.unit.transaction(async (c) => {
            await lease(service, c, job, entry);
            const row = await c.jobs.insertMemoryBlock([id('memory'), conversation.id, account.id, plan.kind, plan.from_seq, plan.through_seq, plan.source_hash, '', 'skipped', outcome.skipped.slice(0, 200), job.id, '']);
            await complete(c, { memory: 'skipped', reason: outcome.skipped, recorded: row.rows.length > 0 });
        });
        return;
    }
    // The order of a block that was written is settled with the task (`finishTurn`).
    let wrote = false;
    const changed = await service.unit.transaction(async (c) => {
        await lease(service, c, job, entry);
        const conv = await owned(c, account, 'conversations', conversation.id, true);
        if (rangeHash((await c.jobs.memoryRange([conv.id, plan.from_seq, plan.through_seq])).rows) !== plan.source_hash) return true;
        const inserted = await c.jobs.insertMemoryBlock([id('memory'), conv.id, account.id, plan.kind, plan.from_seq, plan.through_seq, plan.source_hash, outcome.text, 'ok', '', job.id, order]);
        const row = inserted.rows[0];
        await complete(c, row ? { memory: 'written', block_id: row.id } : { memory: 'exists' });
        wrote = !!row;
        return false;
    });
    // A block that was written may leave another one due (the next interval of a backlog, or three finished short blocks): queue it now,
    // not at the next turn. A block that was skipped stops the run: the next turn tries again from where it is.
    if (!changed) { if (wrote) await service.continueMemory(job, account, plan.interval); return; }
    await unpaid('source_changed');
    await done({ memory: 'source_changed' });
}
async function lease(service: JobsService, c: JobsScope, job: Job, entry: RunningEntry) {
    const current = (await c.jobs.lockLease([job.id])).rows[0];
    requireValue(current?.status === 'running' && current.lease_owner === service.owner && !entry.controller.signal.aborted, 'lease_lost', '任务状态已变化，请刷新后查看结果。', 'conflict');
}
async function generate(service: JobsService, job: Job, entry: RunningEntry, model: string, material: string): Promise<{ text: string } | { skipped: string }> {
    const plan = job.input.memory!;
    const account = entry.account!;
    const conversation = job.input.conversation;
    const budget = await service.inference.budget(account, conversation.configuration_id, entry.controller.signal, model);
    const limit = memoryLimit(plan.kind);
    const correction = '\n' + plan.template.text.trim();
    let text = '', offset = 0, batch = 0;
    while (offset < material.length) {
        const prepared = service.algorithms.summaryRequest(model, text, material.slice(0, offset + SLICE), offset, limit, budget, correction);
        let request = prepared.request;
        for (let attempt = 0; ; attempt++) {
            const name = `memory-summary:${plan.kind}:${plan.from_seq}-${plan.through_seq}:${batch}:${attempt}`;
            const result = await service.step(job, entry, name, request, { discardRejectedSummary: true, metadata: { memory_block: plan.kind, from_seq: plan.from_seq, through_seq: plan.through_seq } });
            if (result.summary_discarded === true) return { skipped: result.summary_discard_reason === 'compression_failed' ? 'compression_failed' : 'moderation' };
            try {
                text = service.algorithms.summaryText(result.text, limit, budget.measure ?? ((value: string) => value.length));
                break;
            }
            catch (error) {
                const code = (error as { code?: string }).code;
                if (!['invalid_summary_output', 'summary_too_large'].includes(String(code))) throw error;
                if (attempt) return { skipped: String(code) };
                request = service.algorithms.summaryRepairRequest(prepared.request, result.text, limit, 1, budget, correction);
            }
        }
        offset = prepared.end;
        batch++;
    }
    return text ? { text } : { skipped: 'empty_summary' };
}
