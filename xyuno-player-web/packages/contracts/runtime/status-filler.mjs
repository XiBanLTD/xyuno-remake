import { defaultTreeAdapter as dom, parseFragment, serialize } from 'parse5';

import { expandMemoryRows } from './card-memory.mjs';

const namespace = 'http://www.w3.org/1999/xhtml';
const fieldName = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const scalar = value => typeof value === 'string' && value.length <= 1000 ||
  Number.isFinite(value) || typeof value === 'boolean';

export function validStatusValue(type, value) {
  if (type === 'list') return Array.isArray(value) && value.length <= 64 && value.every(scalar);
  if (type === 'rating') return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => key === 'v' || key === 'band') &&
    Number.isFinite(value.v) && typeof value.band === 'string' && value.band.length <= 80;
  return scalar(value);
}

function fillAuthorPlaceholders(text, openingValues) {
  const start = /\[AI待?填充[：:]/gu;
  let kept = '', end = 0;
  for (let match; (match = start.exec(text));) {
    let depth = 1, cursor = start.lastIndex;
    while (cursor < text.length && depth && !/[\r\n]/u.test(text[cursor])) {
      if (text[cursor] === '[') depth++;
      if (text[cursor] === ']') depth--;
      cursor++;
    }
    if (!depth) {
      const label = text.slice(match.index + match[0].length, cursor - 1).trim();
      kept += text.slice(end, match.index) + (openingValues?.get(label) ?? '');
      end = cursor;
    }
    start.lastIndex = cursor;
  }
  return kept + text.slice(end);
}

// Apply bindings after author HTML sanitation and placeholder interpolation.
// State values only create text nodes or fixed attributes, never more template syntax.
export function fillStatus(html, values, warn, openingValues) {
  if (!html || !/data-(?:slot|count-of|if)\s*=|\[AI待?填充[：:]/i.test(html)) return html;
  const root = parseFragment(html);
  if (html.includes('短期记忆') && html.includes('长期记忆')) values = expandMemoryRows(root, values);
  const read = key => fieldName.test(key) && Object.hasOwn(values || {}, key) ? values[key] : undefined;
  const attr = (node, key) => node.attrs.find(a => a.name === key)?.value;
  const set = (node, name, value) => {
    const existing = node.attrs.find(a => a.name === name);
    if (existing) existing.value = String(value);
    else node.attrs.push({ name, value: String(value) });
  };
  const empty = v => v === undefined || v === null || v === false || v === '' || (Array.isArray(v) && !v.length);
  const stack = [...root.childNodes];
  while (stack.length) {
    const node = stack.pop();
    if (node.nodeName === '#text') {
      node.value = fillAuthorPlaceholders(node.value, openingValues);
      continue;
    }
    if (!node.attrs) continue;
    const condition = attr(node, 'data-if');
    if (condition !== undefined && empty(read(condition))) { dom.detachNode(node); continue; }
    const counter = attr(node, 'data-count-of');
    if (counter !== undefined) {
      const value = read(counter);
      set(node, 'data-count', Array.isArray(value) ? Math.min(value.length, 15) : empty(value) ? 0 : 1);
    }
    const key = attr(node, 'data-slot');
    if (key === undefined) { stack.push(...(node.childNodes || [])); continue; }
    if (node.childNodes?.some(child => child.nodeName !== '#text' || child.value.trim()))
      warn('SLOT_PRECHECK_FAILED', `变量 ${key} 的插槽已有内容，已用本条消息的值替换。`);
    node.childNodes = [];
    const value = read(key);
    if (Array.isArray(value)) {
      const index = attr(node, 'data-slot-index');
      if (index !== undefined) {
        if (/^(0|[1-9]\d*)$/.test(index) && scalar(value[Number(index)]))
          dom.insertText(node,String(value[Number(index)]));
        continue;
      }
      if (value.length > 15) warn('STATE_LIST_TRUNCATED', `变量 ${key} 只显示前 15 条。`);
      set(node, 'data-count', Math.min(value.length, 15));
      for (const entry of value.slice(0, 15)) {
        if (!scalar(entry)) continue;
        const item = dom.createElement('span', namespace, [{ name: 'class', value: 'xyuno-state-item' }]);
        dom.insertText(item, String(entry));
        dom.appendChild(node, item);
      }
    } else if (validStatusValue('rating', value)) {
      set(node, 'data-band', value.band);
      set(node, 'style', `${attr(node, 'style') || ''};--${key}:${value.v}`);
      dom.insertText(node, String(value.v));
    } else if (scalar(value)) dom.insertText(node, String(value));
  }
  return serialize(root);
}
