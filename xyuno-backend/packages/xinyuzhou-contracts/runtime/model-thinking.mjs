// 1212 baseline: fddef8b webapp2/shared/model-thinking.mjs.
const standard = Object.freeze(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const empty = Object.freeze([]);
const levels = new Map([
  ...['qwen4-max', 'qwen3.8-flash', 'deepseek-v4-pro-0813', 'kimi-k3.1-pro-prime'].map(model => [model, standard]),
  ['deepseek-v4.1-flash-1017', Object.freeze([...standard, 'ultra'])],
  ['minimax/minimax-m4', Object.freeze(['low', 'medium', 'high', 'xhigh', 'max'])],
]);
// Actual upstream names from agent/config/lan-text-models.json, not public IDs.
const textOnlyModels = new Set([
  'qwen4-max', 'qwen3.8-flash', 'deepseek-v4.1-flash-1017',
  'minimax/minimax-m4', 'antdigital/ling-3.2-air', '[次]kimi-k3.1-pro',
  'gemini-3.1-pro-preview-c-p', 'gemini-3.8-flash-c-pg', 'gemini-4-argon-c-ep',
]);

export function thinkingLevels(upstreamModel) {
  return levels.get(upstreamModel.toLowerCase()) ?? empty;
}

export function thinkingParameters(level) {
  return { enable_thinking: level !== 'none', reasoning_effort: level };
}

export function isTextOnlyModel(upstreamModel) {
  return textOnlyModels.has(upstreamModel.toLowerCase());
}
