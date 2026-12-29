import { CHAT_INPUT_LIMIT } from '../../../../packages/contracts/runtime/context-policy.mjs';
// Exact UTF-16 product-budget formula from context_policy.py. This is a
// creation policy, not a promise about a provider's tokenizer or summary turn.
function pythonRoundOne(value: number) {
  // Python rounds exact half ties to even; toFixed preserves non-tie binary
  // fractions (e.g. 9.35) without rounding an intermediate multiplication.
  if (Number.isInteger(value * 4) && Math.abs(value * 4 % 2) === 1) {
    const lower = Math.floor(value * 10);
    return (lower % 2 ? lower + 1 : lower) / 10;
  }
  return Number(value.toFixed(1));
}
export function resolveQuickContextPolicy(cardChars: number) {
  if (!Number.isFinite(cardChars)) throw new Error('卡片计数必须是有限数字。');
  const cardCharacters = Math.max(0, Math.trunc(cardChars));
  const history = 7694 - cardCharacters;
  const count = Math.min(12, Math.floor((history - 720) / 120));
  const ok = history > 0 && count >= 4;
  return {
    cardCharacters, history, ok,
    recentMessages: ok ? count : 0,
    maxInput: ok ? Math.min(CHAT_INPUT_LIMIT, Math.floor(history * .4)) : 0,
    summaryTrigger: ok ? Math.floor(history * .6) : 0,
    turnsBeforeSummary: ok ? pythonRoundOne((history - count * 120) / 240) : 0,
    reason: ok ? '' : '角色设定剩余空间不足，无法保留至少 4 条消息。请精简角色描述、压缩前后置状态栏，或把样式搬进样式代码后再提交。',
  };
}
