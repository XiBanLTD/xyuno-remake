import { Parser, parseFragment } from 'parse5';
import { stripInnerOs } from './inner-os.mjs';

const SEMANTIC_TAGS = new Set(['message', 'narration', 'scene', 'emphasize', 'status', 'charname', 'think']);
const TEXT_TAGS = new Set(['p', 'span', 'br', 'strong', 'em', 'small', 'blockquote', 'ul', 'ol', 'li', 'details', 'summary', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
// Historical context/TTS projection remains tolerant; new model markup uses
// only the contract whitelist and never inherits author attributes.
const LEGACY_TEXT_TAGS = new Set([...TEXT_TAGS, 'div', 'section', 'article', 'b', 'i']);
const unfence = text => String(text ?? '').replace(/^\s*```(?:html)?\s*\n([\s\S]*?)\n```\s*$/i, '$1');
// Declarations are authoring metadata, never visible prose. Keeping this in
// the same high-priority discard set as state/script also prevents the
// declaration JSON from being unwrapped by the tolerant unknown-tag branch.
const DISCARD_TAGS = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'state', 'variables']);
const ASSET_ID = /^asset_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const escape = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const attrs = (node) => Object.fromEntries((node.attrs || []).map((a) => [a.name, a.value]));

// The body has already passed through the caller's renderer; the label is
// raw author/model text and must never create markup in the disclosure.
export function renderNamedBlock(tag, body, label) {
  return tag === 'charname'
    ? `<span class="xyuno-message-charname">${body}</span>`
    : `<details class="xyuno-think"><summary>${escape(label?.trim() || '思考')}</summary>${body}</details>`;
}

const proseClasses = new Map([
  ['message', 'xyuno-message xyuno-message-bubble'],
  ['narration', 'xyuno-narration xyuno-message-narration'],
  ['emphasize', 'xyuno-emphasize xyuno-message-emphasize'],
  ['scene', 'xyuno-scene'], ['status', 'xyuno-status'],
]);
export function semanticClass(tag, pureChat = false) {
  return (proseClasses.get(tag) || '') + (tag === 'message' && pureChat ? ' xyuno-message-bubble-vc' : '');
}

export function messageSpeaker(node, options = {}) {
  if (node.tagName !== 'message') return '';
  const { who, speaker } = attrs(node);
  const name = who?.trim() || speaker?.trim() || '';
  const character = options.character || options.protagonist?.name;
  return (!options.multiCharacter && character && /^\{\{\s*char\s*\}\}$/.test(name) ? character.trim() : name).slice(0, 80);
}

export function showsProtagonistAvatar(speaker, protagonist, multiCharacter) {
  if (!protagonist) return false;
  return speaker ? !!protagonist.name && isProtagonistSpeaker(speaker, protagonist.name) : !multiCharacter;
}

function sourceText(node, source) {
  const loc = node.sourceCodeLocation;
  return loc ? source.slice(loc.startOffset, loc.endOffset) : '';
}

