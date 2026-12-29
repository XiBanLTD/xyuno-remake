// Display metadata only: never included in the model's context or card budget.
export const DEFAULT_THINKING_PHRASES = Object.freeze([
  '正在轻轻眨眼', '低头沉思中', '正在抬眼望来', '指尖轻点中', '正在侧耳倾听',
  '缓缓点头中', '正在稍稍歪头', '轻抿嘴角中', '正在凝神注视', '垂眸思索中',
  '正在调整呼吸', '微微侧身中', '正在望向远处', '轻轻托腮中', '正在揉手',
  '整理衣角中', '正在舒展眉头', '轻声叹息中', '正在慢慢抬头', '静静等候中',
]);
export const THINKING_PHRASES_INSTRUCTION = 'thinkingPhrases 为独立数组：输出20条符合该角色身体、性格与场景的正在做的小动作短句，互不重复。每条必须使用“正在……”或“……中”的句式，例如“正在翻阅书页”“低头沉思中”；两种句式都要使用，不要叠成“正在……中”。每条不超过8个字（含句式前后缀及标点），不要引号内容、编号、标签或换行。';
export function validThinkingPhrases(value) {
  return Array.isArray(value) && value.length === 20 && new Set(value).size === 20 &&
    value.every(text => typeof text === 'string' && text.trim() === text && text.length > 0 &&
      Array.from(text).length <= 8 && !/[<>"'“”‘’\u0000-\u001f\u007f]/u.test(text) && !/^\d+[.、：:]/u.test(text));
}
export function thinkingPhrases(value) {
  return [...(validThinkingPhrases(value) ? value : DEFAULT_THINKING_PHRASES)];
}
export function shuffleThinkingPhrases(value, previous = '', random = Math.random) {
  // Old cards remain valid and unchanged in storage. Adapt only the display,
  // preserving the full action even when its new prefix takes it over 8 chars.
  const normalized = thinkingPhrases(value).map(text =>
    /^(?:正在).+|.+中$/u.test(text) ? text : `正在${text}`);
  const result = [...new Set([...normalized, ...DEFAULT_THINKING_PHRASES])].slice(0, 20);
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  if (result[0] === previous) [result[0], result[1]] = [result[1], result[0]];
  return result;
}
