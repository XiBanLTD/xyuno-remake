import { requireValue } from '../rules.js';
/** The customer-support assistant (batch 6, C6): the history a player sends, and the request built from it. Taken from V4 `support-assistant.mjs`. */
export const SUPPORT_MODEL = 'qwen3.7-plus';
const WINDOW = 12000;
// A single text sent to the guardrail may be at most 2000 characters (`inference-moderation`); the history is the current user content of
// this request, so it is cut to fit that as well as the model window. The prompt is checked as context and must fit it too.
export const GUARD_TEXT_LIMIT = 2000;
export function supportHistory(value: unknown): string[] {
    requireValue(Array.isArray(value) && value.length > 0 && value.length <= 100 && value.every(line => typeof line === 'string' && line.trim())
        && value.join('').length <= 10000, 'invalid_request', '请提交有效的客服对话。');
    return value as string[];
}
/** The oldest lines are dropped until the history fits the window left after the prompt and the application's own characters. */
export function supportRequest(history: string[], prompt: string, applicationCharacters = 0) {
    const lines = history.slice();
    const serialize = () => JSON.stringify({ 客服对话记录: lines });
    const available = Math.min(WINDOW - applicationCharacters - prompt.length, GUARD_TEXT_LIMIT);
    let content = serialize();
    while (content.length > available && lines.length > 1) {
        lines.shift();
        content = serialize();
    }
    requireValue(content.length <= available, 'input_limit_exceeded', '本次客服问题过长，请缩短后发送。');
    return { messages: [{ role: 'system', content: prompt }, { role: 'user', content }] };
}
