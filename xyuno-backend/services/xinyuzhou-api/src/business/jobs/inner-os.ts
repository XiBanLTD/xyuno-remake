import { owned } from './support.js';
import type { JobsScope, JobAccount, JobConversation, Job, RunningEntry, Budget } from '../ports/jobs.js';
import type { JobsService } from './service.js';
import { requireValue, text } from '../rules.js';
import { parseInnerOs } from '@xinyuzhou/contracts/inner-os';
export async function prepareInnerOs(c: JobsScope, account: JobAccount, conversation: JobConversation, body: Record<string, unknown>) {
    requireValue(conversation.kind === 'character' && conversation.work_snapshot?.content?.innerOs !== false, 'inner_os_disabled', '本角色未开启内心OS。', 'conflict');
    const messageId = text(body.message_id, 'message_id', 100, true);
    const target = (await c.jobs.innerOsTarget([conversation.id, messageId])).rows[0];
    requireValue(target && (await c.jobs.innerOsPreviousUser([conversation.id, target.seq])).rows.length, 'inner_os_unavailable', '请选择一条已完成的角色回复。', 'missing');
    // The conversation row is locked by the caller: concurrent clicks share the
    // same durable job. Cache empty decisions too; throttle terminal format failures for one minute.
    const cached = (await c.jobs.innerOsCached([account.id, conversation.id, target.id, target.content])).rows[0];
    if (cached?.status === 'completed' && typeof cached.result?.inner_os === 'string' &&
        target.state_snapshot?.inner_os !== cached.result.inner_os)
        await c.jobs.restoreInnerOs([target.id, cached.result.inner_os]);
    return { target, cached };
}
export async function executeInnerOs(service: JobsService, job: Job, entry: RunningEntry, budget: Budget) {
    await service.control?.require(entry.account, 'conversation.inner_os', job.input.conversation.configuration_id);
    const target = job.input.target!;
    const current = (await service.unit.jobs.innerOsCurrent([job.conversation_id, target.id])).rows[0];
    requireValue(current?.content === target.content, 'inner_os_obsolete', '该回复已变化，请刷新后再试。', 'conflict');
    let value = (typeof current.state_snapshot?.inner_os === 'string' ? current.state_snapshot.inner_os : '') || parseInnerOs(current.content, true).innerOs;
    let reason = value ? 'cached' : '';
    if (!value) {
        // Reuse the original answer's exact input, never present later turns or
        // present-day memories as the historical character's thoughts.
        const original = (await service.unit.jobs.innerOsOriginal([entry.account!.id, job.conversation_id, target.generation_request_id || target.request_id])).rows[0];
        // Older adopted candidates have only the original turn's request_id.
        // Use bounded history when that job belongs to a different message.
        const exact = target.generation_request_id || original?.job_result?.message?.id === target.id;
        let messages = exact ? original?.request?.messages : undefined;
        if (messages && typeof original?.metadata?.inner_os_system === 'string')
            messages = [{ role: 'system', content: original.metadata.inner_os_system }, ...messages.slice(1)];
        if (messages && typeof original.result?.transcript === 'string')
            messages = messages.map((m, i) => i === messages!.length - 1 && m.role === 'user'
                ? { ...m, content: original.result!.transcript! } : m);
        if (!messages) {
            const previous = (await service.unit.jobs.innerOsHistory([job.conversation_id, target.seq])).rows.reverse();
            messages = [{ role: 'system', content: JSON.stringify(job.input.conversation.work_snapshot.content) }, ...previous];
        }
        const prepared = service.algorithms.innerOsRequest({ messages }, target.content, budget, job.input.conversation.model);
        const result = await service.step(job, entry, 'inner-os', prepared.request, { timeoutMs: 30000 });
        let decision = service.algorithms.innerOsDecision(result.text, job.request_id, true);
        // Only a completed response with invalid format gets one serial repair.
        // Transport/unknown/moderation errors never submit another model request.
        if (['invalid_inner_os_decision', 'empty_inner_os', 'invalid_inner_os_perspective'].includes(decision.reason)) {
            const repair = service.algorithms.innerOsRequest({ messages }, target.content, budget, job.input.conversation.model, decision.reason === 'invalid_inner_os_perspective'
                ? '\n上次心理话出现了第二人称，像是在对玩家说话。请重写为主角独立的第一人称心理活动；提及对方仅使用符合资料的她/他、那女人/那男人、姓名或对方，不得出现你、妳、您、you/your。只输出上述JSON，不改变角色事实。'
                : '\n上次返回格式不符。重新判断资料，仅输出上述JSON对象；不续写、不复述正文，不添加其他字段。').request;
            const corrected = await service.step(job, entry, 'inner-os-format', repair, { timeoutMs: 30000 });
            decision = service.algorithms.innerOsDecision(corrected.text, job.request_id, true);
        }
        requireValue(!['invalid_inner_os_decision', 'empty_inner_os', 'invalid_inner_os_perspective'].includes(decision.reason), 'invalid_inner_os_output', '内心OS暂未生成，请一分钟后重试；原回复已保留。', 'upstream');
        value = decision.text;
        reason = decision.reason;
    }
    await service.unit.transaction(async (c) => {
        const active = await owned(c, entry.account, 'generation_jobs', job.id, true);
        requireValue(active.status === 'running' && active.lease_owner === service.owner && !entry.controller.signal.aborted, 'lease_lost', '任务状态已变化，请刷新。', 'conflict');
        const conv = await owned(c, entry.account, 'conversations', job.conversation_id, true);
        const updated = await c.jobs.applyInnerOs([conv.id, target.id, value, target.content]);
        requireValue(updated.rows.length, 'inner_os_obsolete', '该回复已变化，结果未应用。', 'conflict');
        // Display metadata only: no conversation revision/state, summary, profile,
        // auto-close scheduling or answer text changes.
        await c.jobs.completeInnerOs([job.id, JSON.stringify({ conversation_id: conv.id, message_id: target.id, inner_os: value, reason })]);
    });
}
