import { defaultTreeAdapter as dom, parseFragment, serialize, Tokenizer } from 'parse5';
import { ISOLATED_HTML_LIMIT } from './presentation-runtime.mjs';
import { reconcileXmlPanel, xmlPanelRoots } from './xml-panels.mjs';
import { projectOpeningPanels } from './opening-panels.mjs';
import { validStatusValue } from './status-filler.mjs';
import { expandMemoryRows } from './card-memory.mjs';

const sides = ['before', 'after'];
const tags = new Set('div section article header footer main span p br hr strong em b i u s mark small del ins sub sup h1 h2 h3 h4 h5 h6 pre code blockquote q cite abbr time address ul ol li dl dt dd figure figcaption table caption colgroup col thead tbody tfoot tr td th details summary ruby rt rp bdi bdo label'.split(' '));
const wireAttrs = new Set(['class', 'id', 'data-slot', 'data-slot-index']);
const voids = new Set(['br', 'hr', 'col']);
const bodyTags = new Set(['message', 'narration', 'emphasize', 'stage', 'scene', 'charname', 'think', 'aside', 'os', 'status']);
const namespace = 'http://www.w3.org/1999/xhtml';
const originalTag = Symbol('original tag');
const textNode = value => ({ nodeName: '#text', value });
const get = (node, name) => node.attrs?.find(a => a.name === name)?.value;
const children = node => node.childNodes || [];
const meaningful = node => node.nodeName === '#text' ? !!node.value.trim() : tags.has(node.tagName);
const wireAttribute = a => wireAttrs.has(a.name) || a.name === 'role' && a.value === 'progressbar';
const attrsOf = node => (node.attrs || []).filter(wireAttribute);
const sameNode = (a, b) => a.nodeName === b.nodeName && attrsOf(a).length === attrsOf(b).length &&
  attrsOf(a).every(({name, value}) => name === 'data-slot-index' ? /^\d{1,2}$/.test(get(b, name) || '') : get(b, name) === value);
function mismatch(reason, expected, actual, parent = expected) {
  const path = [];
  for (let node = parent; node?.parentNode; node = node.parentNode) {
    path.unshift(node.nodeName + '[' + (children(node.parentNode).filter(meaningful).indexOf(node) + 1) + ']');
  }
  const describe = node => node?.nodeName || 'absent';
  const error = new Error(reason);
  error.diagnostic = {reason, path:path.join('/'), expected:describe(expected), actual:describe(actual)};
  const slot = expected && get(expected,'data-slot');
  if (slot) error.diagnostic.slot = slot;
  throw error;
}
function put(parent, nodes) {
  parent.childNodes = [];
  for (const node of nodes) dom.appendChild(parent, node);
}
function element(name, attrs = []) { return dom.createElement(name, namespace, attrs.map(a => ({ ...a }))); }
function fragment(nodes) {
  const root = dom.createDocumentFragment();
  put(root, nodes);
  return serialize(root);
}

// Source attributes and decorative nodes are retained only on the display side.
// The wire document contains the author's structure and text bindings.
function template(source, definitions, values) {
  const root = parseFragment(source);
  const expand = (nodes, depth) => {
    if (depth > 64) throw new RangeError('panel nesting');
    return nodes.flatMap(node => {
      if (node.nodeName === '#text') {
        const parts = [];
        let start = 0;
        for (const m of node.value.matchAll(/\{\{\s*([A-Za-z][A-Za-z0-9_]{0,31})\s*\}\}/g)) {
          if (!Object.hasOwn(definitions, m[1]) && !['char','user'].includes(m[1])) continue;
          parts.push(textNode(node.value.slice(start, m.index)));
          if (Object.hasOwn(definitions, m[1])) {
            const slot = element('span', [{name:'data-slot', value:m[1]}]);
            put(slot, [textNode(String(values[m[1]] ?? ''))]);
            parts.push(slot);
          } else parts.push(textNode(String(values[m[1]] ?? m[0])));
          start = m.index + m[0].length;
        }
        parts.push(textNode(node.value.slice(start)));
        return parts;
      }
      if (['aside','state','scene','message','narration','emphasize','status'].includes(node.tagName)) {
        node[originalTag] = node.tagName;
        node.tagName = node.nodeName = 'section';
      }
      if (!tags.has(node.tagName)) return [node];
      const key = get(node, 'data-slot');
      if (key && Object.hasOwn(definitions, key)) {
        const value = values[key] ?? definitions[key].default;
        const index = get(node, 'data-slot-index');
        if (Array.isArray(value) && index === undefined) {
          // An empty row remains an editable prototype even for an empty list.
          put(node, (value.length ? value : ['']).map(item => {
            const span = element('span', [{name:'class', value:'xyuno-state-item'}]);
            put(span, [textNode(String(item))]);
            return span;
          }));
        } else {
          const item = Array.isArray(value) ? value[Number(index)] : definitions[key].type === 'rating' ? value?.v : value;
          put(node, [textNode(String(item ?? ''))]);
        }
      } else put(node, expand(children(node), depth + 1));
      return [node];
    }).filter(node => node.nodeName !== '#text' || node.value !== '');
  };
  put(root, expand(children(root), 0));
  return root;
}
// Only a percentage on an authored meter may vary. All other styling is
// restored from the original display tree and is absent from the model input.
const widthDeclaration = /(?:^|;)\s*width\s*:\s*(\d+(?:\.\d+)?)%\s*(?=;|$)/i;
const widthOnly = /^\s*width\s*:\s*(\d+(?:\.\d+)?)%\s*;?\s*$/i;
function meterWidth(node) {
  const m = widthDeclaration.exec(get(node,'style') || '');
  if (!m || Number(m[1]) > 100) return;
  const label = [get(node,'class'),get(node,'id'),get(node,'role')].join(' ').replace(/([a-z])([A-Z])/g,'$1-$2');
  if (/(?:^|[-_\s])(?:fill|progressbar|progress|meter|gauge|bar)(?:$|[-_\s])/i.test(label) && !/(?:track|container|wrapper|background)/i.test(label))
    return Number(m[1]);
}
function wire(node) {
  if (node.nodeName === '#text') return textNode(node.value);
  const result = element(node.tagName, attrsOf(node));
  const pct = meterWidth(node);
  if (pct !== undefined) result.attrs.push({name:'style',value:'width:'+pct+'%'});
  put(result, children(node).filter(n => n.nodeName === '#text' || tags.has(n.tagName)).map(wire));
  return result;
}

