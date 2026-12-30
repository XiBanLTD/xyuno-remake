import { createHash } from 'node:crypto';
import { fields, requireValue, text } from '../rules.js';
import { id as newId } from '../product/values.js';
import { mayManagePrompts } from './bindings.js';
import { previewCardImport } from '../works/card-import.js';
import { validateContent } from '../works/service.js';
import { assemble } from '../context/planner.js';
import { GUARD_TEXT_LIMIT } from '../jobs/support-assistant.js';
import type { AdminActor, AdminScope } from '../ports/product-operations-admin.js';
import type { WorkContent } from '../ports/works.js';
/**
 * The operator's prompt test (batch 6, C11): a published prompt version, an imported character card and a few lines of dialogue are sent
 * to the chat model once, and the reply comes back to the operator. It is a durable task of a configured test account, so it goes through
 * the same steps and the same three guardrail checks as a player's reply, and it is never ordered against a player's wallet.
 */
export const PROMPT_TEST_ROUNDS = 40;
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
export interface TestLine { role: 'user' | 'assistant'; content: string }
export interface PromptTestInput {
    template: string;
    name: string;
    content: WorkContent;
    history: TestLine[];
    text: string;
}
function service(c: AdminScope) { requireValue(c.promptTests, 'prompt_tests_unavailable', '提示词测试服务未配置。', 'unavailable'); return c.promptTests; }
function requireManager(actor: AdminActor) { requireValue(mayManagePrompts(actor), 'permission_denied', '没有管理提示词方案的权限。', 'forbidden'); }
/**
 * The messages one test sends: the template as the first system message, then the character card, the dialogue so far and the line under test.
 * The same function checks the size at registration and builds the request when the task runs, so what was accepted is what is sent.
 */
export function promptTestMessages(input: PromptTestInput, budget: { budget?: number; promptBudget?: number; inputBudget?: number; applicationCharacters?: number; measure?: (value: string) => number; unit?: string } = {}) {
    const context = assemble({
        conversation: { next_seq: input.history.length + 1, model: '', persona_snapshot: {}, chat_options: {}, work_snapshot: { kind: 'character', name: input.name, content: input.content } } as never,
        messages: input.history.map((line, index) => ({ id: String(index), seq: index + 1, role: line.role, content: line.content, active: true })) as never,
        input: input.text,
        applicationCharacters: budget.applicationCharacters ?? 0,
        measure: budget.measure,
        unit: budget.unit as never,
        contextBudget: budget.budget,
        promptBudget: budget.promptBudget,
        inputBudget: budget.inputBudget,
    });
    return [{ role: 'system', content: input.template }, ...context.messages] as { role: string; content: string }[];
}
/** The guardrail reads everything except the line under test as one text of at most 2000 characters. */
function checkedSize(messages: { content: string }[]) {
    return Array.from(messages.slice(0, -1).map(message => message.content).join('\n')).length;
}
function history(value: unknown): TestLine[] {
    if (value === undefined) return [];
    requireValue(Array.isArray(value) && value.length <= PROMPT_TEST_ROUNDS, 'invalid_field', `对话记录最多 ${PROMPT_TEST_ROUNDS} 行。`);
    return value.map(line => {
        fields(line, ['role', 'content']);
        requireValue(line.role === 'user' || line.role === 'assistant', 'invalid_field', '对话行的角色只能是 user 或 assistant。');
        return { role: line.role, content: text(line.content, 'content', 10000, true) };
    });
}
/** Reads an uploaded card (JSON, PNG or XML) and reports what the card holds, without saving anything. The page sends the card back with `send`. */
export function preparePromptTest(actor: AdminActor, body: Record<string, unknown>) {
    requireManager(actor);
    fields(body, ['action', 'name', 'data', 'tier']);
    const { action: _action, ...upload } = body;
    const { work, report, needsPlacement: _placement } = previewCardImport(upload);
    return { name: work.name, content: work.content, report };
}
/**
 * Registers one test. The idempotency key of the operator's request names the task, so the same key and body is the same task; the admin
 * layer has already answered a replay of it, and a different body under that key never reaches here.
 */
