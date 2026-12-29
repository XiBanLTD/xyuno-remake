import { xmlPanelRoots } from './xml-panels.mjs';
import { defaultTreeAdapter as dom, parseFragment, serialize } from 'parse5';

const knownFields = [
  [/^当前时间/u,'clock'], [/^当前天气/u,'weather'], [/^当前地点/u,'place'],
  [/^上帝视角概述/u,'sceneSummary'], [/^当前关系/u,'relationship'],
  [/当前穿着/u,'outfit'], [/当前心情/u,'mood'], [/当前心理活动/u,'innerThought'],
  [/当前日记/u,'diary'], [/手机浏览记录/u,'browsing'], [/购物车物品/u,'cart'],
  [/备忘录/u,'memos'], [/本楼层/u,'comments'], [/重要约定/u,'promises'],
];
const excluded = new Set(['script','style','textarea','code','pre','template']);
const cache = [];

function placeholders(text, declared) {
  const matches = [];
  const marker = /\[AI(待)?填充[：:]/gu;
  for (let match; (match = marker.exec(text));) {
    let end = marker.lastIndex, depth = 1;
    for (; end < text.length && depth; end++) {
      if (text[end] === '[') depth++;
      if (text[end] === ']') depth--;
    }
    if (depth) break;
    matches.push([match.index, end, text.slice(marker.lastIndex, end - 1), Boolean(match[1])]);
    marker.lastIndex = end;
  }
  if (matches.length) return matches;
  const value = text.trim();
  let rule;
  if (/^(?:[（(]?(?:请)?填充|模拟.{1,70}随机填充)/u.test(value)) rule = value.replace(/^[（(]|[）)]$/gu, '');
  else if (/^\d+L[:：]\s*评论$/u.test(value)) rule = '本楼层对该帖的评论';
  else if (/^(?:朋友|角色)发出的群聊内容/u.test(value)) rule = value;
  else if (/^\{\{friend\d+\}\}$/.test(value) && !declared.has(value.slice(2,-2))) rule = '群聊中发言的朋友姓名';
  const start = text.indexOf(value);
  return rule ? [[start, start + value.length, rule]] : [];
}

function compile(before, after, declared) {
  const groups = new Map(), roots = new Map();
  const panels = new Map(), panelGroups = [];
  function pendingGroup(parent, side, rule) {
    let panel = parent;
    while (panel.parentNode && !['details','section'].includes(panel.tagName)) panel = panel.parentNode;
    let group = panels.get(panel);
    // Reserve room for the list instruction within the 80 + 500 character contract.
    if (rule.length > 560) throw new RangeError('状态栏单项待填充说明最多支持 560 个字符。');
    if (!group || group.slots.length === 64 || group.rule.length + rule.length + 1 > 560) {
      group = {side,rule,slots:[]};
      panels.set(panel,group);
      panelGroups.push(group);
    } else group.rule += '；' + rule;
    return group;
  }
  for (const [side, html] of [['before',before], ['after',after]]) {
    if (typeof html !== 'string' || !html || xmlPanelRoots(html)) continue;
    const root = parseFragment(html), stack = [...root.childNodes].reverse();
    while (stack.length) {
      const node = stack.pop();
      if (node.nodeName !== '#text') {
        if (node.childNodes && !excluded.has(node.tagName) && !node.attrs?.some(a => a.name === 'data-slot'))
          stack.push(...[...node.childNodes].reverse());
        continue;
      }
      const parent = node.parentNode;
      if (!parent.tagName) continue;
      const text = node.value, matches = placeholders(text, declared);
      if (!matches.length) continue;
      roots.set(side, root);
      let cursor = 0;
      for (const [start,end,rule,pending] of matches) {
        const id = side+'\n'+rule;
        let group = pending ? pendingGroup(parent, side, rule) : groups.get(id);
        if (!group) {
          if (groups.size + declared.size >= 32)
            throw new RangeError('状态栏包含超过 32 个不同的玩法变量，请合并重复的填充要求。');
          group = {side,rule,slots:[]};
          groups.set(id, group);
        }
        if (group.slots.length >= 64) throw new RangeError('同一状态变量最多支持 64 项，请合并重复的填充要求。');
        if (matches.length === 1 && parent.childNodes.length === 1 && !text.slice(0,start).trim() && !text.slice(end).trim()) {
          group.slots.push(parent);
          cursor = text.length;
        } else {
          const slot = dom.createElement('span','http://www.w3.org/1999/xhtml',[]);
          if (start > cursor) dom.insertTextBefore(parent,text.slice(cursor,start),node);
          dom.insertBefore(parent,slot,node);
          group.slots.push(slot);
          cursor = end;
        }
      }
      if (cursor < text.length) dom.insertTextBefore(parent,text.slice(cursor),node);
      dom.detachNode(node);
    }
  }
  if (!groups.size && !panelGroups.length) return;
  if (groups.size + panelGroups.length + declared.size > 32)
    throw new RangeError('状态栏包含超过 32 个不同的玩法变量，请合并重复的填充要求。');
  const variables = {}, counts = {before:0,after:0};
  for (const {side,rule,slots} of [...groups.values(), ...panelGroups]) {
    const label = rule.replace(/^(?:请)?填充/u,'').replaceAll('{{char}}','角色').replaceAll('{{user}}','玩家');
    let key = knownFields.find(([pattern])=>pattern.test(label))?.[1];
    while (!key || declared.has(key)) key = (side === 'before' ? 'scene' : 'detail') + (++counts[side]);
    declared.add(key);
    const repeated = slots.length > 1;
    const instruction = (repeated ? '按顺序填'+slots.length+'项：' : '') + label;
    variables[key] = {type:repeated?'list':'string',label:instruction.slice(0,80),default:repeated?[]:'',
      ...(instruction.length>80 ? {description:instruction.slice(80,580)} : {})};
    slots.forEach((slot,index)=>{
      slot.attrs.push({name:'data-slot',value:key});
      if (repeated) slot.attrs.push({name:'data-slot-index',value:String(index)});
    });
  }
  return {variables, presentation:Object.fromEntries([...roots].map(([side,root])=>[side,serialize(root)]))};
}

// Cache only the display source, variable names and generated additions. Two
// works with the same markup can still have different defaults or permissions.
export function bindImportedStatus(content) {
  const {before,after} = content?.presentation || {};
  const hint = /填充|评论|发出的群聊内容|\{\{friend\d+\}\}|&#/u;
  if (!hint.test(before || '') && !hint.test(after || '')) return;
  const names = Object.keys(content.variables || {}).sort(), key = JSON.stringify(names);
  let entry = cache.find(item => item.before === before && item.after === after && item.key === key);
  if (!entry) {
    entry = {before,after,key};
    try { entry.result = compile(before, after, new Set(names)); }
    catch (error) {
      if (!(error instanceof RangeError)) throw error;
      entry.error = error.message;
    }
    if (cache.length === 16) cache.shift();
    cache.push(entry);
  }
  if (entry.error) throw new RangeError(entry.error);
  if (entry.result) return {
    presentation:{...content.presentation,...entry.result.presentation},
    variables:{...content.variables,...structuredClone(entry.result.variables)},
  };
}

// Historical cards can exceed today's declaration limits. Keep them readable
// with their existing definitions if all of their slots cannot be bound.
export function projectLegacyStatusContent(content) {
  try {
    const patch = bindImportedStatus(content);
    return patch ? {...content, ...patch} : content;
  } catch (error) {
    if (error instanceof RangeError) return content;
    throw error;
  }
}
