import { bindCardReferences, hasCardReferences, promptVariableText } from './card-prompt-variables.mjs';
import { projectAgentWork } from './agent-role-budget.mjs';
import { characterNameOf, multiCastPrompt, protagonistFields } from './character-contract.mjs';
import { dialogueMode, platformSection, pureChatPrompt, replyLengthPrompt, stagePrompt } from './pure-chat.mjs';
import { statusPromptRule } from './status-bar-rules.mjs';
import { platformText } from './dialogue-rules.mjs';
import { XYUNO_PROSE_CONTRACT_TTS } from './xyuno-prose-contract.mjs';
import { parseFragment } from 'parse5';
import { lingxinFormatText, validPromptTexts } from './prompt-texts.mjs';
import { compressionPolicyError } from './context-policy.mjs';

export const LINGXIN_ROLE_LIMIT = 5000;
export const DEFAULT_LINGXIN_TEMPLATE = Object.freeze({
  intro: [
    '你扮演作品中由作者设定的角色。按角色的身份、关系、说话习惯和当时能知道的事实回应。多人同场时，让各人有自己的立场，指出是谁在说话。',
    '玩家决定自己的台词、动作和感受。直接回应玩家刚做的事，写出角色或环境的反应，把下一个选择留给玩家。场外的写作要求只调整叙述，角色不会听见。',
    '承接已经发生的事和仍有效的约定。开场白已经展示过，从玩家本轮输入接起。用贴合场景的一句台词、一个动作或一项变化推进互动；日常闲聊可以简短。',
  ].join('\n'),
  outro: '只输出本轮正文。',
});


function outputProtocol(mode, pureChat, options = {}) {
  if (mode === 'voice')
    return XYUNO_PROSE_CONTRACT_TTS + (pureChat.enabled ? '只朗读角色对白。' : '');
  const proseProtocol = options.texts?.format ?? lingxinFormatText;
  const dialogue = options.multi ? proseProtocol : proseProtocol.replace(' speaker="角色名"', '');
  const prose = pureChat.enabled ? '' : pureChat.stageEnabled ? dialogue.replace('，动作和环境写成 <narration>叙述</narration>', '') : dialogue;
  return [platformSection('展示模板', platformText(options.texts, 'displayRule')),
    platformSection('正文协议', prose || (options.multi ? platformText(options.texts, 'multiFormat') : platformText(options.texts, 'singleFormat'))), stagePrompt(pureChat, options.texts),
    options.authoredLength ? platformText(options.texts, 'authoredLength') : (options.texts?.[pureChat.enabled ? 'pureLength' : 'length'] ?? replyLengthPrompt(pureChat)),
    !pureChat.enabled && platformSection('回复风格', platformText(options.texts, 'freeStyle')),
    platformSection('状态变量', platformText(options.texts, 'variableRule')),
    options.innerOs && platformText(options.texts, 'innerOsRule'), pureChatPrompt(pureChat, options.innerOs, options.texts)].filter(Boolean).join('\n');
}

function roleStart(template, mode, hasCard) {
  const intro = mode === 'voice' ? template.intro : template.intro.replace(
    '用贴合场景的一句台词、一个动作或一项变化推进互动；日常闲聊可以简短。', '用贴合场景的台词、动作或变化推进互动。');
  return [platformText(template.texts, 'priority'),
    intro, template.texts?.writer, ...insertedText(template, 'intro'), '【当前任务】', '任务类型：角色对话', '模板版本：lingxin.role.v1',
    '输出协议：' + (mode==='voice' ? '语音正文' : '语义正文'), ...insertedText(template, 'task'), hasCard && '【角色卡｜已保存快照】'].filter(Boolean).join('\n');
}

function insertedText(template, after) {
  return (template.layers || []).filter(layer => layer.after === after).map(layer => layer.content);
}
function roleEnding(template, mode, pure, options) {
  return [...insertedText(template, 'work'), outputProtocol(mode, pure, options),
    ...insertedText(template, 'protocol'), '【输出要求】', template.outro].filter(Boolean).join('\n');
}

export function lingxinTemplateError(template) {
  if (!template || Array.isArray(template) || typeof template !== 'object' ||
      Object.keys(template).some(key => !['intro', 'outro', 'compressionPolicy', 'texts', 'layers'].includes(key)) || !validPromptTexts(template.texts) ||
      !['intro', 'outro'].every(key => typeof template[key] === 'string' && template[key].trim() &&
        template[key].isWellFormed() && !template[key].includes('\0')))
    return '请填写有效的模板开头和结尾。';
  if (template.layers !== undefined && (!Array.isArray(template.layers) || template.layers.length > 64 ||
    !template.layers.every(layer => layer && Object.keys(layer).every(key => ['after','content'].includes(key)) &&
      ['intro','task','work','protocol'].includes(layer.after) && typeof layer.content === 'string' &&
      layer.content.isWellFormed() && !layer.content.includes('\0'))))
    return '文本层的位置或内容无效。';
  const policyError = compressionPolicyError(template.compressionPolicy);
  if (policyError) return policyError;
  return '';
}