// Some model replies abbreviate </narration> as </n>. Repair only an actual
// end-tag token directly closing an HTML narration node. The tree builder
// keeps comments, quoted attributes, raw text and foreign content out of this
// recovery; user messages and the stored source are never rewritten.
class ProseParser extends Parser {
  onStartTag(token) {
    const current = this.openElements.current;
    if (this.repairNarration && current?.tagName === 'narration' &&
        current.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
        (token.tagName === 'message' || token.tagName === 'narration')) {
      this.openElements.pop();
    }
    super.onStartTag(token);
  }
  onEndTag(token) {
    const current = this.openElements.current;
    if (token.tagName === 'n' && current?.tagName === 'narration' &&
        current.namespaceURI === 'http://www.w3.org/1999/xhtml') {
      token = { ...token, tagName: 'narration' }; // Both custom tags have UNKNOWN tagID.
    }
    super.onEndTag(token);
  }
}
function image(node) {
  if (node.tagName !== 'img' || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return null;
  const attributes = attrs(node), assetId = attributes['data-asset-id'];
  if (ASSET_ID.test(assetId || '')) return { kind: 'image', assetId, alt: (attributes.alt || '').slice(0, 200) };
  const src = safeImageUrl(attributes.src);
  return src ? { kind: 'image', src, alt: (attributes.alt || '').slice(0, 200) } : null;
}
function inline(text) {
  if (text.length > 2000) text = text.replace(/([。！？；，,.!?;:])/g, '$1\u200b');
  return text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map((part) =>
    part.startsWith('**') && part.endsWith('**')
      ? { kind: 'strong', text: part.slice(2, -2) }
      : { kind: 'text', text: part });
}
function paragraphs(text) {
  return text.split(/\n\s*\n/).filter(Boolean).map((part) => ({
    kind: 'paragraph', dialogue: /^[“「『"]|^[^：:\n]{1,12}[：:]/.test(part), children: inline(part),
  }));
}
// Unknown ordinary containers are unwrapped within the existing depth bound. Incomplete known tags remain escaped text;
// streamed-tail closing is deliberately outside this rendering contract.
function nodes(children, source, options, depth = 0, inlineFlow = false) {
  const output = [];
  let pending = '';
  const flush = () => { if (inlineFlow ? pending : pending.trim()) output.push(...(inlineFlow ? inline(pending) : paragraphs(pending))); pending = ''; };
  for (const child of children || []) {
    if (child.nodeName === '#text') { pending += child.value; continue; }
    if (child.nodeName === '#comment') continue;
    if (DISCARD_TAGS.has(child.tagName) || (!options.opening && child.tagName === 'aside')) continue;
    const picture = image(child);
    if (picture) { flush(); output.push(picture); continue; }
    const loc = child.sourceCodeLocation;
    if (depth < 64 && TEXT_TAGS.has(child.tagName) && child.namespaceURI === 'http://www.w3.org/1999/xhtml') {
      if (child.tagName !== 'br' && (!loc?.startTag || !loc?.endTag)) { pending += sourceText(child, source); continue; }
      flush();
      output.push({ kind: 'element', tag: child.tagName, ...(child.tagName === 'details' && Object.hasOwn(attrs(child), 'open') ? { open: true } : {}), children: nodes(child.childNodes, source, options, depth + 1, true) });
      continue;
    }
    if (depth < 16 && SEMANTIC_TAGS.has(child.tagName) && loc?.startTag && loc?.endTag &&
        child.namespaceURI === 'http://www.w3.org/1999/xhtml') {
      flush();
      const speaker = messageSpeaker(child, options);
      const label = child.tagName === 'think' ? attrs(child).label : undefined;
      output.push({ kind: child.tagName, ...(speaker ? { speaker } : {}), ...(label ? { label } : {}),
        children: nodes(child.childNodes, source, options, depth + 1, ['emphasize', 'charname'].includes(child.tagName)) });
    } else {
      // Invalid resource elements are intentionally omitted. Only a validated
      // HTTPS image src can reach the renderer; unsafe resource URLs never do.
      if (SEMANTIC_TAGS.has(child.tagName)) pending += sourceText(child, source);
      else if (child.tagName !== 'os' && depth < 64 && child.namespaceURI === 'http://www.w3.org/1999/xhtml') {
        flush(); output.push(...nodes(child.childNodes, source, options, depth + 1, inlineFlow));
      }
    }
  }
  flush();
  return output;
}

export function parseProse(text, options = {}) {
  const source = options.semantic ? unfence(text) : String(text ?? '');
  if (!options.semantic) return paragraphs(source);
  return nodes(modelFragment(source, true).childNodes, source, options);
}

export function modelFragment(source, locations = false, repairNarration = false) {
  const parser = ProseParser.getFragmentParser(null, { sourceCodeLocationInfo: locations });
  parser.repairNarration = repairNarration;
  parser.tokenizer.write(source, true);
  return parser.getFragment();
}

// Display only complete top-level prose while the rest of the reply is streaming.
export function completedReplyProse(text) {
  const source = text.split(/<state\b/i, 1)[0];
  let end = 0;
  for (const node of modelFragment(source, true, true).childNodes) {
    const loc = node.sourceCodeLocation;
    if (!loc) continue;
    if (node.nodeName === '#text') {
      const raw = source.slice(loc.startOffset, loc.endOffset);
      for (const gap of raw.matchAll(/\r?\n(?:[ \t]*\r?\n)+/g)) end = loc.startOffset + gap.index + gap[0].length;
    } else if (loc.endTag && ['p','message','narration','stage','scene','div'].includes(node.tagName)) {
      end = loc.endOffset;
    }
  }
  return source.slice(0, end).trimEnd();
}

function safeImageUrl(value) {
  if (typeof value !== 'string' || /[\u0000-\u0020\\]/.test(value)) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}
// Accept only the complete leading name of a middle-dot full name, not
// arbitrary substrings, family names, or a different full name sharing it.
// Self-contained: the same predicate is serialized into sandboxed frames.
export function isProtagonistSpeaker(value, protagonist) {
  const spoken = String(value || '').trim().normalize('NFC');
  const full = String(protagonist || '').trim().normalize('NFC');
  if (!spoken || !full || spoken === full) return true;
  const parts = full.split(/[·・]/).map(part => part.trim());
  return parts.length > 1 && parts.every(Boolean) && Array.from(parts[0]).length >= 2 && spoken === parts[0];
}

function html(nodes, options) {
  const { assetUrls = {}, unavailableLabel, messageTag, protagonist, forceAvatar, multiCharacter } = options;
  return nodes.map((node) => {
    if (node.kind === 'text') return escape(node.text);
    if (node.kind === 'strong') return `<strong>${escape(node.text)}</strong>`;
    if (node.kind === 'image') {
      const url = node.src || safeImageUrl(assetUrls[node.assetId]);
      const source = node.src ? `src="${escape(url)}"` : `data-asset-id="${escape(node.assetId)}" src="${escape(url)}"`;
      return url ? `<figure class="xyuno-image"><img ${source} alt="${escape(node.alt)}" loading="lazy" decoding="async" referrerpolicy="no-referrer"></figure>`
        : unavailableLabel ? `<span class="xyuno-image-placeholder" role="img" aria-label="${escape(node.alt || '图片暂不可用')}"><span>${escape(node.alt)}</span><small>${escape(unavailableLabel)}</small></span>`
        : `<span class="xyuno-image-unavailable" role="img" aria-label="${escape(node.alt || '图片暂不可用')}">${escape(node.alt || '图片暂不可用')}</span>`;
    }
    const body = html(node.children || [], options);
    if (node.kind === 'charname' || node.kind === 'think') return renderNamedBlock(node.kind, body, node.label);
    if (node.kind === 'element' && TEXT_TAGS.has(node.tag)) return node.tag === 'br' ? '<br>' : `<${node.tag}${node.open ? ' open' : ''}>${body}</${node.tag}>`;
    if (node.kind === 'paragraph') return `<p${node.dialogue ? ' class="xyuno-dialogue"' : ''}>${body}</p>`;
    if (node.kind !== 'message') {
      const tag = node.kind === 'emphasize' ? 'span' : 'div';
      return `<${tag} class="${semanticClass(node.kind)}">${body}</${tag}>`;
    }
    const name = escape(node.speaker || '');
    const speaker = name ? `<span class="xyuno-speaker">${name}</span>` : '';
    const attributes = name ? ` speaker="${name}" data-who="${name}"` : '';
    const tag = messageTag === 'message' ? 'message' : 'div';
    let avatar = '';
    if (showsProtagonistAvatar(node.speaker, protagonist, multiCharacter) && (forceAvatar === true || !body.includes('<img'))) {
      const url = safeImageUrl(protagonist.url);
      avatar = `<span class="xyuno-default-avatar" aria-hidden="true">${url ? `<img data-main-avatar="true"${protagonist.assetId ? ` data-asset-id="${escape(protagonist.assetId)}"` : ''} src="${escape(url)}" alt="" referrerpolicy="no-referrer">` : escape((protagonist.name || '角').slice(0,1))}</span>`;
    }
    return `<${tag} class="xyuno-message xyuno-message-bubble${options.pureChat ? ' xyuno-message-bubble-vc' : ''}${avatar ? ' xyuno-with-avatar' : ''}"${attributes}>${avatar}${speaker}${body}</${tag}>`;
  }).join('');
}
export function renderProse(text, options = {}) {
  if (options.opening) {
    text = openingProse(text);
    if (isPlainOpening(text)) return text ? '<p>' + escape(text).replace(/\r\n?|\n/g, '<br>') + '</p>' : '';
  }
  return html(parseProse(text, options), options);
}
export function isPlainOpening(text) {
  return !/<(?:[a-z!?]|\/[a-z])/i.test(text);
}
export function openingProse(text = '') {
  return stripInnerOs(text);
}

export function plainProse(text, { imageDescriptions = true, preserveMessages = false } = {}) {
  const source = unfence(text);
  const output = [];
  const stack = [...parseFragment(source, { sourceCodeLocationInfo: true }).childNodes].reverse();
  while (stack.length) {
    const node = stack.pop();
    if (typeof node === 'string') { output.push(node); continue; }
    if (node.nodeName === '#text') {
      output.push(node.value.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/<\/?(?:message|narration|scene|emphasize|status)\b[^>]*$/gi, ''));
      continue;
    }
    if (node.nodeName === '#comment' || DISCARD_TAGS.has(node.tagName) || node.tagName === 'aside' || node.tagName === 'os') continue;
    const picture = image(node);
    if (picture) { if (imageDescriptions && picture.alt) output.push(`\n[图片：${picture.alt}]\n`); continue; }
    if (node.tagName === 'img') continue;
    if ((SEMANTIC_TAGS.has(node.tagName) || LEGACY_TEXT_TAGS.has(node.tagName)) && node.namespaceURI === 'http://www.w3.org/1999/xhtml') {
      const speaker = messageSpeaker(node);
      if (preserveMessages && node.tagName === 'message') {
        output.push(speaker ? `<message speaker="${escape(speaker)}">` : '<message>');
        stack.push('</message>\n\n', ...[...(node.childNodes || [])].reverse());
        continue;
      }
      if (speaker) output.push(`${speaker}：`);
      stack.push(['span','strong','b','em','i','small','charname'].includes(node.tagName) ? '' : '\n\n', ...[...(node.childNodes || [])].reverse());
      continue;
    }
    stack.push(...[...(node.childNodes || [])].reverse());
  }
  return output.join('').replace(/\n{3,}/g, '\n\n').trim();
}

export function openingReference(content) {
  if (typeof content?.opening !== 'string') return '';
  const source = stripInnerOs(content.opening);
  if (content.presentation?.lumeowDialogue === true) {
    const nodes = parseFragment(source).childNodes.filter(node => node.nodeName !== '#text' || node.value.trim());
    // A saved semantic opening can also be replaced with plain prose in the editor.
    if (nodes.length && nodes.every(node => ['message','narration','emphasize'].includes(node.tagName) &&
        node.childNodes.every(child => child.nodeName === '#text'))) {
      return nodes.map(node => {
        const speaker = messageSpeaker(node);
        const body = node.childNodes.map(child => child.value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')).join('');
        return '<' + node.tagName + (speaker ? ' speaker="' + escape(speaker) + '"' : '') +
          '>' + body + '</' + node.tagName + '>';
      }).join('\n');
    }
  }
  return plainProse(source, {imageDescriptions:false});
}

// The creation transaction inserts the opening at seq 1 without a request.
// Later identical dialogue and generated alternatives remain ordinary history.
export function isSnapshotOpening(message, content) {
  return message?.seq === 1 && message.role === 'assistant' && message.active !== false &&
    !message.request_id && !message.generation_request_id && !!content?.opening && message.content === content.opening;
}

export function proseAssetIds(text) {
  const ids = new Set();
  const visit = (items) => { for (const node of items) { if (node.kind === 'image' && node.assetId) ids.add(node.assetId); if (node.children) visit(node.children); } };
  visit(parseProse(text, { semantic: true }));
  return [...ids];
}
export const semanticAssetIds = proseAssetIds;

/** A small image catalogue for a validated work snapshot, never HTML/CSS. */
export function imageManifest(sources, limit = 8) {
  const images = new Map();
  const maximum = Math.max(0, Math.min(8, Number.isFinite(limit) ? Math.floor(limit) : 8));
  for (const source of sources || []) {
    if (typeof source !== 'string') continue;
    const stack = [...parseFragment(source).childNodes].reverse();
    while (stack.length) {
      const node = stack.pop();
      if (DISCARD_TAGS.has(node.tagName)) continue;
      const picture = image(node);
      if (picture?.assetId && !images.has(picture.assetId)) {
        images.set(picture.assetId, { assetId: picture.assetId, alt: picture.alt.slice(0, 60) });
        if (images.size >= maximum) return maximum ? [...images.values()] : [];
      }
      for (let i = (node.childNodes?.length || 0) - 1; i >= 0; i--) stack.push(node.childNodes[i]);
    }
  }
  return [...images.values()];
}

export function filterSemanticImages(text, allowedIds) {
  const source = String(text ?? ''), allowed = new Set(allowedIds || []), spans = [], removedIds = new Set();
  const stack = [...parseFragment(source, { sourceCodeLocationInfo: true }).childNodes];
  while (stack.length) {
    const node = stack.pop(), picture = image(node);
    if (picture?.assetId && !allowed.has(picture.assetId) && node.sourceCodeLocation) {
      spans.push([node.sourceCodeLocation.startOffset, node.sourceCodeLocation.endOffset]);
      removedIds.add(picture.assetId);
    }
    for (const child of node.childNodes || []) stack.push(child);
  }
  let result = source;
  for (const [start, end] of spans.sort((a, b) => b[0] - a[0])) result = result.slice(0, start) + result.slice(end);
  return { text: result, removedIds: [...removedIds] };
}

// Shared with the iframe renderer so previews and ordinary messages keep the
// same geometry. Replaceable defaults have zero specificity so author layout wins.
// Colors inherit the host's theme rather than authoring a theme.
export const SEMANTIC_PROSE_CSS = `
:where(.xyuno-prose .xyuno-message:not(.xyuno-opening-dialogue)){display:table;max-width:95%;margin:12px 0;padding:10px 13px;border:1px solid color-mix(in srgb,currentColor 14%,transparent);border-radius:14px;background:color-mix(in srgb,currentColor 5%,transparent)}
.xyuno-prose .xyuno-message.xyuno-with-avatar{position:relative;display:table;margin-left:44px;max-width:calc(95% - 44px)}
.xyuno-prose .xyuno-default-avatar{position:absolute;left:-44px;top:0;width:36px;height:36px;display:grid;place-items:center;overflow:hidden;border-radius:50%;background:var(--surface);color:var(--ink);font-size:.9em}
.xyuno-prose .xyuno-default-avatar img{display:block;width:100%;height:100%;max-width:none;object-fit:cover;border-radius:50%}
:where(.xyuno-prose .xyuno-message p),:where(.xyuno-prose .xyuno-narration p),:where(.xyuno-prose .xyuno-scene p),:where(.xyuno-prose .xyuno-status p),:where(.xyuno-prose .xyuno-emphasize p){margin:0;white-space:pre-wrap}:where(.xyuno-prose .xyuno-message p:last-child),:where(.xyuno-prose .xyuno-narration p:last-child),:where(.xyuno-prose .xyuno-scene p:last-child),:where(.xyuno-prose .xyuno-status p:last-child),:where(.xyuno-prose .xyuno-emphasize p:last-child){margin-bottom:0}
:where(.xyuno-prose .xyuno-scene){margin:14px 0;padding:7px 0;border-bottom:1px solid color-mix(in srgb,currentColor 16%,transparent);font-size:.86em;opacity:.75}:where(.xyuno-prose .xyuno-emphasize){white-space:pre-wrap;font-weight:650;color:var(--prose-accent,var(--accent,currentColor))}
:where(.xyuno-prose .xyuno-status){margin:12px 0;padding:10px 12px;border:1px solid color-mix(in srgb,currentColor 14%,transparent);border-radius:10px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-variant-numeric:tabular-nums;font-size:.9em}.xyuno-prose .xyuno-speaker{display:none;margin-bottom:5px;font-size:.78em;font-weight:650;opacity:.7}
.xyuno-prose .xyuno-image{margin:14px 0}.xyuno-prose .xyuno-image img{display:block;max-width:100%;height:auto;border-radius:10px}.xyuno-prose .xyuno-image-unavailable{display:block;margin:12px 0;font-size:.85em;opacity:.65}
`;
export const semanticStyles = SEMANTIC_PROSE_CSS;
