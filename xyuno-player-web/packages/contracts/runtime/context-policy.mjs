// Client-safe counterpart of the server context policy. It has no database,
// filesystem or backend imports and is therefore safe to ship in the browser.
export const DEFAULT_CONTEXT_POLICY = Object.freeze({
  compressionTrigger: 0.8,
  compressionTarget: 0.6,
  recentTurns: 4,
});
// Hard cap for one text message. Context allocation remains larger so history
// and fixed character data can still be planned independently.
export const CHAT_INPUT_LIMIT = 800;
const keys = new Set([...Object.keys(DEFAULT_CONTEXT_POLICY), 'recentMessages', 'maxInput', 'summaryTrigger']);
function invalid(message) { const error = new Error(message); error.code = 'invalid_context_policy'; throw error; }
export function validateContextPolicy(value) {
  if (value == null) return { ...DEFAULT_CONTEXT_POLICY };
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('contextPolicy 必须是对象。');
  for (const key of Object.keys(value)) if (!keys.has(key)) invalid(`contextPolicy 不支持字段：${key}。`);
  const result = { ...DEFAULT_CONTEXT_POLICY };
  for (const field of ['maxInput', 'summaryTrigger']) {
    if (value[field] !== undefined) {
      if (!Number.isSafeInteger(value[field]) || value[field] < 1 || value[field] > 100000) invalid(`${field} 必须是 1 到 100000 之间的整数。`);
      result[field] = value[field];
    }
  }
  if (value.recentMessages !== undefined) {
    if (!Number.isSafeInteger(value.recentMessages) || value.recentMessages < 1 || value.recentMessages > 30) invalid('recentMessages 必须是 1 到 30 之间的整数。');
    result.recentMessages = value.recentMessages;
  }
  if (value.compressionTrigger !== undefined) {
    if (typeof value.compressionTrigger !== 'number' || !Number.isFinite(value.compressionTrigger) || value.compressionTrigger < 0.6 || value.compressionTrigger > 0.95) invalid('compressionTrigger 必须在 0.6 到 0.95 之间。');
    result.compressionTrigger = value.compressionTrigger;
  }
  // Keep legacy trigger-only policies valid with the larger default target.
  if (value.compressionTarget === undefined && result.compressionTarget >= result.compressionTrigger)
    result.compressionTarget = 0.5;
  if (value.compressionTarget !== undefined) {
    if (typeof value.compressionTarget !== 'number' || !Number.isFinite(value.compressionTarget) || value.compressionTarget < 0.3 || value.compressionTarget > 0.8) invalid('compressionTarget 必须在 0.3 到 0.8 之间。');
    result.compressionTarget = value.compressionTarget;
    // Preserve target-only legacy policies that used the old 90% trigger.
    if (value.compressionTrigger === undefined && result.compressionTarget >= result.compressionTrigger)
      result.compressionTrigger = 0.9;
  }
  if (value.recentTurns !== undefined) {
    if (!Number.isSafeInteger(value.recentTurns) || value.recentTurns < 1 || value.recentTurns > 20) invalid('recentTurns 必须是 1 到 20 之间的整数。');
    result.recentTurns = value.recentTurns;
  }
  if (result.compressionTarget >= result.compressionTrigger) invalid('compressionTarget 必须小于 compressionTrigger。');
  return result;
}
// The route can override only these three controls. Card-specific input and
// history-count limits stay attached to the work. A reader override wins.
export function compressionPolicyError(value) {
  if (value === undefined) return '';
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== 3 || !Object.keys(DEFAULT_CONTEXT_POLICY).every(key => Object.hasOwn(value, key) && Number.isFinite(value[key])))
    return '请同时设置压缩触发比例、目标比例和保留轮数。';
  try { validateContextPolicy(value); } catch (error) { return error.message; }
  return '';
}
export function contextPolicy(snapshot, modelPolicy) {
  const direct = snapshot && typeof snapshot === 'object' && Object.keys(snapshot).some(key => keys.has(key)) && !('content' in snapshot) && !('work_snapshot' in snapshot) && !('contextPolicy' in snapshot) ? snapshot : undefined;
  const session = snapshot?.work_snapshot?.context_policy ?? snapshot?.context_policy;
  const policy = validateContextPolicy(direct ?? session ?? snapshot?.work_snapshot?.content?.contextPolicy ?? snapshot?.content?.contextPolicy ?? snapshot?.contextPolicy);
  return modelPolicy && !session && !direct ? validateContextPolicy({ ...policy, ...modelPolicy }) : policy;
}
