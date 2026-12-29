import { layoutText, layout } from './opening-layout.mjs';
import { authoredXmlPanel } from './xml-panels.mjs';
import { parseFragment } from 'parse5';
import { characterNameOf, isMultiCharacterCard } from './character-contract.mjs';
import { isPlainOpening, messageSpeaker } from './semantic-prose.mjs';

// Unified authoring pairs top-level prose with display elements. Only prose
// belongs in a prompt; the existing variables schema carries declarations.
export function statusPromptRule(content, field) {
  const source = content?.[field];
  if (typeof source !== 'string') return '';
  if (content.statusBarMode !== 'unified' || !/[<&]/.test(source)) return source;

  // The editor consumes declarations separately from the XML template.
  const xml = authoredXmlPanel(source.replace(/<variables\s*>[\s\S]*?<\/variables\s*>/gi,''));
  if (xml) return xml.rules;
  const { childNodes } = parseFragment(source, { sourceCodeLocationInfo: true });
  const rules = [];
  let end = 0;
  for (const node of childNodes) {
    const loc = node.sourceCodeLocation;
    // HTML repairs (e.g. foster parenting in tables) can promote display
    // text to the root. Ambiguous source ownership must not become a rule.
    if (!loc || loc.startOffset < end || source.slice(end, loc.startOffset).trim()) return '';
    if (node.nodeName === '#text') {
      if (/<[a-z!/?]/i.test(source.slice(loc.startOffset, loc.endOffset))) return '';
      if (node.value.trim()) rules.push(node.value.trim());
    }
    end = loc.endOffset;
  }
  return source.slice(end).trim() ? '' : rules.join('\n');
}

export const STYLE_PLACEMENT_MESSAGE = '禁止包含 <style>、静态 style 属性、<font>、<center> 等美化写法。请将美化移到「样式代码」；此处仅保留内容、结构和变量绑定。';
export const OPENING_FORMAT_MESSAGE = '开场白可用文字、对白和状态栏支持的布局。请保留可读正文，检查标签闭合，将静态样式移到「样式代码」。';

// Convert only author-entered layout markup. Never reinterpret escaped text
// as markup or accept browser repairs that discard part of the source.
export function normalizeOpening(source = '') {
  if (layout.test(source) && inspect(source).valid) return source;
  if (!/<(?:div|p|br)(?=[\s/>])/i.test(source)) return source;
  let broken = false;
  const tree = parseFragment(source, { sourceCodeLocationInfo: true, onParseError: () => { broken = true; } });
  const parts = [];
  let boundary = false;
  function append(text) {
    if (!text) return;
    if (boundary && !text.startsWith('\n') && !parts.at(-1).endsWith('\n')) parts.push('\n');
    parts.push(text);
    boundary = false;
  }
  function visit(nodes, start, end, semantic = false, depth = 0) {
    const initial = parts.length;
    if (depth > 64) return false;
    for (const node of nodes) {
      const loc = node.sourceCodeLocation;
      if (!loc || loc.startOffset !== start) return false;
      start = loc.endOffset;
      const tag = node.tagName;
      if (node.nodeName === '#text') {
        append(source.slice(loc.startOffset, loc.endOffset));
      } else if (!loc.startTag || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
        return false;
      } else if (tag === 'br') {
        append('\n');
      } else {
        const block = tag === 'div' || tag === 'p';
        if (!loc.endTag || (!block && (semantic || !['message','narration','emphasize'].includes(tag)))) return false;
        if (block) boundary = boundary || parts.length > initial;
        else append(source.slice(loc.startOffset, loc.startTag.endOffset));
        if (!visit(node.childNodes, loc.startTag.endOffset, loc.endTag.startOffset, semantic || !block, depth + 1)) return false;
        if (block) boundary = parts.length > 0;
        else { boundary = false; append(source.slice(loc.endTag.startOffset, loc.endOffset)); }
      }
    }
    return start === end;
  }
  if (broken || !visit(tree.childNodes, 0, source.length)) return source;
  const result = parts.join('');
  return result.trim() && inspectCanonicalOpening(result).valid ? result : source;
}

// Keep the persisted first message identical to an unstyled opening.
export function splitOpeningLayout(content) {
  const opening = layoutText(content.opening);
  if (!opening) return content;
  return { ...content, opening, presentation: {
    ...content.presentation, version: 2, runtime: 'isolated', openingHtml: content.opening,
  } };
}

export function inspectOpening(source, role) {
  const text = layoutText(source);
  if (text && inspect(source).valid) return inspectCanonicalOpening(text, role);
  return inspectCanonicalOpening(normalizeOpening(String(source || '')), role);
}

