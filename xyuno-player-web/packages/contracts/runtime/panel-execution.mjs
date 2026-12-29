import { isDeepStrictEqual } from 'node:util';
import { parseFragment } from 'parse5';
import { prepareAgentPanels, parseAgentPanels, reconcileUnboundSections } from './agent-panels.mjs';
import { validStatusValue } from './status-filler.mjs';
import { requestFits, agentWorkerFits } from './request-budget.mjs';

export function checkVariableValue(definition, value, requireValue) {
  if (definition.type === 'list' || definition.type === 'rating')
    requireValue(validStatusValue(definition.type, value), 'invalid_variable_value', `变量 ${definition.key} 的值不符合 ${definition.type} 声明。`);
  if (definition.type === 'string')
    requireValue(typeof value === 'string' && value.length <= 1000, 'invalid_variable_value', `变量 ${definition.key} 必须是短文本。`);
  if (definition.type === 'boolean')
    requireValue(typeof value === 'boolean', 'invalid_variable_value', `变量 ${definition.key} 必须是布尔值。`);
  if (definition.type === 'number')
    requireValue(typeof value === 'number' && Number.isFinite(value), 'invalid_variable_value', `变量 ${definition.key} 必须是数字。`);
  if (definition.type === 'integer')
    requireValue(Number.isSafeInteger(value), 'invalid_variable_value', `变量 ${definition.key} 必须是整数。`);
  if (definition.min !== undefined && typeof value === 'number')
    requireValue(value >= definition.min, 'invalid_variable_value', `变量 ${definition.key} 小于允许的最小值。`);
  if (definition.max !== undefined && typeof value === 'number')
    requireValue(value <= definition.max, 'invalid_variable_value', `变量 ${definition.key} 超过允许的最大值。`);
  if (definition.enum)
    requireValue(definition.enum.includes(value), 'invalid_variable_value', `变量 ${definition.key} 不在允许的枚举中。`);
}

function validateFrozenValues(conversation, patch) {
  for (const [key, value] of Object.entries(patch)) {
    const def = conversation.work_snapshot.content.variables[key];
    checkVariableValue({ ...def, key, type: def.type || 'string' }, value, (ok, code, message) => {
      if (!ok) throw Object.assign(new Error(message), {code});
    });
  }
}