function readWire(source, limit, diagnostic) {
  if (typeof source !== 'string' || source.length > limit) return null;
  let invalid = false;
  // parse5 otherwise repairs truncation and silently discards orphan end tags.
  const stack = [];
  const reject = (reason = 'invalid_html', expected, actual) => {
    if (!invalid && diagnostic) Object.assign(diagnostic,{reason,path:stack.slice(-64).join('/'),expected,actual});
    invalid = true;
  };
  const ignore = () => {};
  new Tokenizer({}, {
    onStartTag(t) {
      if (!tags.has(t.tagName) || t.attrs.some(a => !wireAttribute(a) && !(a.name === 'style' && widthOnly.test(a.value) && Number(widthOnly.exec(a.value)[1]) <= 100)) || stack.length >= 64) reject('invalid_element_or_attribute','allowed markup',tags.has(t.tagName) ? t.tagName : 'unknown tag');
      if (!voids.has(t.tagName)) {
        if (t.selfClosing) reject();
        stack.push(t.tagName);
      }
    },
    onEndTag(t) { const expected=stack.pop(); if (expected !== t.tagName) reject('mismatched_close',expected,tags.has(t.tagName) ? t.tagName : 'unknown tag'); },
    onParseError: e=>reject(e.code), onDoctype: ()=>reject('doctype'), onComment: ()=>reject('comment'), onNullCharacter: ()=>reject('null_character'),
    onEof: ignore, onCharacter: ignore, onWhitespaceCharacter: ignore,
  }).write(source, true);
  if (stack.length) reject('unclosed_element',stack.at(-1),'end');
  return invalid ? null : parseFragment(source);
}