// Source locations also detect discarded stray end tags and browser-repaired
// markup. Reading old snapshots never invokes this authoring-only check.
function inspectCanonicalOpening(source, role) {
  source = String(source || '');
  if (isPlainOpening(source)) return { valid: true, message: '', issues: [], speakerNotice: '' };
  const issues = [];
  const character = role && characterNameOf(role).trim();
  const supporting = Array.isArray(role?.supportingRoles) ? role.supportingRoles : [];
  const leads = role?.cardType === 'multi' && Array.isArray(role.protagonists) ? role.protagonists : [];
  const known = role && new Set([character, ...leads.map(item => item?.name?.trim()), ...supporting.map(item => item?.name?.trim())]);
  const multiCharacter = isMultiCharacterCard(role);
  const unknown = new Set();
  const tree = parseFragment(source, { sourceCodeLocationInfo: true,
    onParseError: () => issues.push({ kind: 'syntax' }) });
  let offset = 0;
  for (const node of tree.childNodes) {
    const loc = node.sourceCodeLocation;
    if (!loc) { issues.push({ kind: 'syntax' }); continue; }
    if (source.slice(offset, loc.startOffset).trim()) issues.push({ kind: 'syntax' });
    offset = loc.endOffset;
    if (node.nodeName === '#text') {
      if (node.value.trim()) issues.push({ kind: 'text' });
      continue;
    }
    if (!['message', 'narration', 'emphasize'].includes(node.tagName) ||
        !loc.startTag || !loc.endTag || node.namespaceURI !== 'http://www.w3.org/1999/xhtml')
      issues.push({ kind: 'tag' });
    if ((node.attrs || []).some(a => node.tagName !== 'message' || !['who', 'speaker'].includes(a.name)))
      issues.push({ kind: 'attribute' });
    if (known && node.tagName === 'message') {
      const speaker = messageSpeaker(node, { character, multiCharacter });
      if (speaker && !known.has(speaker)) unknown.add(speaker);
    }
    if ((node.childNodes || []).some(n => n.nodeName !== '#text')) issues.push({ kind: 'nesting' });
  }
  if (source.slice(offset).trim()) issues.push({ kind: 'syntax' });
  const speakerNotice = unknown.size ? `开场白中的「${[...unknown].join('」、「')}」未登记为角色，对白仍按该名字展示。` : '';
  return { valid: !issues.length, message: issues.length ? OPENING_FORMAT_MESSAGE : '', issues, speakerNotice };
}

const forbiddenTags = /^(?:style|font|center|marquee|big|script)$/i;
const forbiddenAttrs = /^(?:bgcolor|background|color|face|size|align|valign|border|cellpadding|cellspacing)$/i;
const svgDecoration = /^(?:fill(?:-opacity|-rule)?|stroke(?:-[a-z-]+)?|opacity|stop-color|stop-opacity|font(?:-[a-z-]+)?|text-anchor)$/i;
const variable = /\{\{\s*(\w+)\s*\}\}/g;
const unit = '(?:%|px|em|rem|vh|vw|vmin|vmax|deg|s|ms)?';
const direct = new RegExp('^\\{\\{\\s*\\w+\\s*\\}\\}' + unit + '$', 'i');

// A binding is a value, never an exemption for other declarations in style.
export function dynamicDeclarations(source) {
  const declarations = [];
  for (const part of String(source).split(';').filter(s => s.trim())) {
    const match = part.trim().match(/^([a-z-][\w-]*)\s*:\s*([\s\S]+)$/i);
    if (!match) return null;
    const [, property, raw] = match, value = raw.trim();
    if (/^(?:behavior|-moz-binding)$/i.test(property)) return null;
    const numeric = value.replace(variable, '0');
    const math = /^(?:calc|min|max|clamp)\(/i.test(value) &&
      /\{\{\s*\w+\s*\}\}/.test(value) &&
      !numeric.replace(/(?:calc|min|max|clamp)\s*\(|(?:\d*\.)?\d+(?:%|px|em|rem|vh|vw|vmin|vmax|deg|s|ms)?|[\s()+*/,.-]/gi, '');
    if (!direct.test(value) && !math) return null;
    declarations.push({ property, value });
  }
  return declarations.length ? declarations : null;
}

export function resolveDynamicStyle(source, values = {}) {
  const declarations = dynamicDeclarations(source);
  if (!declarations) return source; // Historical static styles keep their rendering.
  return declarations.map(({ property, value }) => {
    let valid = true;
    const resolved = value.replace(variable, (_, key) => {
      const v = Object.hasOwn(values, key) ? values[key] : undefined;
      // Never let a variable introduce another declaration, URL or function.
      if (typeof v === 'number' && Number.isFinite(v)) return String(v);
      if (typeof v === 'string' && /^(?:#[\da-f]{3,8}|[a-z][a-z0-9-]*|-?(?:\d*\.)?\d+(?:%|px|em|rem|deg|s|ms)?)$/i.test(v)) return v;
      valid = false; return '0';
    });
    return valid ? `${property}:${resolved}` : '';
  }).filter(Boolean).join(';');
}

// Shared browser/server parser; no DOM and no per-keystroke UI diagnostics.
export function inspect(source) {
  const issues = [];
  const stack = [...parseFragment(String(source || '')).childNodes];
  while (stack.length) {
    const node = stack.pop(), tag = node.tagName;
    if (!tag || tag === 'variables') continue;
    const reject = kind => issues.push({ kind });
    if (forbiddenTags.test(tag)) reject('tag');
    for (const attr of node.attrs || []) {
      if (attr.name === 'style') { if (!dynamicDeclarations(attr.value)) reject('style'); }
      else if (forbiddenAttrs.test(attr.name) || /^on/i.test(attr.name) ||
        node.namespaceURI === 'http://www.w3.org/2000/svg' && svgDecoration.test(attr.name) ||
        /^(?:width|height)$/.test(attr.name) && tag !== 'img' && node.namespaceURI !== 'http://www.w3.org/2000/svg') reject('attribute');
    }
    stack.push(...(node.childNodes || []), ...(node.content?.childNodes || []));
  }
  return { valid: !issues.length, message: issues.length ? STYLE_PLACEMENT_MESSAGE : '', issues };
}

export function inspectAuthoringFields(content = {}) {
  return ['opening', 'before', 'after'].flatMap(field => {
    // Inspect both stored sources: unified source and compiled presentation
    // must not be used to smuggle a second stylesheet through the API.
    const sources = field === 'opening' ? [content.opening] : [content[field], content.presentation?.[field]];
    const check = field === 'opening' ? inspectOpening : inspect;
    const problem = sources.map(source => check(source)).find(result => !result.valid);
    return problem ? [{ field, message: problem.message }] : [];
  });
}
