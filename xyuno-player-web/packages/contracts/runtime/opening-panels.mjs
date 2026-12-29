import { parseFragment, serialize, serializeOuter } from 'parse5';

const textOf = node => node.nodeName === '#text' ? node.value : (node.childNodes || []).map(textOf).join(' ');
const attr = (node, key) => node.attrs?.find(a => a.name === key)?.value;
export function openingPanelNode(node) {
  if (!['div','section','aside','header','table','dl','details','scene'].includes(node.tagName)) return false;
  const identity = [attr(node,'id'),attr(node,'class')].join(' ');
  if (/(?:^|[\s_-])(?:waypoint|scene-bar|scene-panel|pre-status|before-status|status-before|time-location)(?:$|[\s_-])/i.test(identity)) return true;
  if (!node.childNodes?.some(n => n.tagName)) return false;
  const labels = textOf(node);
  const fieldStructure = node.childNodes.filter(n => n.tagName && /^(?:div|p|dl|dt|time|span|tr|li)$/.test(n.tagName));
  return /(?:时间|日期|时刻|\b(?:time|date)\b)/iu.test(labels) &&
    /(?:地点|位置|场所|\b(?:place|location|loc\.)\b)/iu.test(labels) &&
    (node.tagName === 'header' || /(?:header|status|scene|panel|banner|waypoint)/i.test(identity) ||
      fieldStructure.some(n => /^\s*(?:时间|日期|time|date)\s*[：:]/iu.test(textOf(n))) &&
      fieldStructure.some(n => /^\s*(?:地点|位置|location|place)\s*[：:]/iu.test(textOf(n))));
}

// Old imports kept unknown opening blocks in indexed, display-only templates.
// Project only a preceding, unambiguous panel. Work snapshots remain immutable.
export function projectOpeningPanels(presentation) {
  if (!presentation?.bodyCode || presentation.before?.trim() || !presentation.bodyCode.includes('data-xyuno-opening-index="0"')) return presentation;
  const root = parseFragment(presentation.bodyCode), before = [];
  const keep = [];
  let leading = true;
  for (const n of root.childNodes) {
    if (n.nodeName === '#text' && !n.value.trim()) { keep.push(n); continue; }
    const contents = n.content?.childNodes?.filter(c => c.tagName || c.value?.trim());
    if (leading && attr(n,'data-xyuno-opening-index') === '0' && contents?.length === 1 && openingPanelNode(contents[0]))
      before.push(serialize(n.content));
    else { leading = false; keep.push(n); }
  }
  return before.length ? {...presentation,before:before.join('\n'),bodyCode:keep.map(serializeOuter).join('')} : presentation;
}
