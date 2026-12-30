import type { Job, RunningEntry, ContextData } from '../ports/jobs.js';
import type { JobsService } from './service.js';
import { DEFAULT_PANEL_PROMPT, panelPatch, panelEnabled } from '@xinyuzhou/contracts/agent-panel';
import { applyVariableOutput, variableDefinitions } from '../context/variables.js';
/** Whether this conversation's status bar is produced by its own step: a long card (promptTier extended) that declares variables. */
export function usesPanel(conversation: ContextData['conversation']) {
    const snapshot = conversation.work_snapshot;
    return snapshot?.kind === 'character' && panelEnabled(snapshot.content, variableDefinitions(snapshot as never).length);
}
const compact = (definitions: ReturnType<typeof variableDefinitions>) => JSON.stringify(Object.fromEntries(definitions.map(({ key, label, type, description, min, max, enum: values, mutable }) =>
    [key, { ...(label !== key ? { label } : {}), type, ...(description ? { description } : {}), ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }),
        ...(values === undefined ? {} : { enum: values }), ...(mutable === false ? { mutable: false } : {}) }])));
/**
 * The status bar of one turn (batch 6, C5): at most one independent generation, plus one repair of an answer that is not a usable patch.
 * Every step goes through `JobsService.step` and so through the guardrail, and both are optional: a refused, failed or unusable result
 * leaves the state as it was and is reported as a maintenance error, never failing the turn. The steps are durable under fixed names,
 * so a restart reuses their saved results instead of asking again.
 */
export async function updatePanel(service: JobsService, job: Job, entry: RunningEntry, data: ContextData, reply: string, input: string) {
    const snapshot = data.conversation.work_snapshot;
    const definitions = variableDefinitions(snapshot as never);
    const model = (await service.executionModel?.('agent_panel', data.conversation.model)) ?? data.conversation.model;
    const system = (job.input.panel_template?.text ?? DEFAULT_PANEL_PROMPT) + '\n变量声明：' + compact(definitions);
    const user = JSON.stringify({ 当前状态: data.state?.variables ?? {}, 玩家输入: input, 本轮回复: reply });
    const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
    let failure = 'panel_failed';
    let previous = '';
    for (const name of ['panel', 'panel-repair'] as const) {
        const request = { model, messages: name === 'panel' ? messages
            : [...messages, { role: 'assistant', content: previous }, { role: 'user', content: '上次的输出不是可用的 JSON 对象。只输出一个 JSON 对象，键为需要更新的变量名。' }] };
        const result = await service.step(job, entry, name, request, { optional: true, timeoutMs: 60000, metadata: { agent_panel: 'v1' } });
        // A refused, failed or timed-out step ends here: only a completed answer that is not a usable patch earns the one repair.
        if (result.skipped) { failure = String(result.skipped); break; }
        previous = result.text.slice(0, 1500);
        const patch = panelPatch(result.text);
        if (!patch) { failure = 'invalid_panel_output'; continue; }
        const applied = applyVariableOutput(snapshot as never, data.state ?? {}, `<state>${JSON.stringify({ set: patch })}</state>`) as { error?: string; state: ContextData['state']; changed: boolean };
        if (applied.error) { failure = applied.error; continue; }
        return { state: applied.state, changed: applied.changed };
    }
    return { state: data.state, changed: false, error: failure };
}
