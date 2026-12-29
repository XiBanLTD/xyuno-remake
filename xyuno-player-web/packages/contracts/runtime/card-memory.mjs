// Recognize the counter and repeated row structure on imported, already-bound cards.
// Field names are assigned by import and are different across works.
import { defaultTreeAdapter as dom, parseFragment, serializeOuter } from 'parse5';

const attr = (node, name) => node.attrs?.find((a) => a.name === name)?.value;
function descendants(root) {
  const result = [],
    stack = [...(root.childNodes || [])].reverse();
  while (stack.length) {
    const node = stack.pop();
    result.push(node);
    if (node.childNodes) stack.push(...[...node.childNodes].reverse());
  }
  return result;
}
const textOf = (node) =>
  descendants(node)
    .filter((n) => n.nodeName === '#text')
    .map((n) => n.value)
    .join('');
function memoryPanels(root) {
  let short, long;
  for (const panel of descendants(root).filter((n) => n.tagName === 'details')) {
    const summary = panel.childNodes.find((n) => n.tagName === 'summary');
    if (!summary) continue;
    const heading = textOf(summary);
    const isShort = /短期记忆/.test(heading) && /\/\s*15/.test(heading);
    if (!isShort && !/^\s*长期记忆\s*$/.test(heading)) continue;
    const slots = descendants(panel).filter((n) => attr(n, 'data-slot-index') !== undefined);
    const key = attr(slots[0] || {}, 'data-slot');
    if (
      !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(key || '') ||
      !slots.every((n, i) => attr(n, 'data-slot') === key && attr(n, 'data-slot-index') === String(i))
    )
      continue;
    const stride = isShort ? 3 : 1,
      offset = isShort ? 1 : 0;
    if (slots.length < offset + 2 * stride || (slots.length - offset) % stride) continue;
    if (isShort && !descendants(summary).includes(slots[0])) continue;
    // Find the repeated sibling rows without depending on the author's CSS classes.
    let row = slots[offset];
    const ancestors = new Set();
    for (let n = slots[offset + stride]; n && n !== panel; n = n.parentNode) ancestors.add(n);
    while (row.parentNode !== panel && !ancestors.has(row.parentNode)) row = row.parentNode;
    const rows = row.parentNode.childNodes.filter((n) => n.tagName);
    if (
      rows.length !== (slots.length - offset) / stride ||
      !rows.every(
        (n, i) => n.tagName === row.tagName && [n, ...descendants(n)].includes(slots[offset + i * stride]),
      )
    )
      continue;
    const info = { panel, key, rows, stride, offset };
    if (isShort) {
      if (short) return null;
      short = info;
    } else {
      if (long) return null;
      long = info;
    }
  }
  return short &&
    long &&
    short.key !== long.key &&
    !descendants(short.panel).includes(long.panel) &&
    !descendants(long.panel).includes(short.panel)
    ? { short, long }
    : null;
}

// Read pre-existing numbered rows. Keep the counter exactly as stored, even
// when it disagrees with the rows; it is an ordinary author-controlled value.
function unnumberedShortRows(list) {
  const rows = list[0] === 'item' && /^\d+$/.test(list[1]) ? list.slice(1) : list;
  const [count, ...fields] = rows;
  if (fields.length && fields.length !== 3 * Number(count) && fields.length % 4 === 0 &&
      fields.every((v, i) => i % 4 !== 0 || (/^\d{1,2}$/.test(v) && Number(v) === i / 4 + 1)))
    return [count, ...fields.filter((_,i) => i % 4 !== 0)];
  return rows;
}

export function expandMemoryRows(root, values, { fillNewSlots = false } = {}) {
  const panels = memoryPanels(root);
  if (!panels) return values;
  const stored = values?.[panels.short.key];
  if (Array.isArray(stored)) {
    const plain = unnumberedShortRows(stored);
    if (plain !== stored) values = {...values, [panels.short.key]:plain};
  }
  for (const info of [panels.short, panels.long]) {
    const list = values?.[info.key];
    if (!Array.isArray(list)) continue;
    const size = Math.ceil((list.length - info.offset) / info.stride);
    if (size <= info.rows.length) continue;
    const [first] = info.rows,
      parent = first.parentNode;
    const source = serializeOuter(first);
    for (let i = info.rows.length; i < size; i++) {
      const clone = parseFragment(source).childNodes[0];
      for (const n of [clone, ...descendants(clone)]) {
        const index = n.attrs?.find((a) => a.name === 'data-slot-index');
        if (index) {
          index.value = String(Number(index.value) + i * info.stride);
          if (fillNewSlots) {
            for (const child of [...n.childNodes]) dom.detachNode(child);
            dom.insertText(n, String(list[Number(index.value)] ?? ''));
          }
        }
        if (n.nodeName === '#text')
          n.value = info.offset
            ? n.value.replace(/^(\s*)01(?=[.．、])/, (_, space) => space + String(i + 1).padStart(2, '0'))
            : n.value.replace(/(长期记忆\s*)001/, (_, prefix) => prefix + String(i + 1).padStart(3, '0'));
      }
      dom.appendChild(parent, clone);
    }
  }
  return values;
}