const classOf = node => get(node,'class') || '';
const plainText = node => node.nodeName === '#text' ? node.value : children(node).map(plainText).join('');
function fixedLabel(node) {
  return ['summary','dt','th','label'].includes(node.tagName) || /(?:^|[-_\s])(?:label|key)(?:$|[-_\s])/i.test(classOf(node));
}
function listRows(parent, group, item, bindings) {
  if (!parent.tagName || group.some(row => get(row,'data-slot-index') !== undefined)) return false;
  if (get(parent,'data-slot') && bindings[get(parent,'data-slot')]?.type === 'list') return true;
  // A list of field/value pairs is a schema even when every row is a <li>.
  if (group.some(row => children(row).some(fixedLabel))) return false;
  if (['ul','ol'].includes(parent.tagName) && item.tagName === 'li') return true;
  const container = classOf(parent), row = classOf(item);
  if (!/(?:^|[-_\s])(?:comments?|logs?|entries|memories|list)(?:$|[-_\s])/i.test(container)) return false;
  // Varying subtrees with numbered bindings denote distinct fixed fields.
  const keys = row => {
    if (!row.tagName) return '';
    const fixed = !get(row,'data-slot') && /(?:title|label|key)$/i.test(classOf(row)) && children(row).every(n=>!n.tagName)
      ? plainText(row).replace(/\d+/g,'#') : '';
    return [row.tagName, get(row,'data-slot') || '', fixed, ...children(row).filter(n => n.tagName).map(keys)].join('/');
  };
  return /(?:^|[-_\s])(?:comments?|logs?|items?|entry|row)(?:$|[-_\s])/i.test(row) &&
    group.every(node => keys(node) === keys(item));
}
function assertLabel(parent, prototype, received) {
  if (!fixedLabel(parent) || !prototype.value.trim() || /\[AI待?填充|\{\{/.test(prototype.value)) return;
  // Inline slots are compared independently. An author's comment counter in
  // parentheses is dynamic while the heading and its surrounding text stay fixed.
  const normalize = text => text.trim().replace(/([（(]\s*)\d+(\s*[）)])/gu,'$1#$2');
  if (normalize(prototype.value) !== normalize(received.value)) mismatch('changed_field_label',prototype,received);
}
function numericText(node) {
  const m = /^\s*(?:[^\d\n:：+.\-]{1,40}[:：]\s*)?(\d+(?:\.\d+)?)\s*(?:%|\/\s*100)?\s*$/u.exec(plainText(node));
  return m ? Number(m[1]) : undefined;
}
function restoreMeter(src, item, clone, display) {
  const original = meterWidth(src);
  const supplied = get(item,'style');
  if (original === undefined) {
    if (supplied !== undefined) mismatch('unexpected_style',src,item);
    return;
  }
  let value = supplied === undefined ? original : Number(widthOnly.exec(supplied)[1]);
  // Bind a bar to a neighbouring numeric readout only when the original
  // author supplied the same number in a unique position in the same row.
  let author = src, returned = item;
  for (let depth = 0; depth < 3 && author?.tagName && returned?.tagName; depth++) {
    const a = children(author).filter(meaningful), b = children(returned).filter(meaningful);
    const matches = a.map((node,i) => numericText(node) === original ? i : -1).filter(i => i >= 0);
    if (matches.length === 1 && a.length === b.length) {
      const current = numericText(b[matches[0]]);
      if (current === undefined || current > 100 || (supplied !== undefined && current !== value))
        mismatch('inconsistent_meter_value',src,item);
      value = current;
      break;
    }
    author = author.parentNode;
    returned = returned.parentNode;
  }
  const attr = clone.attrs.find(a => a.name === 'style');
  if (display && attr) attr.value = attr.value.replace(widthDeclaration, match => match.replace(/\d+(?:\.\d+)?%/,value+'%'));
  else clone.attrs.push({name:'style',value:'width:'+value+'%'});
}
// Rebuild from trusted structure; the only model-owned data are text nodes
// and the number of repeated rows within the author's existing container.
function reconcile(parent, returned, display, variables, bindings, offsets = {}) {
  const actual = children(returned).filter(meaningful);
  const source = children(parent);
  let cursor = 0;
  const output = [];
  for (let i = 0; i < source.length; i++) {
    const prototype = source[i];
    if (!meaningful(prototype)) {
      if (display || prototype.nodeName === '#text') output.push(prototype);
      continue;
    }
    if (prototype.nodeName === '#text') {
      if (actual[cursor]?.nodeName !== '#text') mismatch('missing_panel_text',prototype,actual[cursor]);
      assertLabel(parent,prototype,actual[cursor]);
      output.push(textNode(actual[cursor++].value));
      continue;
    }
    const group = [prototype];
    let next = i + 1;
    for (; next < source.length; next++) {
      const sibling = source[next];
      if (sibling.nodeName === '#text' && !sibling.value.trim()) continue;
      if (!sibling.tagName || !sameNode(prototype, sibling)) break;
      group.push(sibling); i = next;
    }
    const variableRows = listRows(parent, group, prototype, bindings);
    // Some models wrap a scalar binding in one neutral span. Keep the
    // template position and the inner slot's exact tag, attributes and value.
    const key = get(prototype, 'data-slot');
    const wrapper = actual[cursor];
    if (parent.tagName && !variableRows && key && Object.hasOwn(bindings,key) &&
        !['list','rating'].includes(bindings[key].type) && get(prototype,'data-slot-index') === undefined &&
        wrapper?.tagName === 'span' && !wrapper.attrs.length) {
      const inside = children(wrapper).filter(meaningful);
      if (inside.length === 1 && sameNode(prototype,inside[0]) && children(inside[0]).every(node => node.nodeName === '#text'))
        actual[cursor] = inside[0];
    }
    let count = 0;
    while (cursor < actual.length && sameNode(prototype, actual[cursor]) && (variableRows || count < group.length)) {
      const src = group[Math.min(count, group.length - 1)], item = actual[cursor++];
      const attrs = display ? src.attrs : attrsOf(src);
      const clone = element(display && src[originalTag] || src.tagName, attrs);
      restoreMeter(src,item,clone,display);
      const index = get(item, 'data-slot-index');
      if (index !== undefined && Number(index) !== Number(get(src,'data-slot-index')) + (offsets[get(src,'data-slot')] || 0)) mismatch('changed_slot_index',src,item);
      if (index !== undefined) clone.attrs.find(a => a.name === 'data-slot-index').value = index;
      const key = get(src, 'data-slot');
      // A numeric unit can cross the slot boundary, e.g. <span>345天</span>
      // for <span>345</span> 天. Only move the authored, adjacent unit back.
      const suffix = source[i + 1];
      if (group.length === 1 && key && Object.hasOwn(bindings,key) && suffix?.nodeName === '#text' &&
          /^(天|岁|年|月|日|小时|分钟|秒|%)$/u.test(suffix.value.trim()) &&
          actual[cursor]?.nodeName !== '#text' && children(item).length === 1 && children(item)[0].nodeName === '#text') {
        const unit = suffix.value.trim(), value = children(item)[0].value.trim();
        const number = value.slice(0,-unit.length).trim();
        if (value.endsWith(unit) && /^\d+(?:\.\d+)?$/u.test(number)) {
          children(item)[0].value = number;
          actual.splice(cursor,0,textNode(suffix.value));
        }
      }
      if (key && ((Object.hasOwn(bindings, key) && bindings[key].type !== 'list') || index !== undefined)) {
        if (children(item).some(n => n.nodeName !== '#text')) mismatch('invalid_slot_value',src,item);
        put(clone, children(item).map(n => textNode(n.value)));
      } else if (!children(src).some(meaningful) && !children(item).some(n => n.nodeName !== '#text')) {
        put(clone, [...(display ? children(src).filter(n => n.nodeName !== '#text') : []), ...children(item).map(n => textNode(n.value))]);
      } else {
        let nextOffsets = offsets;
        if (variableRows && count >= group.length) {
          const widths = {}, todo = [src];
          while (todo.length) {
            const field = todo.pop(), key = get(field,'data-slot');
            if (key && get(field,'data-slot-index') !== undefined) widths[key] = (widths[key] || 0) + 1;
            todo.push(...children(field));
          }
          nextOffsets = {...offsets};
          for (const [key,width] of Object.entries(widths)) nextOffsets[key] = (offsets[key] || 0) + width * (count-group.length+1);
        }
        put(clone, reconcile(src, item, display, variables, bindings,nextOffsets));
      }
      if (key && Object.hasOwn(bindings, key)) {
        const value = children(item).map(n => n.value ?? children(n).map(t => t.value || '').join('')).join('').trim();
        if (index !== undefined) {
          const at = Number(index);
          if (at >= 64 || bindings[key].type !== 'list') mismatch('invalid_slot_index',src,item);
          const list = variables[key] ??= [];
          if (Object.hasOwn(list, at) && list[at] !== value) mismatch('conflicting_slot_values',src,item);
          list[at] = value;
        } else {
          const typed = bindings[key].type === 'list' ? children(item).filter(n => n.tagName).map(n => children(n).map(c => c.value || '').join('')).filter(Boolean)
            : value;
          if (Object.hasOwn(variables, key) && JSON.stringify(variables[key]) !== JSON.stringify(typed)) mismatch('conflicting_slot_values',src,item);
          variables[key] = typed;
        }
      }
      output.push(clone);
      count++;
    }
    if (!variableRows && count !== group.length) mismatch('missing_panel_element',group[count],actual[cursor]);
  }
  if (cursor !== actual.length) mismatch('unexpected_panel_element',null,actual[cursor],parent);
  return output;
}
const limitFor = content => content?.presentation?.runtime === 'isolated' ? ISOLATED_HTML_LIMIT : 12000;
export function prepareAgentPanels(content, state = {}, enabled = {}) {
  const defs = content?.variables || {};
  const values = Object.fromEntries(Object.entries(defs).map(([k,d]) => [k,state?.variables?.[k] ?? d?.default]));
  Object.assign(values, {char:content?.characterName || content?.name, user:state?.persona?.name});
  const plan = {before:'', after:'', latest:{before:'', after:''}, bindings:{}, limit:limitFor(content)};
  const presentation = projectOpeningPanels(content?.presentation);
  for (const side of sides) {
    const source = presentation?.[side];
    if (enabled[side] === false || typeof source !== 'string' || !source.trim() || source.length > plan.limit) continue;
    try {
      if (xmlPanelRoots(source)) {
        plan[side] = source.trim();
        plan.latest[side] = reconcileXmlPanel(source,state?.agentPanels?.[side],plan.limit) ?? plan[side];
        continue;
      }
      const root = template(source, defs, values);
      const nodes = children(root).filter(n => tags.has(n.tagName));
      plan[side] = fragment(nodes.map(wire));
      for (const [key,d] of Object.entries(defs)) {
        if (plan[side].includes('data-slot="'+key+'"')) plan.bindings[key] = {
          type:d.type, mutable:d.mutable, min:d.min, max:d.max, enum:d.enum,
          ...(d.mutable === false || d.type === 'rating' ? {current:values[key]} : {}),
        };
      }
      plan.latest[side] = plan[side];
      const prior = state?.agentPanels?.[side];
      if (prior && plan[side]) {
        const input = readWire(prior, plan.limit);
        if (input) plan.latest[side] = fragment(reconcile(parseFragment(plan[side]), input, false, Object.create(null), plan.bindings));
      }
    } catch { /* Unusable old snapshots keep the author's current example. */ }
  }
  return plan.before || plan.after ? plan : null;
}

export function renderAgentPanel(source, stored, definitions, values, limit = ISOLATED_HTML_LIMIT) {
  if (!source || !stored || source.length > limit) return null;
  try {
    const actual = readWire(stored, limit);
    if (!actual) return null;
    const nodes = reconcile(template(source, definitions || {}, values || {}), actual, true, Object.create(null), definitions || {});
    const root = dom.createDocumentFragment();
    put(root, nodes);
    if (source.includes('短期记忆') && source.includes('长期记忆')) expandMemoryRows(root, values, { fillNewSlots: true });
    const stack = [...nodes];
    const field = key => Object.hasOwn(values || {}, key) ? values[key] : definitions?.[key]?.default;
    while (stack.length) {
      const node = stack.pop();
      if (!node.attrs) continue;
      const condition = get(node,'data-if');
      if (condition) {
        const v = field(condition);
        if (v == null || v === false || v === '' || Array.isArray(v) && !v.length) { dom.detachNode(node); continue; }
      }
      const counter = get(node,'data-count-of') || get(node,'data-slot');
      if (counter) {
        const v = field(counter);
        if (get(node,'data-count-of') || (Array.isArray(v) && get(node,'data-slot-index') === undefined)) {
          node.attrs = node.attrs.filter(a => a.name !== 'data-count');
          node.attrs.push({name:'data-count',value:String(Array.isArray(v) ? Math.min(v.length,15) : v == null || v === false || v === '' ? 0 : 1)});
        }
      }
      stack.push(...children(node));
    }
    return serialize(root);
  } catch { return null; }
}

function panelStream(plan, capture, preview) {
  let phase = plan.before ? 'prefix' : 'body', before = '', after = '', bad = false;
  let sawBody = false;
  let token = '', quote = '', footerCount = 0, leading = '', visible = '';
  const bodyStack = [];
  const stack = [];
  const frontXml = xmlPanelRoots(plan.before), afterXml = xmlPanelRoots(plan.after);
  let boundary;
  function rejectBoundary(reason, expected, actual) {
    bad = true;
    if (capture && !boundary) boundary = {reason,phase,expected,actual};
  }
  const roots = frontXml ? [] : elementsOf(parseFragment(plan.before));
  const frontRoots = new Set(frontXml || roots.map(n => n.tagName));
  // A card may use div for every panel AND for its story. Keep ambiguous
  // openings private until the first child distinguishes prose from a panel.
  const classes = node => classOf(node).trim().split(/\s+/).filter(Boolean);
  const identity = node => JSON.stringify([get(node,'id'),...[...new Set(classes(node))].sort()]);
  // Root order matters. An already closed root cannot claim the next
  // div by its styling alone. Repeated roots have separate positions.
  const rootPositions = new Map(), nestedMarkers = new Set(), firstChildren = new Map();
  roots.forEach((node,index) => {
    if (!get(node,'id') && !classes(node).length) return;
    const key = identity(node);
    if (!rootPositions.has(key)) rootPositions.set(key,[]);
    rootPositions.get(key).push(index);
  });
  const pending = [...roots];
  while (pending.length) {
    const node = pending.pop();
    const nested = !!node.parentNode?.tagName;
    if (node.tagName === 'div') {
      if (nested) nestedMarkers.add(identity(node));
      const first = children(node).find(meaningful);
      if (!nested && first) {
        if (!firstChildren.has(first.nodeName)) firstChildren.set(first.nodeName,[]);
        // Only literal text before the first nested field belongs to
        // the label. Its current value can change on every turn.
        const inner = elementsOf(first)[0];
        const literal = inner ? children(first).find(meaningful)?.value || '' : plainText(first);
        const label = literal.trim().slice(0,32).match(/^[^:：]*[:：]?/u)[0];
        firstChildren.get(first.nodeName).push({label,inner,marker:(get(first,'id') || classOf(first)) && identity(first)});
      }
    }
    for (const child of elementsOf(node)) pending.push(child);
  }
  let probe = '', wrappers = 0, closedRoots = 0, distinct = false, expectedRoot, childTag, lead = '';
  // For a renamed wrapper and an ambiguous first element, compare only
  // its short static label. Never wait for the paragraph or full reply.
  function probeLabel(text) {
    const candidates = firstChildren.get(childTag.name);
    if (probe.length+text.length > plan.limit && !text.trim()) { keepPrefix(); return false; }
    lead += (lead ? text : text.trimStart()).slice(0,33-lead.length);
    if (candidates.some(({label,inner})=>!inner && label && lead.startsWith(label))) keepPrefix();
    else if (candidates.some(({label})=>label.startsWith(lead.trimEnd())) && probe.length+text.length <= plan.limit) {
      probe += text; return true;
    } else beginBody();
    return false;
  }
  const hidden = [];
  let overflow = false, skipTag = false, comment = false, footerComment = false;
  function beginBody() {
    if (stack.length) { rejectBoundary('unclosed_prefix','closed_prefix','body_start'); stack.length = 0; }
    preview?.complete('before', !bad);
    phase = 'body';
    visible += probe;
    childTag = undefined;
    probe = lead = leading = '';
  }
  function keepPrefix() {
    for (let i=0;i<=wrappers;i++) stack.push('div');
    wrappers = 0;
    if (childTag) {
      record('before',probe.slice(0,childTag.start),true);
      stack.push(childTag.name);
      record('before',childTag.raw,true);
      record('before',probe.slice(childTag.start+childTag.raw.length));
      childTag = undefined;
    } else record('before',probe,true);
    probe = lead = '';
  }
  const afterRoot = parseFragment(plan.after).childNodes.find(n => n.tagName);
  function startsFooter(name, raw, exactName) {
    if (afterXml) return afterXml.includes(exactName);
    if (!afterRoot || name !== afterRoot.tagName) return false;
    const check = attrsOf(afterRoot);
    if (!check.length) return ['details','table','ul','ol','section'].includes(name);
    const node = parseFragment(raw).childNodes.find(n => n.tagName);
    return node && check.every(a => get(node,a.name) === a.value);
  }
  const record = (side, text, markup = false) => {
    if (!bad && text) preview?.part(side, text, markup);
    if (!capture) return;
    if (side === 'before') {
      if (before.length + text.length <= plan.limit) before += text;
      else rejectBoundary('panel_limit','within_limit','too_long');
    } else if (after.length + text.length <= plan.limit) after += text;
    else rejectBoundary('panel_limit','within_limit','too_long');
  };
  function resumeBody() {
    if (phase === 'end' && !sawBody && !bad) {
      rejectBoundary('misplaced_state','body_before_state','state_first');
      phase = 'body';
    }
  }
  function plain(text) {
    if (!text || hidden.length || overflow && phase === 'prefix') return;
    if (phase === 'end' && !sawBody && !bad && !text.trim()) { if (leading.length+text.length<=plan.limit) leading += text; return; }
    if (text.trim()) resumeBody();
    if (childTag && probeLabel(text)) return;
    if (probe) {
      if (!text.trim() && probe.length+text.length <= plan.limit) { probe += text; return; }
      if (expectedRoot || firstChildren.has('#text') || !text.trim()) keepPrefix();
      else beginBody();
    }
    if (phase === 'prefix' && !stack.length) {
      if (!text.trim()) { if (leading.length+text.length<=plan.limit) leading += text; return; }
      preview?.complete('before', !bad);
      phase = 'body';
    }
    if (phase === 'body') { if (text.trim()) sawBody = true; visible += leading + text; leading = ''; }
    else if (phase === 'prefix') record('before', text);
    else if (phase === 'footer') record('after', text);
    else if (phase === 'unwrapped-footer') preview.part('after',text,false);
    else if (text.trim()) rejectBoundary('trailing_content','end','text');
  }
  function markup(raw) {
    const match = /^<(\/?)([\p{L}_][\p{L}\p{M}\p{N}_.:-]*)(?=[\s/>])/u.exec(raw);
    const name = match?.[2]?.toLowerCase(), closing = !!match?.[1];
    if (hidden.length) {
      if (name === hidden.at(-1)) {
        if (closing) hidden.pop();
        else hidden.push(name);
      }
      return;
    }
    if (bodyTags.has(name) && !closing) resumeBody();
    const slot = /\sdata-slot\s*=/i.test(raw);
    if ((phase === 'prefix' || phase === 'body') && !closing &&
        ['script','style','iframe','template','reasoning','analysis'].includes(name)) {
      if (!/\/\s*>$/.test(raw)) hidden.push(name);
      rejectBoundary('invalid_element','safe_markup','hidden');
      return;
    }
    // An image is void even when its slot is stray. Drop only the slot,
    // without consuming the next paragraph or deciding a pending wrapper.
    if (slot && name === 'img' && !closing && (phase === 'prefix' || phase === 'body')) {
      if (childTag) keepPrefix();
      return;
    }
    if (probe && probe.length + raw.length > plan.limit) {
      keepPrefix();
      rejectBoundary('panel_limit','within_limit','too_long');
    }
    if (probe) {
      if (raw.startsWith('<!--') && probe.length+raw.length <= plan.limit) { probe += raw; return; }
      if (childTag) {
        // The same icon can start a story. Resolve the pending label by
        // the following nested element before emitting or hiding anything.
        const nested = !closing && name && elementsOf(parseFragment(raw))[0];
        const matches = nested && firstChildren.get(childTag.name).some(({label,inner})=>
          inner?.tagName === name && label === lead.trim() &&
          (!get(inner,'id') || get(inner,'id') === get(nested,'id')) &&
          classes(inner).every(cls=>classes(nested).includes(cls)));
        if (slot || matches) keepPrefix();
        else beginBody();
      } else if (!closing && !slot && name === 'img') beginBody();
      else if (expectedRoot) {
        // A story can reuse the exact outer styling. Only displace a
        // recognized root for an unambiguous narrative start.
        if (!closing && !slot && (bodyTags.has(name) ||
            name === 'p' && !elementsOf(expectedRoot).some(n=>n.tagName === name))) beginBody();
        else keepPrefix();
      } else if (!closing && !slot && name === 'div' && distinct && !firstChildren.has(name)) {
        // A wrapper can enclose a decorated panel OR a story. Keep the
        // opening with the probe until the first child resolves the pair.
        const node = elementsOf(parseFragment(raw))[0];
        const tokens = new Set(classes(node));
        const root = roots.find(n=>n.tagName === name && (get(n,'id') || classOf(n)) &&
          (!get(n,'id') || get(n,'id') === get(node,'id')) && classes(n).every(cls=>tokens.has(cls)));
        if (!root) beginBody();
        else if (stack.length+wrappers+2 > 64) keepPrefix();
        else {
          wrappers++;
          probe += raw;
          if (identity(root) === identity(node)) expectedRoot = root;
          return;
        }
      } else if ((distinct || name !== 'div') && !closing && !slot && !firstChildren.has(name) && (tags.has(name) || bodyTags.has(name))) beginBody();
      else if (distinct && !closing && !slot && firstChildren.has(name) && !voids.has(name) &&
          probe.length+raw.length <= plan.limit) {
        const child = elementsOf(parseFragment(raw))[0];
        if (child && firstChildren.get(name).some(({marker})=>marker === identity(child))) keepPrefix();
        else {
          childTag = {name,raw,start:probe.length};
          probe += raw; return;
        }
      } else keepPrefix();
    }
    if (phase === 'prefix' && (stack.length >= 64 || raw.length > plan.limit)) {
      overflow = true;
      rejectBoundary('panel_limit','within_limit','too_long');
    }
    if (overflow && phase === 'prefix') {
      if (!closing && (bodyTags.has(name) || name === 'state')) beginBody();
      else return;
    }
    if (phase === 'prefix' && !closing && name === 'div' && frontRoots.has(name) && !frontXml &&
        !slot && !startsFooter(name,raw,match[2]) && raw.length <= plan.limit) {
      const node = elementsOf(parseFragment(raw))[0];
      const signature = identity(node);
      const position = !stack.length && rootPositions.get(signature)?.find(i=>i>=closedRoots);
      if (typeof position === 'number') closedRoots = position;
      if (!stack.length || !nestedMarkers.has(signature)) {
        expectedRoot = typeof position === 'number' ? roots[position] : undefined;
        distinct = closedRoots >= roots.length || !!(classes(node).length || get(node,'id'));
        probe = raw; leading = ''; return;
      }
    }
    if (phase === 'prefix' && (bodyTags.has(name) || name === 'state' ||
      !stack.length && !closing && name && !frontRoots.has(frontXml ? match[2] : name))) {
      beginBody();
    }
    if (phase === 'body' && name === 'state' && !closing) {
      footerCount++;
      if (!/^<state\s*>$/i.test(raw) || !plan.after || bodyStack.length)
        rejectBoundary('unexpected_state','state_after_body',bodyStack.at(-1) || 'unexpected_wrapper');
      phase = 'footer'; return;
    }
    if (phase === 'footer' && name === 'state' && closing) {
      if (!/^<\/state\s*>$/i.test(raw)) rejectBoundary('invalid_close','state','malformed_close');
      preview?.complete('after', !bad);
      phase = 'end'; return;
    }
    if (phase === 'body' && !bodyStack.length && !closing && startsFooter(name, raw, match?.[2])) {
      // A footer emitted without <state> must not leak into chat deltas.
      rejectBoundary('missing_state_wrapper','state','footer_root');
      phase = preview ? 'unwrapped-footer' : 'discard';
      preview?.part('after',raw,true);
      return;
    }
    if (phase === 'unwrapped-footer') {
      preview.part('after',raw,true);
      return;
    }
    if (phase === 'body') {
      if (!closing && name && (slot || name === 'variables')) {
        if (!voids.has(name) && !/\/\s*>$/.test(raw)) hidden.push(name);
        return;
      }
      if (bodyTags.has(name)) {
        if (!closing) bodyStack.push(name);
        else {
          const index = bodyStack.lastIndexOf(name);
          if (index >= 0) bodyStack.length = index;
        }
      }
      if (name === 'img') sawBody = true;
      visible += leading + raw; leading = '';
    } else if (phase === 'prefix') {
      if (name && closing) {
        if (stack.pop() !== name) rejectBoundary('mismatched_prefix_close','matching_tag','different_tag');
        else if (!stack.length) closedRoots++;
      } else if (name && !voids.has(name) && !/\/\s*>$/.test(raw)) stack.push(name);
      else if (!name) rejectBoundary('invalid_prefix_tag','tag','markup');
      record('before', raw, true); leading = '';
    } else if (phase === 'footer') {
      if (name === 'state') rejectBoundary('nested_state','panel_content','state');
      record('after', raw, true);
    } else rejectBoundary('trailing_content','end','markup');
  }
  return {
    push(delta) {
      visible = '';
      for (let i = 0; i < delta.length;) {
        if (!token) {
          const next = delta.indexOf('<', i);
          plain(delta.slice(i, next < 0 ? delta.length : next));
          if (next < 0) break;
          token = '<'; i = next + 1;
        } else {
          const ch = delta[i++];
          if (phase === 'prefix' && token.length >= plan.limit && !skipTag) {
            // Track only the delimiter state of an oversized opening. In
            // particular, a '>' in a quoted attribute is not a safe boundary.
            skipTag = overflow = true;
            rejectBoundary('panel_limit','within_limit','too_long');
            token = comment ? token.slice(-2) : '<';
            probe = lead = leading = '';
            childTag = undefined;
          }
          if (!skipTag || comment) token += ch;
          if (token.length === 4 && token === '<!--') comment = true;
          if (comment) {
            if (token.endsWith('-->')) {
              if (!skipTag && phase === 'footer') footerComment = true;
              if (!skipTag && (probe || phase === 'body')) markup(token);
              token = ''; comment = skipTag = false;
            } else if (skipTag) token = token.slice(-2);
          } else if (quote) { if (ch === quote) quote = ''; }
          else if (ch === '"' || ch === "'") quote = ch;
          else if (ch === '>') { if (!skipTag) markup(token); token = ''; skipTag = false; }
          else if (token.length === 2 && !/[\p{L}_/!?\uD800-\uDBFF]/u.test(ch)) {
            plain(token); token = '';
          }
        }
      }
      return visible;
    },
    result() {
      return {before, after, footerComment, phase, token, bad, boundary, bodyStack, valid: !bad && !token && !probe && !hidden.length && !stack.length &&
        (plan.after ? phase === 'end' && footerCount === 1 : phase === 'body')};
    },
    finish() {
      if (phase === 'unwrapped-footer' && !token) preview.complete('after',true);
      return '';
    },
  };
}

export function createAgentPanelStream(plan, preview) {
  return plan ? panelStream(plan, false, preview) : {push: delta => delta};
}
export function visibleAgentPanelText(output, plan) {
  return createAgentPanelStream(plan).push(output);
}

// Only a confirmed model finish can authorize resuming. Validate the part
// already received against the frozen template before spending another call.
export function panelInterruption(output, plan, finishReason) {
  if (!plan?.after || !['length','stop'].includes(finishReason)) return null;
  const parser = panelStream(plan,true);
  const prose = parser.push(output);
  const {bad,phase,token,after,bodyStack} = parser.result();
  if (bad || !prose.trim() || !['body','footer'].includes(phase)) return null;
  if (phase === 'body') {
    if (finishReason !== 'length') return null;
    const closeBody = bodyStack.toReversed().map(name=>'</'+name+'>').join('');
    const candidate = output.slice(0,output.length-token.length) + closeBody + '<state>'+plan.after+'</state>';
    return parseAgentPanels(candidate,plan).valid ? {reason:'length'} : null;
  }
  // A missing wrapper after a complete panel can be restored without asking
  // the model to invent any field values.
  const close = '</state>';
  if (close.startsWith(token.toLowerCase())) {
    const suffix = close.slice(token.length);
    if (parseAgentPanels(output+suffix,plan).valid) return {reason:'open_footer',suffix};
  }
  // Prove the received prefix still admits the author's structure. Ignore
  // changing field text, but never speculate about a renamed or moved field.
  const markup = /<(?:[^<>"']|"[^"<]*"|'[^'<]*')+>/gu;
  const expected = Array.from(plan.after.matchAll(markup));
  const count = Array.from(after.matchAll(markup)).length;
  const next = expected[count];
  if (!next || !next[0].startsWith(token)) return null;
  const end = output.length-token.length;
  const previous = expected[count-1];
  const offset = previous ? previous.index + previous[0].length : 0;
  const textMissing = !!previous && after.trimEnd().endsWith('>') && !token;
  const remainder = plan.after.slice(textMissing ? offset : next.index);
  if (!parseAgentPanels(output.slice(0,end)+remainder+close,plan).valid) return null;
  return {reason:'open_footer'};
}
const elementsOf = node => children(node).filter(n => n.tagName);
const layoutContainers = new Set(['div','section','article','main','header','footer']);

function sectionLayout(root, wrapper) {
  if (!root) return [];
  if (!wrapper) return elementsOf(root);
  const outer = elementsOf(root);
  if (outer.length !== 1 || !sameNode(wrapper,outer[0]) || get(outer[0],'style') !== get(wrapper,'style') ||
      children(root).some(n => n.nodeName === '#text' && n.value.trim()) ||
      children(outer[0]).some(n => n.nodeName === '#text' && n.value.trim())) return [];
  return elementsOf(outer[0]);
}

// An omitted sibling must never shift a value into another field. Repeated
// outer tags can be distinguished by authored headings and the child layout.
const sectionTag = node => JSON.stringify([node.tagName,attrsOf(node).map(a=>[a.name,a.value]).sort()]);
function sectionKeys(node) {
  const nested = elementsOf(node);
  const heading = nested.find(n => n.tagName === 'summary' || /^h[1-6]$/.test(n.tagName));
  const title = heading ? plainText(heading).trim().replace(/([（(]\s*)\d+(\s*[）)])/gu,'$1#$2') : '';
  const tag = sectionTag(node);
  return [tag,...(title ? [JSON.stringify([tag,title])] : []),JSON.stringify([tag,title,nested.map(sectionTag)])];
}

function sectionIndex(nodes) {
  const byKey = new Map();
  for (const node of nodes) {
    for (const key of sectionKeys(node)) byKey.set(key,byKey.has(key) ? null : node);
  }
  return byKey;
}

// This fallback is exclusive to unbound HTML snapshots with a verified
// message boundary. XML and bound schemas keep their own validation rules.
export function reconcileUnboundSections(plan, returned, latest = plan.latest, selected) {
  const panels = {...latest}, acceptedSections = [], failures = [];
  for (const side of sides) {
    if (!plan[side]) continue;
    const schema = parseFragment(plan[side]), previous = readWire(latest[side],plan.limit);
    const diagnostic = {}, actual = readWire(returned[side],plan.limit,diagnostic);
    const roots = elementsOf(schema);
    const outer = roots[0];
    const direct = outer ? elementsOf(outer) : [];
    const wrapper = roots.length === 1 && layoutContainers.has(outer.tagName) &&
      children(outer).filter(meaningful).every(n=>n.tagName) && direct.length > 1 &&
      !direct.some(node=>listRows(outer,[node],node,plan.bindings)) ? outer : null;
    const authored = sectionLayout(schema,wrapper), prior = sectionLayout(previous,wrapper);
    const received = sectionLayout(actual,wrapper);
    const accepted = [], held = [];
    let strict = false;
    try {
      if (actual) {
        reconcile(schema,actual,false,Object.create(null),plan.bindings);
        strict = true;
      }
    } catch (error) { Object.assign(diagnostic,error.diagnostic); }
    const declaredIndex = sectionIndex(authored), receivedIndex = sectionIndex(received);
    for (const [index,prototype] of authored.entries()) {
      const section = side+'['+index+']';
      if (selected && !selected.has(section)) continue;
      const key = sectionKeys(prototype).find(k=>declaredIndex.get(k) === prototype);
      const item = strict ? received[index] : receivedIndex.get(key);
      if (!item || !prior[index]) {
        held.push({section,...diagnostic,reason:actual && received.length ? 'missing_or_ambiguous_section' : diagnostic.reason || 'missing_section'});
        continue;
      }
      try {
        const [node] = reconcile({childNodes:[prototype]},{childNodes:[item]},false,Object.create(null),plan.bindings);
        const old = prior[index];
        dom.insertBefore(old.parentNode,node,old);
        dom.detachNode(old);
        accepted.push(section);
      } catch (error) { held.push({section,...error.diagnostic,reason:error.diagnostic?.reason || 'invalid_structure'}); }
    }
    // A wholly unexpected or repeated extra node must not turn a structurally
    // invalid side into a successful update just because all known nodes fit.
    const unidentified = !selected && !strict && !held.length;
    try {
      if (unidentified || !previous) throw new Error('unmatched_section');
      const merged = fragment(reconcile(schema,previous,false,Object.create(null),plan.bindings));
      if (merged.length > plan.limit) throw new Error('panel_limit');
      panels[side] = merged;
      acceptedSections.push(...accepted);
    } catch (error) {
      for (const section of accepted) held.push({section,reason:error.diagnostic?.reason || error.message});
    }
    failures.push(...held);
  }
  return {panels,acceptedSections,failures};
}

export function parseAgentPanels(output, plan) {
  if (!plan) return {text:output, panels:{before:'', after:''}, valid:false};
  const stream = panelStream(plan, true);
  const text = stream.push(output).trim(), result = stream.result();
  const fallback = {text, panels:{...plan.latest}, valid:false};
  const reject = (reason, details = {}) => {
    if (result.valid && plan.singleSnapshot && !Object.keys(plan.bindings).length &&
        !sides.some(side=>xmlPanelRoots(plan[side]))) {
      const {panels,acceptedSections,failures} = reconcileUnboundSections(plan,result);
      if (acceptedSections.length && failures.length) return {...fallback,panels,diagnostic:{
        reason:'incomplete_html_sections',acceptedSections,heldSections:failures.map(f=>f.section),failures,
      }};
    }
    return {...fallback, diagnostic:{reason,...details}};
  };
  if (!result.valid) return reject('invalid_boundary',result.boundary || {phase:result.phase,expected:plan.after ? 'closed_state' : 'body',actual:result.token ? 'partial_tag' : result.phase});
  // If optional rows differ, recover values solely from declared bindings.
  // The display path rebuilds the markup from the author's saved template.
  if (plan.singleSnapshot && Object.keys(plan.bindings).length) {
    const fields = new Map();
    const expected = new Map();
    for (const side of sides) {
      // Count the template slots even when filtering left only a comment.
      // Never parse the comment as a value or count a truly empty frame.
      if (!plan[side] || (!result[side] && !(side === 'after' && result.footerComment))) continue;
      const slots = new Set();
      const declared = [...children(parseFragment(plan[side]))];
      while (declared.length) {
        const node = declared.pop(), key = get(node,'data-slot');
        if (Object.hasOwn(plan.bindings,key) && plan.bindings[key].mutable !== false) {
          const index = get(node,'data-slot-index') ?? '';
          slots.add(key+':'+index);
          if (!expected.has(key)) expected.set(key,new Set());
          expected.get(key).add(index === '' ? null : Number(index));
        }
        declared.push(...children(node));
      }
      const nodes = [...children(parseFragment(result[side]))];
      while (nodes.length) {
        const node = nodes.pop();
        if (!tags.has(node.tagName)) continue;
        const key = get(node,'data-slot'), index = get(node,'data-slot-index');
        if (slots.has(key+':'+(index ?? '')) && !children(node).some(n=>n.tagName)) {
          const value = plainText(node).trim();
          if (!value || value.length > 1000 || /\[AI待?填充|\{\{/.test(value)) continue;
          if (index !== undefined && (!/^\d{1,2}$/.test(index) || Number(index)>=64)) continue;
          if (!fields.has(key)) fields.set(key,new Map());
          const entries = fields.get(key), at = index === undefined ? null : Number(index);
          entries.set(at, entries.has(at) && entries.get(at) !== value ? null : value);
        } else nodes.push(...children(node));
      }
    }
    fallback.boundFields = fields;
    fallback.expectedFields = expected;
  }
  const panels = {before:'',after:''}, variables = Object.create(null);
  let side;
  try {
    for (side of sides) {
      if (!plan[side]) continue;
      if (xmlPanelRoots(plan[side])) {
        panels[side] = reconcileXmlPanel(plan[side],result[side],plan.limit);
        if (!panels[side]) return reject('invalid_xml',{side});
        continue;
      }
      const diagnostic = {};
      const actual = readWire(result[side], plan.limit, diagnostic);
      if (!actual || !children(actual).some(meaningful)) return reject('invalid_markup',{side,...diagnostic});
      panels[side] = fragment(reconcile(parseFragment(plan[side]), actual, false, variables, plan.bindings));
    }
    for (const [key, value] of Object.entries(variables)) {
      const def = plan.bindings[key];
      if (plan.singleSnapshot && def.mutable !== false) {
        const missing = v => typeof v === 'string' && (!v.trim() ||
          /^(?:需要\s*填写|待\s*(?:填充|填写|补充|生成)|待填)[。！!…\s]*$/u.test(v.trim()) || /\{\{|\[\s*AI\s*(?:待?填充|填写)/iu.test(v));
        if (Array.isArray(value) ? !value.length || value.some(missing) : missing(value))
          return reject('unfilled_slot',{slot:key});
      }
      if (def.type === 'number' || def.type === 'integer') {
        const n = Number(value);
        if (!String(value).trim() || !Number.isFinite(n) || def.type === 'integer' && !Number.isInteger(n) || n < def.min || n > def.max) return reject('invalid_value',{slot:key,expected:def.type,actual:Array.isArray(value) ? 'list' : typeof value});
        variables[key] = n;
      } else if (def.type === 'boolean') {
        if (value !== 'false' && value !== 'true') return reject('invalid_value',{slot:key,expected:def.type,actual:Array.isArray(value) ? 'list' : typeof value});
        variables[key] = value === 'true';
      } else if (def.type === 'rating') {
        const n = Number(value);
        if (!String(value).trim() || !Number.isFinite(n) || n < def.min || n > def.max || !def.current) return reject('invalid_value',{slot:key,expected:def.type,actual:Array.isArray(value) ? 'list' : typeof value});
        variables[key] = {...def.current, v:n};
      } else if (Array.isArray(value) && Object.keys(value).length !== value.length) return reject('invalid_value',{slot:key,expected:def.type,actual:Array.isArray(value) ? 'list' : typeof value});
      if (!validStatusValue(def.type, variables[key]) || (def.enum && !def.enum.includes(variables[key]))) return reject('invalid_value',{slot:key,expected:def.type,actual:Array.isArray(value) ? 'list' : typeof value});
      if (def.mutable === false) {
        if (JSON.stringify(variables[key]) !== JSON.stringify(def.current)) return reject('invalid_value',{slot:key,expected:def.type,actual:Array.isArray(value) ? 'list' : typeof value});
        delete variables[key];
      }
    }
    return {text, panels, valid:true, variables:{...variables}};
  } catch (error) { return reject('invalid_structure',{side,...error.diagnostic}); }
}
