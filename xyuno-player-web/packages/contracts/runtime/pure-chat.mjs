import { parseFragment } from 'parse5';

export const DEFAULT_PURE_CHAT = Object.freeze({ enabled: false, beforeStatus: true, afterStatus: true });
export const PURE_CHAT_LOCKED_TIP = '肥肠抱歉，作者未开启纯聊模式哦~';

export function normalizePureChat(value, fallback = DEFAULT_PURE_CHAT) {
  const source = value && typeof value === 'object' ? value : {};
  const stage = source.stageEnabled ?? source.supplementalDescription ?? fallback?.stageEnabled;
  return {
    enabled: (source.enabled ?? fallback?.enabled) === true,
    beforeStatus: (source.beforeStatus ?? fallback?.beforeStatus) !== false,
    afterStatus: (source.afterStatus ?? fallback?.afterStatus) !== false,
    ...(typeof stage === 'boolean' ? { stageEnabled: stage } : {}),
  };
}

export function effectivePureChat(content = {}, conversationOptions) {
  if (content.pureChat?.enabled !== true) return null;
  return normalizePureChat(conversationOptions?.pure_chat ?? conversationOptions?.pureChat);
}

// A session may choose the narrative style in ordinary chat as well.
export function dialogueMode(content = {}, conversationOptions) {
  const session = normalizePureChat(conversationOptions?.pure_chat ?? conversationOptions?.pureChat);
  const enabled = effectivePureChat(content, conversationOptions)?.enabled === true;
  return { ...session, enabled, stageEnabled: session.stageEnabled ?? content.stageEnabled ?? enabled };
}

export { stagePrompt, pureChatPrompt, platformSection, replyLengthPrompt } from './dialogue-rules.mjs';

function stageText(value) {
  const plain = String(value ?? '').replace(/<[^>]*>/g, '').trim();
  const wrapped = plain.match(/^([（(「])([\s\S]*?)([）)」])$/);
  const open = wrapped?.[1] || '（';
  const close = wrapped?.[3] || (open === '(' ? ')' : open === '「' ? '」' : '）');
  return open + Array.from(wrapped ? wrapped[2] : plain).slice(0, 20).join('') + close;
}

function normalizeStageMarkup(source, enabled) {
  let text = String(source ?? '');
  if (!enabled) return text.replace(/<stage\b[^>]*>[\s\S]*?<\/stage>/gi, '');
  text = text.replace(/<stage\b[^>]*>([\s\S]*?)<\/stage>\s*(<message\b[^>]*>)/gi,
    (_, body, opening) => opening + '<stage>' + stageText(body) + '</stage>');
  text = text.replace(/(<message\b[^>]*>)([\s\S]*?)(<\/message>)\s*<stage\b[^>]*>([\s\S]*?)<\/stage>/gi,
    (_, opening, body, closing, stage) => opening + '<stage>' + stageText(stage) + '</stage>' + body + closing);
  return text.replace(/<stage\b[^>]*>([\s\S]*?)<\/stage>/gi,
    (_, body) => '<stage>' + stageText(body) + '</stage>');
}

// Display projection only. Keep persisted replies intact so switching modes
// restores the original text. Source spans preserve attributes and state JSON.
export function normalizePureChatReply(source, options) {
  const mode = normalizePureChat(options);
  if (!mode.enabled) return String(source ?? '');
  let text = String(source ?? '').replace(/```(?:html)?\s*([\s\S]*?)\s*```/gi, '$1');
  text = normalizeStageMarkup(text, mode.stageEnabled ?? mode.enabled);
  const tree = parseFragment(text, { sourceCodeLocationInfo: true });
  const edits = [], stack = [...tree.childNodes];
  let hasMessage = false;
  while (stack.length) {
    const node = stack.pop(), loc = node.sourceCodeLocation;
    if (node.tagName === 'state') continue;
    if (node.tagName === 'narration' && loc) {
      edits.push([loc.startOffset, loc.endOffset, '']);
      continue;
    }
    if (node.tagName === 'message') {
      hasMessage = true;
      // Only the leading text belongs to supplemental description. Never
      // rewrite quoted dialogue later in the sentence or HTML attributes.
      const first = node.childNodes?.[0];
      if (first?.nodeName === '#text' && first.sourceCodeLocation) {
        const at = first.sourceCodeLocation;
        const leading = text.slice(at.startOffset, at.endOffset).match(/^(\s*)(「[^「」]*」|（[^（）]*）|\([^()]*\))/);
        if (leading) edits.push([at.startOffset, at.startOffset + leading[0].length,
          leading[1] + ((mode.stageEnabled ?? mode.enabled) ? `「${leading[2].slice(1, -1)}」` : '')]);
      }
    }
    if (node.childNodes) stack.push(...node.childNodes);
  }
  for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0]))
    text = text.slice(0, start) + replacement + text.slice(end);
  // Compatibility for old untagged replies, without wrapping state markers
  // or standalone emphasize blocks in a message.
  if (!hasMessage) {
    const stateAt = text.search(/<state\b/i);
    const body = (stateAt < 0 ? text : text.slice(0, stateAt)).trim();
    if (body && !/<[a-z][\w:-]*\b/i.test(body)) {
      const wrapped = `<message>${body}</message>${stateAt < 0 ? '' : text.slice(stateAt)}`;
      return normalizePureChatReply(wrapped, mode);
    }
  }
  return text.trim();
}
