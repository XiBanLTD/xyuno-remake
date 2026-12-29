import { parseFragment } from 'parse5';
import { prepareAgentPanels, panelInterruption } from './agent-panels.mjs';
import { applyPanelAnswer, mergeRepairedPanelSections, panelUpdateMessages, unfilledPanelValue, checkVariableValue, wrapPanelFooter } from './panel-execution.mjs';
import { requestFits, agentWorkerFits } from './request-budget.mjs';

// Only insert into top-level text with an explicit, card-declared speaker.
// A quote inside narration, a different tag, or a quotation of prose is ambiguous.
export function repairDialogueTags(source, card) {
  let repaired = 0, unresolved = 0;
  const names = new Set([card.characterName || card.name, ...(card.protagonists || []).map(r=>r.name),
    ...(card.supportingRoles || []).map(r=>r.name)].filter(Boolean));
  const convention = [card.outputRules,card.opening,card.presentation?.css,card.prompt].some(s=>
    typeof s === 'string' && /<message\b|\.xyuno-message\b/i.test(s));
  if (!convention || /\x60\x60\x60|~~~/u.test(source)) return {text:source,repaired,unresolved};
  const insertions = [];
  for (const node of parseFragment(source,{sourceCodeLocationInfo:true}).childNodes) {
    if (node.nodeName !== '#text' || !node.sourceCodeLocation) continue;
    const {startOffset,endOffset} = node.sourceCodeLocation;
    const text = source.slice(startOffset,endOffset);
    unresolved += (text.match(/“[^“”\n]+”/gu) || []).length;
    for (const match of text.matchAll(/^(?<prefix>[ \t]*(?<speaker>[^\s：:“”<>]{1,40}?)(?:说道|问道|答道|说|问|答)?[：:][ \t]*)(?<quote>“[^“”<>\n]+”)[ \t]*(?=\r?$)/gmu)) {
      const name = match.groups.speaker;
      if (!names.has(name) || /[&"'<>]/u.test(name)) continue;
      const start = startOffset+match.index+match.groups.prefix.length;
      insertions.push([start,start+match.groups.quote.length,name]);
    }
  }
  let text = source;
  for (const [start,end,name] of insertions.reverse()) {
    text = text.slice(0,start)+'<message speaker="'+name+'">'+text.slice(start,end)+'</message>'+text.slice(end);
    repaired++;
  }
  return {text,repaired,unresolved:unresolved-repaired};
}

function fieldTargets(card, plan, held, state) {
  return held.map(address=>{
    const [,key,offset] = /^([a-zA-Z][a-zA-Z0-9_]*)(?:\[(\d+)\])?$/.exec(address) || [];
    if (!Object.hasOwn(plan.bindings,key) || plan.bindings[key].mutable === false) return null;
    const def = card.variables[key], old = state.variables?.[key] ?? def.default;
    const index = offset === undefined ? null : Number(offset);
    return {address,key,index,type:index === null ? def.type : 'string',label:def.label,description:def.description,
      min:def.min,max:def.max,enum:def.enum,previous:index === null ? old : old?.[index]};
  }).filter(Boolean);
}

function mergeFields(data, plan, held, targets, raw) {
  let updates;
  try { updates = JSON.parse(raw)?.updates; } catch {}
  if (!Array.isArray(updates)) return held;
  const allowed = new Set(targets.map(t=>t.address)), values = new Map();
  for (const op of updates) {
    if (!allowed.has(op?.address)) continue;
    values.set(op.address,values.has(op.address) ? undefined : op.value);
  }
  const card = data.conversation.work_snapshot.content, variables = {...held.state.variables}, remaining = [];
  for (const {address,key,index} of targets) {
    const value = values.get(address), def = card.variables[key];
    if (unfilledPanelValue(value) || (index !== null && typeof value !== 'string') ||
        (typeof value === 'string' && /<\/?[a-z][^>]*>/i.test(value))) { remaining.push(address); continue; }
    let next = value;
    if (index !== null) {
      next = [...(variables[key] ?? def.default ?? [])];
      while (next.length < index) next.push('');
      next[index] = value;
    }
    let valid = true;
    checkVariableValue(def,next,ok=>{if (!ok) valid=false;});
    if (!valid) { remaining.push(address); continue; }
    variables[key] = next;
  }
  if (remaining.length === targets.length) return held;
  const state = {...held.state,variables,agentPanels:{...held.state.agentPanels}};
  const fresh = prepareAgentPanels(card,{variables,persona:state.persona},{before:!!plan.before,after:!!plan.after});
  for (const side of ['before','after']) if (plan[side]) state.agentPanels[side] = fresh[side];
  return {text:held.text,state,changed:true,...(remaining.length && {error:'partial_panel_updates',
    diagnostic:{reason:'incomplete_bound_fields',held:remaining}})};
}

function restoreFooter(data, plan, raw, repairState) {
  const wrapped = wrapPanelFooter(raw,plan);
  if (!wrapped) return null;
  // Require the entire authored panel to match before trusting an inferred boundary.
  const state = repairState ?? data.state;
  const strict = applyPanelAnswer(data.conversation,state,wrapped,plan,'full');
  if (!strict.error) return strict;
  if (!repairState || strict.text.trim()) return null;
  return strict.error === 'partial_panel_updates' ? strict : null;
}

export async function recoverSinglePanel(data, plan, answer, initial, budget, generate) {
  let output = initial;
  const audit = {action:'none',calls:0};
  const start = Date.now();
  if (output.error && output.text.trim()) {
    const suffix = panelInterruption(answer.text,plan,answer.finish_reason ?? 'stop')?.suffix;
    if (suffix) {
      const local = applyPanelAnswer(data.conversation,data.state,answer.text+suffix,plan,'full');
      if (!local.error && local.text === output.text) { output = local; audit.action = 'close_state'; }
    }
    if (output.error && !/<\/?state\b/i.test(answer.text)) {
      const local = restoreFooter(data,plan,answer.text);
      if (local?.text.trim()) { output = local; audit.action = 'wrap_state'; }
    }
    if (output.error) {
      const card = data.conversation.work_snapshot.content;
      const targets = fieldTargets(card,plan,output.diagnostic?.held || [],output.state);
      const fieldsOnly = targets.length > 0;
      audit.action = fieldsOnly ? 'repair_fields' : 'repair_panel';
      const messages = fieldsOnly ? [{role:'system',content:'根据本轮输入、定稿正文和上轮状态补写指定字段。只返回 JSON 对象 {"updates":[{"address":"指定位置","value":"对应类型的值"}]}。同一地址只返回一次。'},
        {role:'user',content:JSON.stringify({input:data.input,prose:output.text,rules:[card.outputRules,card.before,card.after],
          previous:plan.latest,targets})}] : panelUpdateMessages(data,plan,output.text,budget);
      if (messages && requestFits(messages,budget) && agentWorkerFits(messages,budget)) {
        audit.calls = 1;
        const update = await generate(messages,fieldsOnly);
        if (update.skipped) audit.failure = update.skipped;
        else if (fieldsOnly) output = mergeFields(data,plan,output,targets,update.text);
        else {
          let repaired = update.text;
          const previous = plan.latest?.after?.trim();
          if (!plan.before && previous && repaired.trimStart().startsWith(previous)) {
            const rest = repaired.trimStart().slice(previous.length).trim();
            if (/^<state>[\s\S]*<\/state>$/i.test(rest)) repaired = rest;
          }
          let panel = applyPanelAnswer(data.conversation,output.state,repaired,plan,'full');
          if (panel.text.trim() || (panel.error && panel.error !== 'partial_panel_updates')) {
            panel = restoreFooter(data,plan,update.text,output.state);
            if (panel) audit.wrapped_footer = true;
          }
          if (panel) {
            if (output.diagnostic?.reason === 'incomplete_html_sections')
              panel = mergeRepairedPanelSections(plan,output,panel);
            output = {...panel,text:initial.text};
          }
        }
      } else audit.failure = 'panel_context_limit';
      audit.requested_fields = fieldsOnly ? targets.length : undefined;
      audit.held_fields = output.diagnostic?.held;
    }
  }
  const dialogue = repairDialogueTags(output.text,data.conversation.work_snapshot.content);
  audit.tagged = dialogue.repaired;
  audit.ambiguous_quotes = dialogue.unresolved;
  audit.outcome = output.error || 'ok';
  if (output.diagnostic?.heldSections?.length) audit.held_sections = output.diagnostic.heldSections;
  audit.elapsed_ms = Date.now()-start;
  return {output:{...output,text:dialogue.text},audit};
}
