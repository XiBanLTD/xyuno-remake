const standard = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const levels = new Map([
  ...['qwen4-max','qwen3.8-flash','deepseek-v4-pro-0813'].map(model => [model, standard]),
  ['deepseek-v4.1-flash-1017', [...standard, 'ultra']],
]);

export function thinkingLevels(model) {
  return levels.get(String(model).toLowerCase()) ?? [];
}

export function thinkingParameters(level) {
  return {enable_thinking:level !== 'none', reasoning_effort:level};
}
