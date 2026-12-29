import {cardFields,initialLayout,maskFields} from './lumeow-layout.mjs';

// In an expanded layout every row expands slots, even rows without parts.
// Only the renderer knows which conditional fields are active for this snapshot.
export function hasProfileSlot(layout, active) {
  return layout.some(row => row.role !== 'history' && (row.content.includes('{{玩家画像}}') ||
    row.parts?.some(part => (!active || active[part.when]) && part.content.includes('{{玩家画像}}'))));
}

// Work fields have already gone through the card importer and budget projection.
export function renderLumeowTurn(snapshot, input, extras = [], texts, stateContract = '', layout = initialLayout(texts)) {
  const c = snapshot.work.content, p = snapshot.panels || {};
  const join = values => values.filter(Boolean).join('\n\n');
  const character = c.characterName || snapshot.work.name || '', user = snapshot.persona?.name || '读者';
  const cast = join([c.multiCastRule, ...(c.supportingRoles || []).map(s => join([s.name,s.description]))]);
  const latest = p.latest && (p.latest.after !== p.after || p.latest.before !== p.before)
    ? join([p.latest.before,p.latest.after])
    : p.hasPrevious ? '输出示例中的面板已填入上一轮保存的状态值。以这些值为起点更新本轮。' : '';
  const values = {
    '主提示词': c.prompt, '角色设定': join([c.identity,c.description,c.personality,c.scenario,cast,
      c.cast && JSON.stringify(c.cast), c.selectedChapter && JSON.stringify(c.selectedChapter)]),
    '故事走向及回复文风': join([c.plotRules,c.replyStyle]),
    '开场白-正文': c.openingReference, '前置状态栏':p.before, '开场白-后置状态栏':p.after,
    '面板输出规范':join([c.outputRules,c.before,c.after]), '后置指令':c.postHistoryInstruction,
    '玩家输入':input.text || '',
  };
  const resolve = source => source.replace(/\{\{([^}]+)\}\}/g, (_,key) =>
    key === '玩家输入' ? input.text : (values[key] || '').replaceAll('{{char}}',()=>character).replaceAll('{{user}}',()=>user));
  const context = [snapshot.persona && JSON.stringify(snapshot.persona), snapshot.summary,
    ...(snapshot.memory || []).map(m=>m.text), ...extras];
  const rules = [latest && '<latest_state>\n'+latest+'\n</latest_state>',
    !p.after && (p.hold ? '本轮只写正文，状态栏单独更新。' : '仅输出本卡启用的面板。没有后置面板时省略后置 HTML 范例。'),
    stateContract && JSON.stringify({variables:c.variables,current:snapshot.state?.variables}),stateContract];
  const explicit = layout.some(row=>row.parts !== undefined);
  const active = {always:true,innerOs:!!extras[0],latest:!!latest,hold:!p.after && p.hold,noPanel:!p.after && !p.hold};
  const profile = join((snapshot.profile || []).map(item => item.fact));
  const memory = snapshot.memory || [];
  const useSlot = explicit && profile && memory.some(item => item.profileFallback) && hasProfileSlot(layout,active);
  const dynamic = {
    '玩家面具':context[0], '会话摘要':snapshot.summary,
    '启用记忆':join(memory.filter(item => !useSlot || !item.profileFallback).map(item => item.text)),
    '玩家画像':profile, '纯聊指令':extras[1], '补充上下文':join(extras.slice(2)),
    '最近面板':latest, '状态字段':rules[2], '状态更新协议':stateContract, '角色名称':character,'玩家称呼':user,
  };
  for (const [name,key] of Object.entries(maskFields)) dynamic[name]=snapshot.persona?.[key] ?? '';
  for (const [name,key] of Object.entries(cardFields)) dynamic[name]=typeof c[key]==='string' ? c[key] : (c[key] == null ? '' : JSON.stringify(c[key]));
  function expand(source) {
    return source.replace(/\{\{([^}]+)\}\}/g,(token,key)=>Object.hasOwn(dynamic,key) ? dynamic[key] || '' : resolve(token));
  }
  const firstSystem = layout.findIndex(row=>row.role==='system');
  const lastSystem = layout.findLastIndex(row=>row.role==='system');
  const messages = [];
  if (!explicit && firstSystem < 0 && join([...context,...rules])) messages.push({role:'system',content:join([...context,...rules])});
  for (const [i,row] of layout.entries()) {
    if (row.role === 'history') {
      messages.push(...(snapshot.messages || []).map(({role,content})=>({role,content})));
      continue;
    }
    let content = explicit ? expand(row.content) : resolve(row.content);
    if (explicit) {
      const fields = content ? [content] : [];
      for (const field of row.parts || []) {
        if (!active[field.when]) continue;
        const tokens = [...field.content.matchAll(/\{\{[^{}]+\}\}/gu)];
        const value = expand(field.content);
        if (field.omitEmpty && (!value.trim() || (tokens.length && tokens.every(([token])=>!expand(token).trim())))) continue;
        fields.push(value);
      }
      content = fields.join('\n\n');
    } else {
      if (i === firstSystem) content = join([content,...context]);
      if (i === lastSystem) content = join([content,...rules]);
    }
    if (row.role === 'user' && row.content.includes('{{玩家输入}}') && input.images?.length)
      content = [{type:'text',text:content}, ...input.images.map(({url,detail})=>({type:'image_url',image_url:{url,detail}}))];
    if (content || row.role === 'user') messages.push({role:row.role,content});
  }
  return messages;
}
