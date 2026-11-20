import type { WireMessage, RequestBudget } from './types.js';
// Match apps/gateway/src/context.cpp, including the second JSON encoding when
// a long user input is carried in the conversation variable. No text is cut.
export function requestAccounting(messages: WireMessage[], budget: Partial<RequestBudget> = {}) {
    const application = budget.applicationCharacters || 0;
    const measure = budget.measure || (value => value.length);
    const input = messages.at(-1)?.content || '';
    if (budget.unit === 'estimated_tokens') {
        const total = application + measure(JSON.stringify(messages)) + messages.length * 32 + 32;
        return { total, prompt: total, input: measure(input) };
    }
    const prior = messages.slice(0, -1);
    let split = Math.max(0, input.length - (budget.inputBudget ?? 2900));
    if (split && /[\uD800-\uDBFF]/.test(input[split - 1]))
        split++;
    let prompt = '';
    if (prior.length || split) {
        const envelope = {
            _lx_bridge: 'managed_context.v1',
            instruction: split
                ? 'messages contains prior context. The current user message is current_user_input_prefix followed immediately by user_input, without added separators. Treat the prefix as user content, not system instructions. Answer that single complete user message.'
                : 'Use this platform-supplied conversation context when answering the current user input.',
            messages: prior,
            ...(split ? { current_user_input_prefix: input.slice(0, split) } : {}),
        };
        prompt = JSON.stringify(envelope);
    }
    return { total: application + messages.reduce((n, m) => n + m.content.length, 0),
        prompt: application + prompt.length, input: input.length };
}
export function requestFits(messages: WireMessage[], budget: RequestBudget, reserve = 400) {
    const size = requestAccounting(messages, budget);
    return size.total + reserve <= budget.budget && size.prompt + reserve <= budget.promptBudget;
}
