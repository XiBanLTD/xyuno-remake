import { parseFragment } from 'parse5';

const cache = new Map();
function bindings(html) {
  if (!html?.includes('data-slot')) return [];
  if (cache.has(html)) return cache.get(html);
  const slots = [];
  const nodes = [...parseFragment(html).childNodes].reverse();
  while (nodes.length) {
    const node = nodes.pop();
    const key = node.attrs?.find(a => a.name === 'data-slot')?.value;
    if (key && /^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(key)) {
      const index = node.attrs.find(a => a.name === 'data-slot-index')?.value;
      const conditions = [];
      for (let n=node; n?.attrs; n=n.parentNode) {
        const test = n.attrs.find(a=>a.name === 'data-if');
        if (test) conditions.push(test.value);
      }
      slots.push([key, index !== undefined && /^(?:0|[1-5]?\d|6[0-3])$/.test(index) ? Number(index) + 1 : 0, conditions]);
    }
    if (node.childNodes) nodes.push(...[...node.childNodes].reverse());
  }
  if (cache.size >= 32) cache.delete(cache.keys().next().value);
  cache.set(html, slots);
  return slots;
}

export function statusSlots(content, values, sides = ['before','after']) {
  const slots = Object.create(null);
  for (const side of sides) {
    for (const [key, count, conditions] of bindings(content.presentation?.[side])) {
      if (values && conditions.some(k=>!Object.hasOwn(values,k) || values[k] == null || values[k] === false ||
          values[k] === '' || Array.isArray(values[k]) && !values[k].length)) continue;
      const field = content.variables?.[key];
      if (field?.mutable === false || !['string','list'].includes(field?.type)) continue;
      slots[key] = Math.max(slots[key] || 0, field.type === 'list' ? Math.max(1,count) : 0);
    }
  }
  return slots;
}

// Earlier imports appended this exact machine-generated suffix to the author's text.
export function authoredOutputRules(content) {
  const source = content.outputRules || '';
  if (!source.includes('【本卡每轮的完整回答】')) return source;
  const match = /(?:^|\n)【本卡每轮的完整回答】正文后必须另起一行输出一个闭合的 <state> JSON 块。第一次对话时两栏尚未初始化，即使玩家只打招呼，也要用当前场景和角色反应填好两栏。以后只更新变化项。\n((?:(?:前置|后置)栏字段：[A-Za-z0-9_、]+\n){1,2})按状态声明逐项填写；列表用短文本数组。格式示意：<state>[^\n]+<\/state>。填写真实数值，提交前检查前后两栏；状态块置于整条回复末尾，取代源卡要求输出的组件标签及状态栏 HTML。$/.exec(source);
  if (!match) return source;
  const slots = statusSlots(content);
  const keys = [...match[1].matchAll(/字段：([^\n]+)/g)].flatMap(m => m[1].split('、'));
  return keys.every(k => Object.hasOwn(slots,k)) ? source.slice(0,match.index) : source;
}