export function lingxinRoleFields(work) {
  const content = protagonistFields(work.content || work);
  const join = (...parts) => parts.filter(part => typeof part === 'string' && part.trim()).join('\n');
  const age = value => value == null ? '' : '初始年龄：' + value + ' 岁';
  const roles = (content.supportingRoles || []).map(role => role.description?.trim() ? join(role.name, age(role.age), role.description) : role.name);
  return [
    ['角色名', characterNameOf(work), '角色名称：'],
    ['角色卡核心 Prompt', content.prompt, '角色卡核心 Prompt：'],
    ['历史后置指令', content.postHistoryInstruction, '历史后置指令：'],
    ['身份', join(content.identity, content.gender, content.description), '角色身份：'],
    ['性格', content.personality, '角色性格：'],
    ['场景与关系', content.scenario, '当前场景：'],
    ['年龄', age(content.age), '年龄：'],
    ['故事名称', content.storyTitle, '故事名称：'],
    ['主角清单', multiCastPrompt(content), ''],
    ['配角', join(...roles), '配角：'],
    ['剧情规则', content.plotRules, '剧情规则：'],
    ['回复风格', join(content.replyStyle, content.outputRules), '【角色卡｜回复规则】\n'],
    ['前置描述词', statusPromptRule(content, 'before'), '【本轮前置规则】\n'],
    ['后置描述词', statusPromptRule(content, 'after'), '【本轮后置规则】\n'],
  ].filter(([, value]) => typeof value === 'string' && value.trim());
}

// Protect short, explicit author instructions that the fixed budget would omit.
// Inspect only writing-rule fields and top-level prose, never markup or openings.
function overflowLengthRules(fields, available, pure) {
  const heading = '【角色卡｜篇幅原文】';
  let space = Math.min(500, available - '角色名称：角'.length - heading.length - 2);
  const rules = new Set();
  for (const [label, source, prefix] of fields) {
    available -= prefix.length + 1;
    const fits = source.length <= available;
    available -= source.length;
    if (fits || !['回复风格', '剧情规则', '角色卡核心 Prompt', '历史后置指令', '前置描述词', '后置描述词'].includes(label)) continue;
    const prose = source.replace(/^\s*(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\s*\1\s*$|(?![\s\S]))/gm, '\n');
    const blocks = /<[a-z!?/]/i.test(prose)
      ? parseFragment(prose).childNodes.filter(node => node.nodeName === '#text').map(node => node.value)
      : [prose];
    let section = '';
    for (const block of blocks) for (const raw of block.split(/\r?\n/)) {
      const line = raw.trim();
      if (/^(?:【[^】]+】|#{1,6}\s+\S+|(?:示例|范例|例句|参考片段|输出规则|正文要求)[：:]\s*$)/u.test(line)) {
        section = line.match(/^(?:【([^】]+)】|([^：:]+))/u)?.slice(1).find(Boolean) || '';
        if (line === '【' + section + '】' || line === section || line === section + '：' || line === section + ':') continue;
      }
      if (/示例|范例|例句|样例|参考片段|置顶栏|置底栏|状态栏|气泡|内心\s*OS|单段|单句/.test(section)) continue;
      if (line.length > 240 || /[<>“”「」"\x60]|^>|示例|范例|例句|例如/.test(line)) continue;
      const wholeReply = line.split(/[，,；;。！？!?]/u).some(clause =>
        /(?:每轮|本轮|整轮|每次(?:回复|回答|输出)|回复|回答|全文|全篇|正文|字数)/u.test(clause) &&
        /(?:字数|正文|回复|回答|整轮|每轮|全文|全篇|至少|最多|不[得能可]?超过|大于|小于|多于|少于|约|限[制于]?|控制在|至|到|[-~～—–≥≤<>])\s*(?:[：:=为约]?\s*)(?:[0-9０-９]+|[零一二两三四五六七八九十百千万]+)\s*(?:个)?(?:汉字|中文字|字)/u.test(clause) &&
        !/单句|每句|单段|每段|气泡|补充描写|状态栏|内心\s*OS|开场白/.test(clause));
      if (!wholeReply) continue;
      if (pure && !/纯聊/.test(section + line)) continue;
      const rule = section ? '【' + section + '】' + line : line;
      if (!rules.has(rule) && rule.length + 1 <= space) {
        rules.add(rule);
        space -= rule.length + 1;
      }
    }
  }
  return rules.size ? [heading, ...rules].join('\n') : '';
}

function clippedText(value, capacity) {
  if (capacity <= 0) return '';
  let end = Math.min(capacity, value.length);
  if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1])) end--;
  const prefix = value.slice(0, end);
  let lastEnd = 0;
  for (const match of prefix.matchAll(/[。！？!?\n]|\.(?=\s|$)/gu)) lastEnd = match.index + 1;
  return lastEnd ? prefix.slice(0, lastEnd) : prefix;
}