export async function startPromptTest(c: AdminScope, { actor, tenant, body, requestId }: { actor: AdminActor; tenant: string | null; body: Record<string, unknown>; requestId: unknown }) {
    requireManager(actor);
    const tests = service(c);
    fields(body, ['action', 'prompt_id', 'version', 'template', 'name', 'content', 'history', 'text']);
    const promptId = text(body.prompt_id, 'prompt_id', 100, true);
    requireValue(typeof body.version === 'number' && Number.isSafeInteger(body.version) && body.version > 0 && body.version <= 1000000, 'invalid_field', 'version必须为正整数。');
    const template = text(body.template, 'template', 100000, true);
    const name = text(body.name, 'name', 255, true);
    const content = validateContent('character', body.content, name);
    const input: PromptTestInput = { template, name, content, history: history(body.history), text: text(body.text, 'text', 10000, true) };
    // A test that the guardrail would refuse for its size is refused here, with the reason, instead of failing after it is queued.
    const size = checkedSize(promptTestMessages(input));
    requireValue(size <= GUARD_TEXT_LIMIT, 'text_too_long', `模板、角色卡与对话记录合计 ${size} 字，超过内容安全检查的单次上限 ${GUARD_TEXT_LIMIT} 字。请缩短模板或角色卡，或减少对话记录。`);
    requireValue(typeof requestId === 'string', 'idempotency_key_required', '写操作需要Idempotency-Key。');
    const account = await tests.host.account();
    const model = await tests.host.model();
    const id = newId('task');
    await tests.jobs.insert({
        id, account_id: account.id, request_id: 'ptest:' + sha256(actor.id + ':' + requestId).slice(0, 40),
        fingerprint: sha256(JSON.stringify([promptId, body.version, template, name, content, input.history, input.text])),
        input: {
            ...(tests.host.modelTarget ? { model_target: tests.host.modelTarget } : {}),
            text: input.text, conversation: { model, configuration_id: '' },
            prompt_test: { actor_id: actor.id, tenant: tenant ?? '', prompt_id: promptId, version: body.version },
            template: { text: template, source: { prompt_id: promptId, version: body.version, checksum: sha256(template) } },
            character: { name, content }, test_history: input.history,
        },
        credential: tests.host.seal(account.credential),
    });
    // The audit records which scheme, version and how much text, not the text itself or the reply.
    await c.repository.auditDetailed([newId('op'), actor.id, tenant || '*', 'prompt_test.send', id,
        JSON.stringify({ actor_id: actor.id, task_id: id, prompt_id: promptId, version: body.version, model, template_characters: template.length, card_characters: JSON.stringify(content).length, history_lines: input.history.length, characters: input.text.length })]);
    return { id, task_id: id, status: 'pending', model };
}
/** The state of a test the operator started, with the reply once it has passed the guardrail. Another operator's test is not found. */
export async function readPromptTest(c: AdminScope, { actor, query }: { actor: AdminActor; query: Record<string, string | null> }) {
    requireManager(actor);
    const tests = service(c);
    const id = text(query.task ?? '', 'task', 100, true);
    const row = await tests.jobs.find(id);
    requireValue(row && (actor.role === 'superadmin' || row.input.prompt_test?.actor_id === actor.id), 'not_found', '测试任务不存在或无权访问。', 'missing');
    const finished = ['completed', 'failed', 'cancelled'].includes(row.status);
    return {
        id: row.id, task_id: row.id, status: row.status, finished,
        prompt_id: row.input.prompt_test?.prompt_id, version: row.input.prompt_test?.version, model: row.input.conversation?.model,
        ...(row.status === 'completed' ? { text: row.result?.text ?? '' } : {}),
        ...(row.error ? { error: { code: row.error.code, message: row.error.message } } : {}),
        created_at: row.created_at, updated_at: row.updated_at,
    };
}
