// The old auxiliary endpoint keeps its historical truncation behavior.
export const INNER_OS_LIMIT = 40;
export { INNER_OS_RULE } from './agent-templates.mjs';

// The card declares whether inner OS is available. A conversation may turn
// that capability off for its own future replies without changing the frozen
// work snapshot or previously stored messages.
export function conversationInnerOsEnabled(conversation = {}) {
  const content = conversation.work_snapshot?.content || conversation.content || {};
  return content.innerOs !== false && conversation.chat_options?.inner_os !== false;
}

const markers = /<\s*(\/?)\s*(aside|os)(?=[\s/>]|$)(?:[^>"']|"[^"]*(?:"|$)|'[^']*(?:'|$))*(?:>|$)/gi;

function validatedAside(value) {
  const text = value.trim();
  if (!text || Array.from(text).length > 50 || /[你妳您<>]|\byou(?:r|rs|rself|rselves)?\b/iu.test(text) ||
      /^["'“‘「『（(【*]/u.test(text) || /["'”’」』）)*】]$/u.test(text)) return '';
  return text.match(/^[^。！？.!?；;\n]+[。！？.!?；;]?/u)?.[0].trim() || '';
}

export function limitInnerOs(value = '') {
  const chars = Array.from(String(value).replace(/\r\n?/g, '\n').trim());
  return chars.length > INNER_OS_LIMIT ? chars.slice(0, INNER_OS_LIMIT - 1).join('') + '…' : chars.join('');
}

export function parseInnerOs(output = '', enabled = true, truncate) {
  const source = String(output);
  let cursor = 0, start = 0, invalidBlock = false, malformed = false;
  const visible = [], stack = [], counts = { aside: 0, os: 0 }, first = {};
  for (const match of source.matchAll(markers)) {
    const marker = match[2].toLowerCase();
    if (!stack.length) visible.push(source.slice(cursor, match.index));
    if (!match[1]) {
      counts[marker]++;
      if (!stack.length) { start = match.index + match[0].length; invalidBlock = false; }
      else { invalidBlock = true; malformed = true; }
      if (/\/\s*>$/.test(match[0])) { malformed = true; invalidBlock = true; }
      else stack.push(marker);
    } else if (stack.at(-1) === marker) {
      stack.pop();
      if (!stack.length && counts[marker] === 1 && !invalidBlock && match[0].endsWith('>'))
        first[marker] = source.slice(start, match.index);
    } else { malformed = true; invalidBlock = true; }
    cursor = match.index + match[0].length;
  }
  if (!stack.length) visible.push(source.slice(cursor));
  malformed ||= stack.length > 0 || counts.aside > 1 || counts.os > 1;
  const text = visible.join('').trim();
  const candidate = (counts.aside ? first.aside : !malformed && first.os) || '';
  // Only the original standalone endpoint requests its historical extraction mode.
  const auxiliary = !counts.aside && truncate !== undefined;
  const innerOs = !enabled ? '' : auxiliary
    ? (truncate ? limitInnerOs(candidate) : candidate.trim()) : validatedAside(candidate);
  return { text, innerOs, malformed, rejected: enabled && !auxiliary && Array.from(candidate.trim()).length > 50, changed: text !== source || !!innerOs };
}

export function stripInnerOs(output = '') {
  return parseInnerOs(output, false).text;
}

// Buffer a potential tag prefix until it can be classified. Tag attributes
// are discarded incrementally, including when a provider splits inside them.
export function createInnerOsStream({ hideState = false } = {}) {
  const stack = [];
  const hidden = hideState ? ['aside', 'os', 'state'] : ['aside', 'os'];
  let raw = '', name = '', readingTag = false, closing = false, slash = false, quote = '';
  const recognized = () => hidden.includes(name);
  const closeTag = () => {
    if (closing) { if (stack.at(-1) === name) stack.pop(); }
    else if (!slash) stack.push(name);
    readingTag = false; name = '';
  };
  function project(chunk) {
    let visible = '';
    for (const char of chunk) {
      if (readingTag) {
        if (quote) { if (char === quote) quote = ''; }
        else if (char === '"' || char === "'") { quote = char; slash = false; }
        else if (char === '>') closeTag();
        else if (!/\s/u.test(char)) slash = char === '/';
        continue;
      }
      if (char === '<') {
        if (!stack.length) visible += raw;
        raw = '<'; name = ''; closing = false; slash = false;
        continue;
      }
      if (!raw) { if (!stack.length) visible += char; continue; }
      raw += char;
      if (!name && /\s/u.test(char)) continue;
      if (!name && char === '/' && !closing) { closing = true; continue; }
      if (recognized() && /[\s/>]/u.test(char)) {
        raw = ''; slash = char === '/'; readingTag = true;
        if (char === '>') closeTag();
        continue;
      }
      name += char.toLowerCase();
      if (hidden.some(tag => tag.startsWith(name))) continue;
      if (!stack.length) visible += raw;
      raw = ''; name = '';
    }
    return visible;
  }
  project.finish = () => stack.length || readingTag || recognized() ? '' : raw;
  return project;
}
