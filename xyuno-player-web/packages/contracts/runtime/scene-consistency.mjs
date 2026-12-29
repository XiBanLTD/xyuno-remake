import { parseFragment } from 'parse5';

function timeOf(value) {
  if (typeof value !== 'string') return undefined;
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (m && Number(m[1]) < 24 && Number(m[2]) < 60) return Number(m[1]) * 60 + Number(m[2]);
  return undefined;
}

function narrativeText(body) {
  const root = parseFragment(body);
  const pending = root.childNodes.map(node => [node, false]);
  const texts = [];
  while (pending.length) {
    const [node, narrating] = pending.pop();
    if (node.nodeName === '#text' && narrating) texts.push(node.value);
    if (['message', 'aside', 'os', 'script', 'style', 'state'].includes(node.tagName)) continue;
    const include = narrating || ['scene', 'stage', 'narration'].includes(node.tagName);
    for (const child of node.childNodes || []) pending.push([child, include]);
  }
  return texts.join(' ');
}

// Compare declared observations only. A warning never proposes a state patch.
export function sceneConsistency(previous = {}, current = {}, reply = '') {
  const warnings = [];
  if (!['clock', 'place', 'weather'].some(key => Object.hasOwn(current, key))) return null;
  const oldClock = timeOf(previous.clock), clock = timeOf(current.clock);
  const sameDay = current.date === previous.date && current.day === previous.day;
  if (sameDay && clock !== undefined && oldClock !== undefined && clock < oldClock)
    warnings.push({ code: 'TIME_REGRESSED', field: 'clock' });
  if (sameDay && clock !== undefined && clock === oldClock && previous.place && current.place && current.place !== previous.place)
    warnings.push({ code: 'SCENE_CONFLICT', field: 'place' });
  if (typeof current.weather === 'string' && /^(晴|晴天|晴朗|大晴天)$/.test(current.weather) &&
      /(?:正在下雨|下起(?:了)?雨|雨下个不停|大雨倾盆|^(?:外面)?下雨了?[。！!]?\s*$)/u.test(narrativeText(reply).trim()))
    warnings.push({ code: 'SCENE_CONFLICT', field: 'weather' });
  return warnings;
}
