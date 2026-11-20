// Shared pure-chat mode contract. The card setting is copied into a
// conversation snapshot; a session override is applied by the planner.
export const DEFAULT_PURE_CHAT = Object.freeze({
  enabled: false,
  supplementalDescription: true,
  beforeStatus: true,
  afterStatus: true,
});

export function normalizePureChat(value, fallback = DEFAULT_PURE_CHAT) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_PURE_CHAT;
  const newlyEnabled = source.enabled === true;
  return {
    enabled: source.enabled === undefined ? !!base.enabled : newlyEnabled,
    // Enabling pure chat starts with all three optional presentation slots on.
    // Explicit false remains an intentional user choice and is never replaced.
    supplementalDescription: source.supplementalDescription === undefined
      ? (newlyEnabled ? true : !!base.supplementalDescription)
      : source.supplementalDescription === true,
    beforeStatus: source.beforeStatus === undefined
      ? (newlyEnabled ? true : !!base.beforeStatus)
      : source.beforeStatus === true,
    afterStatus: source.afterStatus === undefined
      ? (newlyEnabled ? true : !!base.afterStatus)
      : source.afterStatus === true,
  };
}

export function effectivePureChat(content = {}, conversationOptions) {
  const card = normalizePureChat(content.pureChat);
  if (!conversationOptions || typeof conversationOptions !== 'object') return card;
  const override = conversationOptions.pureChat ?? conversationOptions.pure_chat;
  return normalizePureChat(override, card);
}

export function pureChatPrompt(options) {
  const mode = normalizePureChat(options);
  if (!mode.enabled) return '';
  return [
    '【纯聊模式】',
    '本轮只生成角色对白，不生成 narration、scene 或其他独立旁白。对白必须放在 <message speaker="角色名">...</message> 中。',
    mode.supplementalDescription
      ? '允许在对白气泡内使用少量角括号「」，「」内只能写角色动作或少量现场描写，「」外只能写角色实际说出的对白；不要写心理独白、解释或长段落。'
      : '不要在对白中使用角括号动作或场景描写，只保留角色实际说出的对白。',
    '状态变化仍只能通过已有的 <state> JSON patch 输出；不要生成状态栏 HTML、CSS 或展示模板。',
  ].join('\n');
}

// Keep state patches for the existing variable parser while normalizing the
// visible answer. This is deliberately shared by both backend mirrors.
export function normalizePureChatReply(source, options) {
  const mode = normalizePureChat(options);
  if (!mode.enabled) return String(source ?? '');
  let text = String(source ?? '').replace(/```(?:html)?\s*([\s\S]*?)\s*```/gi, '$1');
  const states = [];
  text = text.replace(/<state\b[^>]*>[\s\S]*?<\/state\s*>/gi, match => {
    const key = `\u0000PURE_STATE_${states.length}\u0000`;
    states.push(match); return key;
  });
  // Preserve a single unterminated state marker at the tail while wrapping
  // plain replies in <message>. The backend still parses and validates the
  // JSON; malformed or non-tail markers are not repaired here.
  const openings = [...text.matchAll(/<state\b[^>]*>/gi)];
  const closings = [...text.matchAll(/<\/state\s*>/gi)];
  if (openings.length === 1 && closings.length === 0) {
    const opening = openings[0];
    const key = `\u0000PURE_STATE_${states.length}\u0000`;
    states.push(text.slice(opening.index));
    text = text.slice(0, opening.index) + key;
  }
  // Narration is intentionally removed rather than merely hidden in CSS.
  text = text.replace(/<\s*(narration|scene|status|emphasize)\b[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, '');
  text = text.replace(/<\s*\/?(?:narration|scene|status|emphasize)\b[^>]*>/gi, '');
  const supplemental = /(?:「[^「」\r\n]{0,120}」|（[^（）\r\n]{0,120}）|\((?!\s*\d)[^()\r\n]{0,120}\))/g;
  if (mode.supplementalDescription)
    text = text.replace(supplemental, value => `「${value.slice(1, -1)}」`);
  else
    text = text.replace(supplemental, '');
  const hasMessage = /<message\b[^>]*>/i.test(text);
  const visible = text.replace(/\u0000PURE_STATE_\d+\u0000/g, '').trim();
  if (!hasMessage && visible) {
    const trailing = text.match(/(?:\u0000PURE_STATE_\d+\u0000)+\s*$/)?.[0] || '';
    const body = text.slice(0, text.length - trailing.length).trim();
    text = `<message>${body}</message>${trailing}`;
  }
  for (let i = 0; i < states.length; i++) text = text.replace(`\u0000PURE_STATE_${i}\u0000`, states[i]);
  return text.trim();
}