// Old local stories and role sessions can contain only a frozen prompt string.
export function appendLingxinReplyLength(prompt, mode, limit = LINGXIN_ROLE_LIMIT) {
  const rule = replyLengthPrompt(mode);
  const capacity = Math.min(limit, LINGXIN_ROLE_LIMIT);
  const body = prompt.length > capacity ? clippedText(prompt, capacity) : prompt;
  return [body, rule].filter(Boolean).join('\n');
}

// The text returned here is both the editor preview and the exact fixed part
// of the Lingxin request. Keep dynamic state and the current player outside it.
export function renderLingxinRole(work = {}, { template = DEFAULT_LINGXIN_TEMPLATE, mode = 'text',
  pureChat, innerOs, persona, state, input, fields = lingxinRoleFields(work), limit = LINGXIN_ROLE_LIMIT } = {}) {
  const content = work.content || work;
  const pure = dialogueMode(content, pureChat === undefined ? undefined : { pureChat });
  limit = Math.min(LINGXIN_ROLE_LIMIT, limit);
  const bindings = {
    '角色名': ['characterName'], '角色卡核心 Prompt': ['prompt'], '历史后置指令': ['postHistoryInstruction'], '身份': ['identity','gender','description'],
    '性格': ['personality'], '场景与关系': ['scenario'], '年龄': ['age'], '故事名称': ['storyTitle'],
    '主角清单': ['multiCastRule'], '配角': ['supportingRoles'], '剧情规则': ['plotRules'],
    '回复风格': ['replyStyle','outputRules'], '前置描述词': ['before'], '后置描述词': ['after'], '开场白': ['openingReference'],
  };
  const protocol = { innerOs: innerOs ?? content.innerOs !== false, multi: content.cardType === 'multi' };
  const fullUsed = fields.reduce((sum, [,value]) => sum + value.length, 0);
  const lengthRules = mode === 'text' && fullUsed > limit ? overflowLengthRules(fields, limit, pure.enabled) : '';
  const bound = hasCardReferences(template);
  const projected = bound ? projectAgentWork(work) : null;
  if (projected) Object.assign(projected.content, {dialogueMode:pure, innerOsEnabled:protocol.innerOs});
  const snapshot = {work:projected, persona, state};
  const values = new Map();
  const pieces = [], omittedFields = [];
  let used = lengthRules.length, lastField = '', clippedField = '';
  const authoredLength = mode === 'text' && !pure.enabled && fullUsed <= limit && fields.some(([label,value]) =>
    label === '回复风格' && /^(?:本卡)?(?:每轮|本轮|整轮)正文(?:共|约|最多|至少)?\s*\d+\s*(?:(?:到|至|[-～~])\s*\d+\s*)?(?:个)?(?:汉字|字)[。.!！]?$/u.test(value.trim()));
  const explicit = [template.intro,template.texts?.writer,template.outro].join('\n');
  const templatePlacement = bound && [roleStart(template,mode,false),
    roleEnding(template,mode,pure,{...protocol,authoredLength,texts:template.texts})].join('\n');
  for (const [label,value,prefix] of fields) {
    const capacity = Math.max(0,limit-used);
    const fragment = value.length <= capacity ? value : clippedText(value,capacity);
    if (!fragment || clippedField) { omittedFields.push(label); continue; }
    used += fragment.length;
    lastField = label;
    if (fragment.length < value.length) clippedField = label;
    const keys = bindings[label] || [];
    let explicitField = false;
    if (bound && keys.length) {
      const present = [];
      for (const field of keys) {
        const key = 'card.' + field;
        const raw = promptVariableText(key,snapshot,{text:input});
        if (!raw) continue;
        present.push(key);
        const start = value.indexOf(raw);
        const visible = start >= 0 ? raw.slice(0,Math.max(0,fragment.length-start)) :
          fragment.length === value.length ? raw : fragment;
        values.set(key,visible);
      }
      const placement = label === '历史后置指令' ? templatePlacement : explicit;
      explicitField = present.length > 0 && present.every(key => placement.includes('${'+key+'}'));
    }
    if (!explicitField) pieces.push(prefix + fragment);
  }
  if (bound) template = bindCardReferences(template,snapshot,{text:input},(key,raw) => {
    if (values.has(key)) return values.get(key);
    if (!key.startsWith('card.') || ['card.variables','card.workName','card.openingReference'].includes(key)) return raw;
    return '';
  });
  const start = roleStart(template,mode,pieces.length > 0);
  const ending = roleEnding(template,mode,pure,{...protocol,authoredLength,texts:template.texts});
  if (lengthRules) pieces.push(lengthRules);
  const text = [start,...pieces,ending].join('\n');
  return {text,used,fullUsed,templateUsed:text.length-used,limit,lastField,clippedField,omittedFields};
}
