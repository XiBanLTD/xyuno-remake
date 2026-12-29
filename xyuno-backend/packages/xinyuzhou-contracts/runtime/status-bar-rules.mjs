import { parseFragment } from 'parse5';
// Unified authoring pairs top-level prose with display elements. Only prose
// belongs in a prompt; the existing variables schema carries declarations.
// V4 additionally reads XML panels here; v1 has no XML panels, so a unified
// source is always read as HTML (top-level text is the rule, elements are display).
export function statusPromptRule(content, field) {
  const source = content?.[field];
  if (typeof source !== 'string') return '';
  if (content.statusBarMode !== 'unified' || !/[<&]/.test(source)) return source;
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
    return sources.some(source => !inspect(source).valid) ? [{ field, message: STYLE_PLACEMENT_MESSAGE }] : [];
  });
}
