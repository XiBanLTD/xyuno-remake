import type { Job, RunningEntry, Budget } from '../ports/jobs.js';
import type { JobsService } from './service.js';
import { requireValue } from '../rules.js';
import { promptTestMessages } from '../prompts/tests.js';
/**
 * An operator's prompt test (batch 6, C11): one model step on the request frozen when the test was queued. The step goes through
 * `JobsService.step`, so the three guardrail checks apply, and nothing here touches a wallet or a turn order. The reply is the operator's
 * to read as it came back: no reply cleaning, so a template's effect on the card's reply format stays visible.
 */
export async function executePromptTest(service: JobsService, job: Job, entry: RunningEntry, budget: Budget) {
    const { template, character, test_history: history = [] } = job.input;
    requireValue(template && character, 'invalid_task', '提示词测试缺少模板或角色卡。');
    const messages = promptTestMessages({ template: template.text, name: character.name, content: character.content, history, text: job.input.text }, budget);
    requireValue(service.algorithms.requestFits(messages, budget as never), 'context_length_exceeded', '测试请求超出模型上下文预算。');
    const result = await service.step(job, entry, 'assist', { model: job.input.conversation.model, messages });
    requireValue(result.text, 'empty_response', '模型没有返回有效正文。', 'upstream');
    await service.unit.jobs.completeAssist([job.id, service.owner, JSON.stringify(result)]);
}