const memoryField = label => /^按顺序填\d+项：计数；时间；地点；短期记忆内容/.test(label);
export function eventPanelField(definition) {
  return memoryField(definition?.label) || /约定承诺内容|总结内容；总结内容/.test(definition?.label);
}
export function memoryOperationMapping(data, plan) {
  const definitions = data.conversation.work_snapshot.content.variables;
  const mappings = [];
  for (const [field, binding] of Object.entries(plan.bindings)) {
    const definition = definitions[field];
    if (binding.mutable === false || !memoryField(definition?.label)) continue;
    const value = data.state?.variables?.[field] ?? definition.default;
    mappings.push({
      field, label: definition.label, displayCounter: field+'[0]', currentCount: value?.[0] || 0,
      allowedOperations: ['append_memory'], requiredText: ['time','place','event'],
    });
  }
  return mappings.length
    ? '\n\n本卡字段与展示位置映射\n'+JSON.stringify(mappings)+'\n有新事件时使用对应字段的 append_memory 操作，按本轮正文填写真实的 time、place、event。每个字段只追加一次，计数由程序根据已保存的事件数计算。'
    : '';
}
export const unfilledPanelValue = value => value == null || typeof value === 'string' &&
  (!value.trim() || /^(?:需要\s*填写|待\s*(?:填充|填写|补充|生成)|待填)[。！!…\s]*$/u.test(value.trim()) ||
   /\{\{|\[\s*AI\s*(?:待?填充|填写)/iu.test(value));
const text = v => typeof v==='string' && !unfilledPanelValue(v) && !/<\/?[a-z][^>]*>/i.test(v);
export function jsonPanelEnabled(data,plan){
  const defs=data.conversation.work_snapshot.content.variables;
  return Object.keys(plan.bindings).length>0 && Object.keys(plan.bindings).every(k=>
    !memoryField(defs[k].label) || Number(data.state.variables?.[k]?.[0]||0)<14);
}

export function applyJsonUpdates(data,plan,raw,held,validateVariables = validateFrozenValues, accepted){
  let parsed;
  try {parsed=JSON.parse(raw);} catch {}
  const ops=Array.isArray(parsed)?parsed:parsed?.updates;
  if(!Array.isArray(ops)||ops.length>128)return {...held,error:'invalid_panel_updates'};
  const card=data.conversation.work_snapshot.content, vars={...held.state.variables};
  const used=new Set(),rejected=[];
  for(const op of ops){
    const k=op?.field;
    if(typeof k!=='string'||!Object.hasOwn(plan.bindings,k)||used.has(k)||plan.bindings[k].mutable===false){rejected.push('field');continue;}
    const def=card.variables[k], old=vars[k]??def.default;
    let value;
    if(memoryField(def.label) && op.op==='append_memory' && [op.time,op.place,op.event].every(text)){
      const rows=[];for(let i=1;i+2<(old?.length||0);i+=3)if(text(old[i+2]))rows.push(old.slice(i,i+3));
      if(rows.some(row=>row[2]===op.event)){rejected.push(k);continue;}
      value=[String(rows.length+1),...rows.flat(),op.time,op.place,op.event];
    }else if(op.op==='append_chat' && /群聊消息1/.test(def.label) && [op.speaker,op.original].every(text)){
      const labels=(def.label+(def.description||'')).split('；');
      const indices=labels.flatMap((s,i)=>/^群聊消息\d+/.test(s)?[i]:[]);
      if(!indices.length||indices.some((x,i)=>x!==2+i*2)){rejected.push(k);continue;}
      const tr=op.translation;
      if(tr!=null && typeof tr!=='string'){rejected.push(k);continue;}
      const suffix=tr?'（'+tr+'）':'',msg=op.original.endsWith(suffix)?op.original:op.original+suffix;
      value=[...(old||[])];const pairs=indices.filter(i=>text(value[i])).map(i=>[value[i-1],value[i]]);
      if(pairs.some(([s,t])=>s===op.speaker&&t===msg)){rejected.push(k);continue;}
      pairs.push([op.speaker,msg]);value[0]||=labels[0].replace(/^按顺序填\d+项：/,'');
      pairs.slice(-indices.length).forEach(([s,t],i)=>{value[1+i*2]=s;value[2+i*2]=t;});
    }else if(op.op==='set'&&!memoryField(def.label)&&!/总结内容；总结内容/.test(def.label)){
      value=op.value;
      if(typeof value==='string'&&!text(value)||Array.isArray(value)&&!value.every(text)){rejected.push(k);continue;}
      const count=/^按顺序填(\d+)项/.exec(def.label);
      if(count && (!Array.isArray(value)||value.length!==Number(count[1]))){rejected.push(k);continue;}
    }else{rejected.push(k);continue;}
    try{validateVariables(data.conversation,{[k]:value});}catch{rejected.push(k);continue;}
    vars[k]=value;used.add(k);accepted?.add(k);
  }
  if (!used.size) return rejected.length ? {...held, error:'partial_panel_updates',
    diagnostic:{reason:'invalid_operations',rejected,accepted:[]}} : held;
  const fresh=prepareAgentPanels(card,{...held.state,variables:vars,agentPanels:{}},{before:!!plan.before,after:!!plan.after});
  if(!fresh)return {...held,error:'invalid_panel_updates'};
  const panels={...held.state.agentPanels};
  for(const side of ['before','after'])if(plan[side])panels[side]=fresh[side];
  return {...held,state:{...held.state,variables:vars,agentPanels:panels},changed:!isDeepStrictEqual(vars,held.state.variables),
    ...(rejected.length&&{error:'partial_panel_updates',diagnostic:{reason:'invalid_operations',rejected,accepted:[...used]}})};
}

export function panelUpdateMessages(data, plan, prose, budget, template) {
  const card = data.conversation.work_snapshot.content;
  const system = '你负责协作小说的状态栏。正文已经定稿。从本轮输入和正文提取实际发生的变化，在最近有效面板上更新。保持模板的完整嵌套、标签、类名、绑定属性、字段顺序；未变的值照录。仅输出启用的前置面板和后置面板，前置按原结构直接输出，后置完整包在 <state> 与 </state> 中。不要输出小说正文、解释或代码围栏。';
  const current = {character:card.characterName, reader:data.conversation.persona_snapshot?.name,
    rules:[card.outputRules,plan.before && card.before,plan.after && card.after].filter(Boolean),
    input:data.input, prose, latest:plan.latest};
  const example = {before:plan.before,after:plan.after};
  const mapping = template?.system?.startsWith('[JSON updates v1]') ? memoryOperationMapping(data, plan) : '';
  let fallback = null;
  for (const payload of [{...current,example},current]) {
    let input = JSON.stringify(payload);
    let instructions = template?.system ?? system;
    if (template) {
      const fields = {'card.characterName':current.character,'user.name':current.reader,'user.input':current.input,
        'turn.prose':prose,'card.outputRules':card.outputRules,'card.before':plan.before && card.before,
        'card.after':plan.after && card.after,'panel.latest':plan.latest,'panel.example':payload.example,
        'panel.variables':Object.fromEntries(Object.keys(plan.bindings).map(key=>[key,{
          ...card.variables[key],value:data.state?.variables?.[key] ?? card.variables[key].default,
        }]))};
      if(template.system.startsWith('[JSON updates v1]')) fields['card.outputRules']=[card.prompt,card.outputRules].filter(Boolean).join('\n');
      input = template.input.replace(/\$\{([^}]+)\}/g,(_,key)=>JSON.stringify(fields[key] ?? ''));
      instructions = instructions.replaceAll('${card.outputRules}', () => JSON.stringify(fields['card.outputRules'] ?? ''));
    }
    const messages = [{role:'system',content:instructions},{role:'user',content:input}];
    if (!requestFits(messages,budget) || !agentWorkerFits(messages,budget)) continue;
    if (!mapping) return messages;
    fallback ??= messages;
    const mapped = [messages[0],{role:'user',content:input+mapping}];
    if (requestFits(mapped,budget) && agentWorkerFits(mapped,budget)) return mapped;
  }
  return fallback;
}

// Keep the original task and the received bytes intact. If the complete
// history no longer fits, retain the system rules and the current user turn.
export function panelContinuationMessages(messages, partial, budget) {
  const tail = [
    {role:'assistant',content:partial},
    {role:'user',content:'上一条回答已在传输结束处中断。只输出接在最后一个字符之后的剩余部分，补全本轮正文和规定的后置状态栏后结束。不要重述已输出的文字或状态栏，不要解释。'},
  ];
  const current = messages.findLastIndex(m=>m.role === 'user');
  for (const context of [messages,messages.filter((m,i)=>m.role === 'system' || i >= current)]) {
    const result = [...context,...tail];
    if (requestFits(result,budget) && agentWorkerFits(result,budget)) return result;
  }
  return null;
}

// A pair of panels and its gameplay values describe the same turn. Keep the
// previous pair if any bound value would violate the frozen card's schema.
export function applyPanelAnswer(conversation, current, raw, plan, mode, validateVariables = validateFrozenValues) {
  const parsed = parseAgentPanels(raw, plan);
  if (mode === 'full' && plan.singleSnapshot && !parsed.valid && parsed.boundFields) {
    const variables = {...current.variables};
    const accepted = [], missing = new Map([...parsed.expectedFields].map(([k,v])=>[k,new Set(v)]));
    for (const [key, entries] of parsed.boundFields) {
      const def = conversation.work_snapshot.content.variables[key];
      if (!def || def.mutable === false) continue;
      let value;
      const used = [];
      if (def.type === 'list') {
        value = [...(variables[key] || def.default || [])];
        for (const [index,text] of entries) {
          if (!Number.isInteger(index) || unfilledPanelValue(text) || /<\/?[a-z][^>]*>/i.test(text)) continue;
          while (value.length < index) value.push('');
          value[index] = text;
          used.push(index);
        }
      } else {
        const raw = entries.get(null);
        if (unfilledPanelValue(raw) || /<\/?[a-z][^>]*>/i.test(raw)) continue;
        if (def.type === 'number' || def.type === 'integer') value = Number(raw);
        else if (def.type === 'boolean') {
          if (raw !== 'true' && raw !== 'false') continue;
          value = raw === 'true';
        } else if (def.type === 'rating') {
          value = {...(variables[key] ?? def.default),v:Number(raw)};
        } else value = raw;
        used.push(null);
      }
      if (!used.length) continue;
      try { validateVariables(conversation,{[key]:value}); }
      catch (error) {
        if (!['invalid_variable_value','invalid_variables','invalid_variable'].includes(error.code)) throw error;
        continue;
      }
      variables[key] = value;
      accepted.push(key);
      for (const index of used) missing.get(key).delete(index);
    }
    if (accepted.length) {
      const rebuilt = prepareAgentPanels(conversation.work_snapshot.content,{variables,persona:current.persona},
        {before:!!plan.before,after:!!plan.after});
      const agentPanels = {...current.agentPanels};
      for (const side of ['before','after']) if (plan[side]) agentPanels[side] = rebuilt[side];
      const held = [...missing].flatMap(([k,indices])=>[...indices].map(i=>i === null ? k : k+'['+i+']'));
      return {text:parsed.text,state:{...current,variables,agentPanels},
        ...(held.length && {error:'partial_panel_updates',diagnostic:{reason:'incomplete_bound_fields',held,accepted}}),
        changed:!isDeepStrictEqual(current.variables,variables) ||
        !isDeepStrictEqual(current.agentPanels,agentPanels)};
    }
  }
  let accepted = mode === 'full' && parsed.valid;
  const patch = parsed.variables || {};
  if (accepted && Object.keys(patch).length) {
    try {
      validateVariables(conversation, patch);
      for (const key of Object.keys(patch)) {
        const field = conversation.work_snapshot.content.variables[key];
        if (field.mutable === false && !isDeepStrictEqual(patch[key], current.variables?.[key] ?? field.default))
          accepted = false;
      }
    } catch (error) {
      if (!['invalid_variable_value', 'invalid_variables', 'invalid_variable'].includes(error?.code)) throw error;
      accepted = false;
    }
  }
  const partial = mode === 'full' && parsed.diagnostic?.reason === 'incomplete_html_sections';
  const panels = {...(accepted || partial ? parsed.panels : plan.latest)};
  for (const side of ['before','after']) {
    // A reader can hide one side in pure chat. Preserve its last checkpoint
    // for the next turn on which that side is enabled again.
    if (!plan[side] && current.agentPanels?.[side] && conversation.work_snapshot.content.presentation?.[side])
      panels[side] = current.agentPanels[side];
  }
  const variablesChanged = accepted && Object.entries(patch).some(([key,value]) => !isDeepStrictEqual(value,current.variables?.[key]));
  return {
    text: parsed.text,
    state: { ...current, agentPanels: panels, ...(variablesChanged ? {variables:{...current.variables,...patch}} : {}) },
    changed: variablesChanged || !isDeepStrictEqual(current.agentPanels, panels),
    ...(mode === 'full' && !accepted ? {error:partial ? 'partial_panel_updates' : 'invalid_agent_panels',
      diagnostic:parsed.diagnostic || {reason:'variable_validation'}} : {}),
  };
}

// A second model reply may revise fields that already passed on the first
// attempt. Only consider the intersection of held and newly verified sections.
export function mergeRepairedPanelSections(plan, initial, repaired) {
  const report = initial.diagnostic;
  if (report?.reason !== 'incomplete_html_sections' ||
      repaired.error && repaired.diagnostic?.reason !== 'incomplete_html_sections') return initial;
  const verified = repaired.error ? new Set(repaired.diagnostic.acceptedSections) : null;
  const eligible = new Set(report.heldSections.filter(section=>!verified || verified.has(section)));
  if (!eligible.size) return initial;
  const {panels,acceptedSections} = reconcileUnboundSections(plan,repaired.state.agentPanels,initial.state.agentPanels,eligible);
  if (!acceptedSections.length) return initial;
  const accepted = new Set(acceptedSections);
  const failures = report.failures.filter(f=>!accepted.has(f.section));
  const state = {...initial.state,agentPanels:panels};
  return {text:initial.text,state,changed:initial.changed || !isDeepStrictEqual(panels,initial.state.agentPanels),
    ...(failures.length && {error:'partial_panel_updates',diagnostic:{reason:'incomplete_html_sections',
      acceptedSections:[...report.acceptedSections,...acceptedSections],heldSections:failures.map(f=>f.section),failures}})};
}

// Use the received bytes for the candidate. The caller must validate the whole
// front/footer pair against the frozen template before accepting it.
export function wrapPanelFooter(raw, plan) {
  if (!plan.after || typeof raw !== 'string' || raw.length > 2 * plan.limit + 32) return null;
  const markers = raw.match(/<\/?state\b/gi) || [];
  if (markers.length === 1 && markers[0].toLowerCase() === '<state') return raw + '</state>';
  if (markers.length) return null;
  const elements = html => parseFragment(html, {sourceCodeLocationInfo:true}).childNodes.filter(n => n.tagName);
  const expected = elements(plan.after)[0];
  if (!expected) return null;
  const footer = elements(raw).slice(elements(plan.before).length).find(node =>
    node.tagName === expected.tagName && expected.attrs.every(attr =>
      node.attrs.some(actual => actual.name === attr.name && actual.value === attr.value)));
  const start = footer?.sourceCodeLocation?.startOffset;
  if (start === undefined) return null;
  return raw.slice(0, start) + '<state>' + raw.slice(start) + '</state>';
}
