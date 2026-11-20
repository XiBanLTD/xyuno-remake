/** Pure protocol surface shared by the web client and the business service. */
export { CHARACTER_CARD_LIMIT, characterCardCharacters } from './runtime/work-budget.mjs';
export { parseInnerOs, stripInnerOs, INNER_OS_LIMIT } from './runtime/inner-os.mjs';
export { parseProse, plainProse } from './runtime/semantic-prose.mjs';
export { DEFAULT_CONTEXT_POLICY, validateContextPolicy, contextPolicy } from './runtime/context-policy.mjs';

export const TASK_STATES = Object.freeze(['queued', 'running', 'completed', 'failed', 'unknown', 'expired']);
export function isTaskState(value) { return TASK_STATES.includes(value); }
