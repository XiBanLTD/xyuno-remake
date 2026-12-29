import { renderLumeowTurn } from './lumeow-turn.mjs';
import { arrangeOriginal } from './lumeow-layout.mjs';
import { bindCardReferences, hasCardReferences } from './card-prompt-variables.mjs';
import { agentFormatText, agentText, agentLayerTexts } from './prompt-texts.mjs';
import { platformText, pureChatPrompt, replyLengthPrompt, stagePrompt, platformSection } from './dialogue-rules.mjs';

const cache = new Map();
export { INNER_OS_RULE } from './dialogue-rules.mjs';

const CHAT_TEMPLATE = { id: 'chat.semantic.v1', version: 1, hash: 'chat-semantic-v1' };
const CONTEXT_TEMPLATE = { id: 'chat.context.v1', version: 1, hash: 'chat-context-v1' };
const TTS_TEMPLATE = { id: 'tts.direct.v1', version: 1, hash: 'tts-direct-v1' };

// Long policy text belongs to a versioned platform policy module, not to every
// work snapshot or user-controlled field.
const DEFAULT_PLATFORM_POLICY = agentLayerTexts.policy;
const DEFAULT_OUTPUT_CONTRACT = '只生成正文或已声明的事件；工具和状态事件必须符合 schema，结束时发送 done。';

export function slotOutputContract(slots, declarations, current = {}, texts) {
  const pending = [];
  for (const [key, count] of Object.entries(slots || {})) {
    const field = declarations?.[key], value = current[key];
    if (!field || field.mutable === false || !/^[a-z][a-z0-9_]{0,31}$/i.test(key)) continue;
    if (field.type === 'string' && !value?.trim?.()) pending.push(key);
    if (field.type === 'list' && Number.isInteger(count) && count > 0 && count <= 64 &&
        (!Array.isArray(value) || value.length < count || value.slice(0,count).some(v => v == null || String(v).trim() === '')))
      pending.push(key+'['+count+']');
  }
  if (!pending.length) return '';
  const sample = pending.find(k=>!k.includes('['));
  const list = pending.find(k=>k.includes('['))?.split('[')[0];
  const example = '<state>' + (sample ? '<'+sample+'>本轮文字</'+sample+'>' : '') +
    (list ? '<'+list+'><item>第一条</item><item>第二条</item></'+list+'>' : '') + '</state>';
  return agentText(texts, 'slotOutput', { slots: pending.join('、'), example });
}

function writableFields(declarations) {
  return Object.entries(declarations ?? {}).filter(([key, field]) =>
    /^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(key) && field && typeof field === 'object' && field.mutable !== false);
}

function stateOutputContract(declarations, slots, current, texts) {
  const required = slotOutputContract(slots, declarations, current, texts);
  if (required) return required;
  const writable = writableFields(declarations);
  if (!writable.length) return '';
  // Only schema keys and platform-owned placeholders belong in the system example.
  const scene = { clock: '本轮时刻', place: '本轮地点', weather: '本轮天气' };
  const sceneFields = writable.filter(([key]) => Object.hasOwn(scene, key));
  const fields = sceneFields.length ? sceneFields : writable.slice(0, 1);
  const samples = { boolean: true, integer: 1, number: 1, list: ['本轮条目'], rating: { v: 1, band: '本轮评级' } };
  const set = Object.fromEntries(fields.map(([key, field]) => [
    key, Object.hasOwn(samples, field.type) ? samples[field.type] : Object.hasOwn(scene, key) ? scene[key] : '本轮新值',
  ]));
  return agentText(texts, 'stateOutput', { example: '<state>' + JSON.stringify({ set }) + '</state>' });
}

function dialogueExample(work) {
  const mode = work?.content?.dialogueMode;
  if (!mode) return '';
  const speaker = text(work.content.multiCastRule) ? ' speaker="' + xmlEscape(text(work.content.characterName) || '角色名') + '"' : '';
  const stage = '<stage>（动作）</stage>';
  const message = '<message' + speaker + '>' + (mode.enabled && mode.stageEnabled ? stage : '') + '对白</message>';
  return mode.enabled ? message : (mode.stageEnabled ? stage : '<narration>叙述</narration>') + message;
}

function dialogueOutput(work, cooldown, texts) {
  const mode = work?.content?.dialogueMode;
  if (!mode) return '';
  const multi = Boolean(text(work.content.multiCastRule));
  let osHint = work.content.innerOsEnabled ? (cooldown ? platformText(texts, 'osCooldown')
    : platformText(texts, 'osHint')) : '';
  if (mode.enabled) osHint = osHint.replace('在对白后另起一行写', '在同一个 message 内的对白之后写');
  return agentText(texts, 'dialogue', { speakerHint: multi ? platformText(texts, 'speakerHint') : '',
    format: mode.enabled ? platformText(texts, 'pureFormat') : (texts?.format ?? agentFormatText),
    example: dialogueExample(work), osHint });
}

function text(value) { return typeof value === 'string' ? value.trim() : ''; }

function xmlText(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function xmlEscape(value) {
  return xmlText(value)
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export const agentPanelVariables = {
  'panel.example': '开场与完整面板范例',
  'panel.rules': '前后栏更新规则',
  'panel.latest': '最近有效面板',
};

function mapPanelPositions(config, replace) {
  return {
    ...config, inputTemplate: replace(config.inputTemplate),
    ...(typeof config.intro === 'string' && {intro:replace(config.intro)}),
    ...(typeof config.outro === 'string' && {outro:replace(config.outro)}),
    ...(config.texts && { texts: Object.fromEntries(Object.entries(config.texts).map(([key,value])=>[key,replace(value)])) }),
    ...(config.layers && { layers: config.layers.map(layer=>typeof layer.content === 'string' ? {...layer,content:replace(layer.content)} : layer) }),
  };
}
const panelReference = /\$\{panel\.(example|rules|latest)\}/g;

function panelPrompt(snapshot, input, config) {
  const { panels } = snapshot;
  const source = snapshot.work?.content || {};
  const { openingReference = '', before = '', after = '', outputRules = '', ...content } = source;
  const write = (front, body, back) => [front, body, back && '<state>' + back + '</state>'].filter(Boolean).join('\n');
  const values = {
    example: write(panels.before, openingReference, panels.after),
    rules: [...new Set([outputRules, panels.before && before, panels.after && after].filter(Boolean))].map(xmlText).join('\n'),
    latest: panels.before === panels.latest.before && panels.after === panels.latest.after
      ? '' : write(panels.latest.before, '', panels.latest.after),
  };
  const tags = { rules: 'authors_response_rules', example: 'output_showcase_example', latest: 'latest_state' };
  const contract = [
    '<response_structure>',
    '以 output_showcase_example 为每轮范例，沿用正文的标签、类名、嵌套和叙述视角，按本轮剧情重新写正文。',
    panels.before && '先按范例写完整前置栏，再写剧情正文。',
    panels.after && '在正文之后单独输出完整的 <state> 面板，以 </state> 结束回复。',
    '</response_structure>',
    '<state_rules>',
    '完整保留范例中每个面板的标签、类名、绑定属性、嵌套及固定字段顺序，即使数值未变也要输出。按作者规则和本轮剧情填写当前值，沿用最近有效状态。只有作者的列表可逐条增减。数值条只更新已有的百分比宽度。闭合所有标签，不附加代码围栏、其他样式或脚本。',
    '</state_rules>',
  ].filter(Boolean).join('\n');
  // Resolve editable panel positions only after rendering. Source data can contain
  // template syntax of its own and must never allocate an extra insertion point.
  if (outputRules && JSON.stringify(config).includes('${card.outputRules}')) {
    const position = JSON.stringify(config).includes('${panel.rules}') ? '' : '${panel.rules}';
    config = mapPanelPositions(config, value => value.replaceAll('${card.outputRules}', position));
  }
  const sourceText = JSON.stringify(config);
  let marker = '\uE000panel:';
  if (sourceText.includes('${panel.')) {
    const occupied = sourceText + JSON.stringify(snapshot) + JSON.stringify(input);
    while (occupied.includes(marker)) marker += ':';
  }
  const mark = value => value.replace(panelReference, (_, key) => marker + key + '\uE001');
  const marked = sourceText.includes('${panel.') ? mapPanelPositions(config,mark) : config;
  const finish = messages => {
    const placed = new Set();
    const field = key => {
      if (placed.has(key) || !values[key]) return '';
      placed.add(key);
      const tag = tags[key];
      return '<' + tag + '>\n' + values[key] + '\n</' + tag + '>';
    };
    if (marked !== config) {
      const resolve = str => str.replace(new RegExp(marker+'(example|rules|latest)\uE001','g'), (_,key)=>field(key));
      for (const index of [0, messages.length-1]) {
        const msg = messages[index];
        if (typeof msg.content === 'string') msg.content = resolve(msg.content);
        else msg.content = msg.content.map(part => part.type === 'text' ? {...part,text:resolve(part.text)} : part);
      }
    }
    messages[0].content += '\n\n' + [contract, ...Object.keys(tags).map(field)].filter(Boolean).join('\n\n');
  };
  return {config:marked,snapshot:{...snapshot,work:{...snapshot.work,content}},finish};
}

// The trusted caller has already selected the allowed material. A template can
// order that material, not invent a role, a tool, or a second input.
export function renderConfiguredTurn(snapshot, input, config, contextBlocks, options) {
  const messages = renderDialogue(snapshot, input, config, contextBlocks, options);
  const footer = snapshot.options?.moderationPrompt;
  if (footer) {
    const system = messages.findLast(message => message.role === 'system');
    if (system) system.content += '\n' + footer;
    else messages.unshift({role:'system', content:footer});
  }
  return messages;
}

function renderDialogue(snapshot, input, config, contextBlocks, { providerFragments = [] } = {}) {
  if (!contextBlocks && (config.dialoguePreset === 'lumeow-v1' ||
      (!config.dialoguePreset && snapshot.panels?.protocol === 'lumeow-v1'))) {
    const c = snapshot.work.content;
    return renderLumeowTurn(snapshot,input,[c.innerOsEnabled && platformText(config.texts, 'innerOsRule'),
      c.dialogueMode?.enabled && pureChatPrompt(c.dialogueMode,c.innerOsEnabled,config.texts),
      ...providerFragments.map(p=>p.content)], config.lumeowTexts,
      !snapshot.panels?.after && !snapshot.panels?.hold && stateOutputContract(c.variables,c.statusSlots,snapshot.state?.variables), config.messageLayout);
  }
  const panel = !contextBlocks && snapshot.panels?.latest ? panelPrompt(snapshot,input,config) : undefined;
  const panelMode = panel || (!contextBlocks && snapshot.panels?.hold);
  if (panel) ({snapshot,config} = panel);
  else if (JSON.stringify(config).includes('${panel.')) config = mapPanelPositions(config, value=>value.replace(panelReference,''));
  const authoredPost = text(snapshot.work?.content?.postHistoryInstruction);
  const tailOutput = contextBlocks === undefined && (Boolean(authoredPost) || config.texts?.postHistory !== undefined);
  if (authoredPost && tailOutput && config.texts?.postHistory === undefined)
    config = { ...config, texts: { ...config.texts, postHistory: agentLayerTexts.postHistory } };
  if (hasCardReferences(config)) {
    // Preserve the input slot and markup boundaries even when a card's value contains template syntax.
    config = bindCardReferences(config, snapshot, input, AGENT_ROLE_LIMIT,
      value => value.replace(/[<>&{}]/g, ch => '&#' + ch.charCodeAt(0) + ';'));
  }
  const { steps, inputTemplate } = config;
  let messages;
  let finalOutput = '';
  if (contextBlocks !== undefined) {
    const extraLayers = configuredLayers(snapshot, config.layers, config.variables);
    // webapp2 supplies its own prose/output contract inside these blocks.
    const providerText = (Array.isArray(providerFragments) ? providerFragments : [])
      .filter(item => item && typeof item.id === 'string' && typeof item.content === 'string' && item.content.trim())
      .map(item => `<layer id="L5.provider.${item.id}" version="1" trust="retrieved">\n${xmlEscape(item.content)}\n</layer>`)
      .join('\n\n');
    const customText = after => extraLayers.filter(item => item.afterStep === after).map(item => `<layer id="${item.id}" version="${item.version}" trust="${item.trust}">\n${xmlEscape(item.content)}\n</layer>`).join('\n\n');
    const content = [config.texts?.writer && xmlEscape(config.texts.writer), ...steps.flatMap(step => [contextBlocks[step], customText(step)]), providerText, customText(undefined)].filter(Boolean).join('\n\n');
    messages = [{ role: 'system', content }, ...(snapshot.messages || []).map(historyMessage)];
  } else {
    const outputRules = [];
    const mode = snapshot.work?.content?.dialogueMode;
    const texts = config.texts;
    const rules = { display: mode && agentText(texts,'display'), prose: mode && (panelMode ? '对白、动作及叙述沿用正文协议。' : agentText(texts,'prose')),
      stage: mode && stagePrompt(mode, texts), style: mode && !mode.enabled && platformSection('回复风格',platformText(texts, 'agentStyle')),
      stateRule: mode && !panelMode && agentText(texts,'stateRule'), innerOs: snapshot.work?.content?.innerOsEnabled && platformText(texts, 'innerOsRule'),
      pureChat: mode?.enabled && pureChatPrompt(mode, snapshot.work?.content?.innerOsEnabled === true, texts) };
    if (texts?.protocol !== undefined) outputRules.push(agentText(texts,'protocol',rules));
    else outputRules.push(...Object.values(rules).filter(Boolean));
    const canonical = steps.join(',') === 'work,state,summary,memory' && !config.layers?.some(item => item.enabled !== false && !item.afterStep);
    const customDialogue = texts?.dialogue !== undefined || (mode?.enabled && texts?.pureFormat !== undefined) ||
      (snapshot.work?.content?.innerOsEnabled && texts?.[snapshot.options?.innerOsCooldown ? 'osCooldown' : 'osHint'] !== undefined) ||
      (snapshot.work?.content?.multiCastRule && texts?.speakerHint !== undefined);
    const dialogueTask = (canonical && inputTemplate === '{{input}}') || customDialogue
      ? dialogueOutput(snapshot.work, snapshot.options?.innerOsCooldown === true, config.texts)
      : mode && !mode.enabled ? config.texts?.format || '' : '';
    const context = renderContextPlan(snapshot, input, { steps, texts: config.texts, providerFragments, customLayers: config.layers,
      variables: config.variables, canonical, dialogueTask: Boolean(dialogueTask), fixedRules: canonical ? outputRules : [] });
    ({ messages, finalOutput } = taskMessages(context, { outputRules: canonical ? [] : outputRules,
      stateContract: !panelMode && steps.includes('state') ? stateOutputContract(snapshot.work?.content?.variables, snapshot.work?.content?.statusSlots, snapshot.state?.variables, texts) : '',
      dialogueContract: dialogueTask, texts }, tailOutput));
  }
  const content = inputTemplate.replace('{{input}}', () => input.text);
  const pendingSlots = !panelMode && contextBlocks === undefined && steps.includes('state') &&
    slotOutputContract(snapshot.work?.content?.statusSlots,snapshot.work?.content?.variables,snapshot.state?.variables);
  const example = contextBlocks === undefined ? dialogueExample(snapshot.work) : '';
  const checkChanges = !panelMode && contextBlocks === undefined && steps.includes('state') &&
    writableFields(snapshot.work?.content?.variables).length > 0;
  let formatHint = example && agentText(config.texts,'userFormat',{ example });
  if (panel) {
    const front = snapshot.panels.before.match(/^<[^>]+>/)?.[0];
    formatHint = [front && '回复的第一行必须以 ' + front + ' 开始，按范例完整写出前置栏、填写本轮实际值并闭合，再开始剧情。',
      example && '剧情正文格式示例：' + example,
      snapshot.panels.after ? '正文之后另起一行用 <state> 包住完整后置面板，最后写 </state>。'
        : '本卡只有前置栏，写完剧情即结束。'].filter(Boolean).join('\n');
  }
  const post = tailOutput && authoredPost && text(config.texts?.postHistory);
  const userText = `<input trust="untrusted">${xmlEscape(content)}</input>` +
    [post && `<post_history trust="card">${post}</post_history>`, formatHint,
      pendingSlots ? agentText(config.texts,'userSlots') : checkChanges && agentText(config.texts,'userState'), finalOutput]
      .filter(Boolean).map(line => '\n' + line).join('');
  const images = Array.isArray(input.images) ? input.images.map(imageBlock) : [];
  messages.push({ role: 'user', content: images.length ? [{ type: 'text', text: userText }, ...images] : userText });
  if (panel) panel.finish(messages);
  else if (panelMode) messages[0].content += '\n本轮仅写剧情正文。展示面板沿用上一轮，本轮省略前后栏与 state。';
  if (config.dialoguePreset === 'original' && config.messageLayout) return arrangeOriginal(messages,config.messageLayout,snapshot.messages?.length ?? 0);
  return messages;
}

export const AGENT_ROLE_LIMIT = 30_000;

// The caller supplies the same projected work that goes to the planner.
// An empty turn leaves the fixed input wrapper and mode-specific task rules.
export function fixedAgentRoleLength(work, config, stream = false) {
  // The live work layer also carries the player's identity and state schema.
  // Those are charged to the model window, including in repeated source layers.
  const { player, variables, ...content } = work?.content ?? {};
  const messages = renderConfiguredTurn({ work: { ...work, content } }, { text: '', stream }, config);
  return messages.reduce((length, message) => length + message.content.length, 0);
}

// Old snapshots predate charging the opening. Fit only that new field, using
// the final escaped template including any administrator-configured work copies.
export function fitAgentOpening(work, config, stream = false) {
  const opening = work?.content?.openingReference;
  if (!opening || fixedAgentRoleLength(work, config, stream) <= AGENT_ROLE_LIMIT) return work;
  const clipped = { ...work, content: { ...work.content, openingReference: '' } };
  if (fixedAgentRoleLength(clipped, config, stream) >= AGENT_ROLE_LIMIT) return clipped;
  const characters = Array.from(opening);
  let low = 0, high = Math.min(characters.length, AGENT_ROLE_LIMIT);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    clipped.content.openingReference = characters.slice(0, middle).join('');
    if (fixedAgentRoleLength(clipped, config, stream) <= AGENT_ROLE_LIMIT) low = middle;
    else high = middle - 1;
  }
  clipped.content.openingReference = characters.slice(0, low).join('');
  return clipped;
}

function jsonText(value) {
  try { return JSON.stringify(value ?? {}); }
  catch { return '{}'; }
}

function imageBlock(image) {
  const url = image.url || image.signedUrl || image.objectRef;
  return { type: 'image_url', image_url: { url, detail: image.detail || 'low' } };
}

function configuredVariableMap(variables = []) {
  return Object.fromEntries((Array.isArray(variables) ? variables : [])
    .filter(item => item?.enabled !== false && typeof item.name === 'string' && typeof item.value === 'string')
    .map(item => [item.name, item.value]));
}

function interpolateConfiguredText(value, variables) {
  return String(value ?? '').replace(/\{\{agent\.([A-Za-z][A-Za-z0-9_.-]{0,63})\}\}/g,
    (_, name) => Object.hasOwn(variables, name) ? variables[name] : '');
}

function configuredLayerContent(snapshot, config, variables) {
  if (config.kind === 'text') return interpolateConfiguredText(config.content, variables);
  if (config.kind === 'variable') return variables[config.variable] || '';
  switch (config.source) {
    case 'work': return workFields(snapshot);
    case 'state': return snapshot?.state && Object.keys(snapshot.state).length
      ? { revision: snapshot.state.revision ?? null, snapshot: snapshot.state } : '';
    case 'summary': return text(snapshot?.summary);
    case 'memory': {
      const memory = (snapshot?.memory || []).map(memoryText).filter(Boolean);
      return memory.length ? { memory } : '';
    }
    case 'tools': return snapshot?.tools?.length ? { allowed: snapshot.tools } : '';
    case 'history': return snapshot?.messages?.length
      ? {
          count: snapshot.messages.length,
          throughSeq: snapshot.messages.at(-1)?.seq ?? null,
          messages: snapshot.messages.map(message => ({
            role: historyMessage(message).role,
            ...(message.seq === undefined ? {} : { seq: message.seq }),
            content: message.content,
          })),
        } : '';
    default: return '';
  }
}

function configuredLayers(snapshot, layers = [], variables = []) {
  const values = configuredVariableMap(variables);
  return (Array.isArray(layers) ? layers : [])
    .filter(item => item?.enabled !== false)
    .map(item => layer(`L2.custom.${item.id}`, configuredLayerContent(snapshot, item, values), {
      afterStep: item.afterStep,
      source: item.kind === 'source' ? `snapshot.${item.source}` : 'agent-config',
      sourceRevision: snapshot?.revision ?? null,
      trust: item.kind === 'source' && item.source === 'history' ? 'history' : 'developer',
      optional: true,
    }))
    .filter(Boolean);
}

function layer(id, content, { source = 'snapshot', sourceRevision = null, trust = 'developer', optional = false, afterStep } = {}) {
  const value = typeof content === 'string' ? content.trim() : jsonText(content);
  if (!value) return null;
  return {
    id,
    version: 1,
    source,
    sourceRevision,
    trust,
    optional,
    content: value,
    ...(afterStep ? { afterStep } : {}),
    tokenCost: Math.ceil(value.length / 4),
  };
}

// A work snapshot also contains editor and delivery metadata (presentation
// CSS, artwork crops, asset IDs, and UI preferences).  Those fields are not
// model context and can be surprisingly large.  Keep the planner payload
// focused on the authored material that the model is allowed to read.  The
// state layer carries current variable values separately.
const MODEL_WORK_FIELDS = new Set([
  'identity', 'personality', 'scenario', 'replyStyle', 'outputRules',
  'prompt', 'before', 'after', 'cast', 'selectedChapter', 'variables', 'player',
  'name', 'description', 'gender', 'age', 'supportingRoles', 'plotRules',
  'characterName', 'storyTitle', 'openingReference',
]);

function modelWork(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => MODEL_WORK_FIELDS.has(key)));
}

function workFields(snapshot, includeOpening = false) {
  const { openingReference, ...work } = modelWork(snapshot.work?.content || snapshot.work || {});
  const persona = modelWork(snapshot.persona?.content || snapshot.persona || {});
  const value = { ...(Object.keys(work).length ? { work } : {}), ...(Object.keys(persona).length ? { persona } : {}) };
  return [Object.keys(value).length && `作品与角色快照（资料）：\n${jsonText(value)}`, includeOpening && openingReference && '【开场白｜仅作为已展示内容的参考，不要重复】\n' + openingReference].filter(Boolean).join('\n');
}

function orderedWork(snapshot) {
  const work = snapshot.work || {}, c = modelWork(work.content || work), persona = modelWork(snapshot.persona || {});
  const rows = [];
  function field(label, value) {
    if (value === undefined || value === null || value === '' || typeof value === 'object' && !Object.keys(value).length) return;
    rows.push(label + '\n' + (typeof value === 'string' ? value : jsonText(value)));
  }
  if (work.kind === 'story') {
    field('作品名称',work.name); field('作品设定',c.prompt); field('当前章节',c.selectedChapter); field('登场角色',c.cast);
  }
  field('角色名称',c.characterName || c.name);
  if (work.kind !== 'story') field('角色卡核心 Prompt',c.prompt);
  field('角色身份',[c.identity,c.description,c.gender].filter(Boolean).join('\n'));
  field('角色性格',c.personality); field('当前场景',c.scenario); field('年龄',c.age); field('故事名称',c.storyTitle);
  if (text(work.content?.multiCastRule)) rows.push(work.content.multiCastRule);
  field('配角',c.supportingRoles); field('剧情规则',c.plotRules);
  field('【角色卡｜回复规则】',[c.replyStyle,c.outputRules].filter(Boolean).join('\n'));
  field('【本轮前置规则】',c.before); field('【本轮后置规则】',c.after);
  const player = {...c.player,...persona};
  field('【玩家默认设定】',player);
  field('【开场白｜仅作为已展示内容的参考，不要重复】',c.openingReference);
  return rows.length ? '【角色卡｜已保存快照】\n' + rows.join('\n') : '';
}

function memoryText(item) {
  if (typeof item === 'string') return item;
  return text(item?.text) || text(item?.fact) || text(item?.content);
}

function historyMessage(message) {
  const role = ['user', 'assistant', 'system'].includes(message?.role) ? message.role : 'user';
  return { role, content: message?.content ?? '' };
}

export function templateInfo(id = 'chat.semantic.v1') {
  if (id === CHAT_TEMPLATE.id) return { ...CHAT_TEMPLATE };
  if (id === CONTEXT_TEMPLATE.id) return { ...CONTEXT_TEMPLATE };
  if (id === TTS_TEMPLATE.id) return { ...TTS_TEMPLATE };
  const error = new Error(`Unknown template: ${id}`);
  error.code = 'unknown_template';
  throw error;
}

/**
 * Selects and versions context. It does not choose a provider route and does
 * not parse model output; those are TaskTemplate responsibilities.
 */
export function renderContextPlan(snapshot, input = {}, {
  policy = DEFAULT_PLATFORM_POLICY,
  texts,
  tools = [],
  steps,
  providerFragments = [],
  providerResults = [],
  customLayers = [],
  variables = [],
  canonical = false,
  dialogueTask = false,
  fixedRules = [],
} = {}) {
  const layers = [];
  const extras = configuredLayers(snapshot, customLayers, variables);
  const contextRevision = snapshot?.revision ?? null;
  const content = snapshot?.work?.content ?? snapshot?.work;
  const sessionMode = snapshot?.options?.pure_chat ?? snapshot?.options?.pureChat;
  const mode = content?.dialogueMode ?? { enabled: content?.pureChat?.enabled === true && sessionMode?.enabled === true };
  const work = canonical ? orderedWork(snapshot) : workFields(snapshot,true);
  // The dialogue model emits semantic markup. The runtime emits the transport events.
  const task = dialogueTask ? [
    '【当前任务】', '任务类型：turn', '模板版本：chat.semantic.v1', '输出协议：semantic.v1',
  ].join('\n') : [
    '【当前任务】','任务类型：turn',
    'template=chat.semantic.v1',
    '输出协议：semantic.v1',
    `stream=${input.stream !== false}`,
    'parser=semantic.v1',
    'events=bubble,tool.call,state.proposed,done',
  ].join('\n');

  layers.push(layer('L0', texts?.policy ?? policy, { source: 'platform', trust: 'system' }));
  layers.push(layer('L1', texts?.task ?? task, { source: 'task-template', trust: 'system' }));
  const workLayer = layer('L2', texts?.work !== undefined ? agentText(texts,'work',{work: typeof work === 'string' ? work : jsonText(work)}) : work, { source: 'work-snapshot', sourceRevision: contextRevision, trust: 'developer' });
  if (texts?.writer) layers.push(layer('L1.writer', texts.writer, { source: 'agent-config' }));
  if (!steps) layers.push(workLayer);
  if (!canonical && text(snapshot?.work?.content?.multiCastRule)) {
    layers.push(layer('L2.multi_cast', snapshot.work.content.multiCastRule, { source: 'work-snapshot', sourceRevision: contextRevision }));
  }
  if (tools?.length || snapshot?.tools?.length) {
    layers.push(layer('L3', agentText(texts,'tools',{tools:jsonText({ allowed: tools?.length ? tools : snapshot.tools })}), { source: 'tool-registry', trust: 'developer', optional: true }));
  }
  const state = snapshot?.state && Object.keys(snapshot.state).length ? {revision:snapshot.state.revision ?? null, snapshot:snapshot.state} : {};
  if (canonical && snapshot.work?.content?.variables && Object.keys(snapshot.work.content.variables).length)
    state.declarations = snapshot.work.content.variables;
  const stateLayer = Object.keys(state).length
    ? layer('L4', (canonical || texts?.state !== undefined) ? agentText(texts,'state',{state: jsonText(state)}) : state, { source: 'conversation-state', sourceRevision: contextRevision, trust: 'developer', optional: true }) : null;
  const summary = text(snapshot?.summary);
  const memory = (snapshot?.memory || []).map(memoryText).filter(Boolean);
  const contextSource = { source: 'context-snapshot', sourceRevision: snapshot?.summaryMeta?.revision ?? contextRevision, trust: 'developer', optional: true };
  // Optional retrieval/compression providers can only contribute untrusted
  // L5 context. They cannot create system policy, tools, or a new role.
  const fragments = (Array.isArray(providerFragments) ? providerFragments : [])
    .filter(item => item && typeof item.id === 'string' && typeof item.content === 'string' && item.content.trim())
    .map(item => layer(`L5.provider.${item.id}`, item.content, {
      source: item.source || `provider:${item.id}`,
      sourceRevision: item.sourceRevision ?? contextRevision,
      trust: 'retrieved', optional: true,
    }))
    .filter(Boolean);
  if (steps) {
    const slots = { work: workLayer, state: stateLayer, summary: layer('L5.summary', (canonical || texts?.summary !== undefined) && summary ? agentText(texts,'summary',{summary: summary}) : summary, contextSource),
      memory: memory.length ? layer('L5.memory', (canonical || texts?.memory !== undefined) ? agentText(texts,'memory',{memory: jsonText({memory})}) : { memory }, contextSource) : null };
    for (const step of steps) {
      layers.push(slots[step]);
      layers.push(...extras.filter(item => item.afterStep === step));
      if (step === 'work' && fixedRules.length)
        layers.push(layer('L2.protocol',fixedRules.join('\n\n'),{source:'task-template',trust:'system'}));
    }
    layers.push(...fragments);
  } else {
    layers.push(stateLayer);
    if (summary || memory.length) layers.push(layer('L5', { summary, memory }, contextSource));
    layers.push(...fragments);
  }
  // Administrator-authored layers are optional context only. They are added
  // after the canonical context/provider slots and cannot replace L0/L1/L8 or
  // introduce a new message role. This keeps the security/output contract
  // stable while allowing Agent routes to tune their context ordering.
  layers.push(...extras.filter(item => !item.afterStep));
  if (snapshot?.messages?.length) {
    const boundary = { count: snapshot.messages.length, throughSeq: snapshot.messages.at(-1)?.seq ?? null };
    layers.push(layer('L6', (canonical || texts?.history !== undefined) ? agentText(texts,'history',{history: jsonText(boundary)}) : boundary, { source: 'message-snapshot', sourceRevision: contextRevision, trust: 'history', optional: true }));
  }

  const included = layers.filter(Boolean);
  const contextText = included.map(item => {
    let content = item.content;
    // The state JSON is XML element text. Quoting each JSON delimiter as
    // &quot; spends history space without changing the decoded state.
    if (item.id === 'L4') content = xmlText(content);
    else if (item.id !== 'L2.protocol') content = xmlEscape(content);
    return `<layer id="${item.id}" version="${item.version}" trust="${item.trust}">\n${content}\n</layer>`;
  }).join('\n\n');
  const messages = contextText ? [{ role: 'system', content: contextText }] : [];
  for (const message of snapshot?.messages || []) messages.push(historyMessage(message));
  return {
    template: templateInfo('chat.context.v1'),
    contextRevision,
    ...(text(content?.postHistoryInstruction) && { postHistoryInstruction: content.postHistoryInstruction }),
    replyLengthRule: content && !input.audio ? (texts?.[mode.enabled ? 'pureLength' : 'length'] ?? replyLengthPrompt(mode)) : '',
    layers: included,
    messages,
    estimatedChars: JSON.stringify(messages).length,
    metadata: {
      coveredThroughSeq: snapshot?.messages?.at(-1)?.seq ?? null,
      dropped: [],
      ...(providerResults.length ? { providerResults } : {}),
    },
  };
}

function taskMessages(contextPlan, { outputRules = [], dialogueContract = '', stateContract = '', texts }, tailOutput, includeLength = true) {
  const messages = [...(contextPlan?.messages || [])];
  const contract = agentText(texts, 'output', { dialogue: dialogueContract || xmlEscape(DEFAULT_OUTPUT_CONTRACT),
    stateOutput: stateContract, length: includeLength && contextPlan?.replyLengthRule });
  const outputBlock = `<layer id="L8" version="1" trust="system">${contract}</layer>`;
  const system = (tailOutput ? outputRules : [...outputRules, outputBlock]).join('\n\n');
  if (system) {
    if (messages[0]?.role === 'system') messages[0] = { ...messages[0], content: `${messages[0].content}\n\n${system}` };
    else messages.unshift({ role: 'system', content: system });
  }
  return { messages, finalOutput: tailOutput ? outputBlock : '' };
}

/** Maps a ContextPlan and untrusted current input to the chat task contract. */
export function renderChatTask(contextPlan, input, { transcript = '', ...options } = {}) {
  const content = [];
  const currentText = text(transcript) || text(input?.text);
  const hint = text(input?.promptHint);
  if (hint) content.push({ type: 'text', text: `<input_hint trust="untrusted">${xmlEscape(hint)}</input_hint>` });
  const post = text(contextPlan?.postHistoryInstruction);
  const { messages, finalOutput } = taskMessages(contextPlan, options, Boolean(post), !input?.audio && !transcript);
  if (currentText || post) {
    const parts = [currentText && `<input trust="untrusted">${xmlEscape(currentText)}</input>`,
      post && `<post_history trust="card">${xmlText(post)}</post_history>`, finalOutput];
    content.push({ type: 'text', text: parts.filter(Boolean).join('\n') });
  }
  for (const image of input?.images || []) content.push(imageBlock(image));
  if (content.length) {
    messages.push({ role: 'user', content: content.length === 1 && content[0].type === 'text' ? content[0].text : content });
  }
  const layerFlags = Object.fromEntries((contextPlan?.layers || []).map(item => [item.id, true]));
  layerFlags.L7 = content.length > 0;
  layerFlags.L8 = true;
  return {
    template: templateInfo('chat.semantic.v1'),
    messages,
    contextRevision: contextPlan?.contextRevision ?? null,
    contextTemplate: contextPlan?.template || templateInfo('chat.context.v1'),
    estimatedChars: JSON.stringify(messages).length,
    layers: layerFlags,
    context: {
      sources: [
        ...(contextPlan?.layers || []).map(item => ({ id: item.id, source: item.source, sourceRevision: item.sourceRevision, tokenCost: item.tokenCost })),
        { id: 'L8', source: 'task-template', sourceRevision: null, tokenCost: Math.ceil(DEFAULT_OUTPUT_CONTRACT.length / 4) },
      ],
      dropped: contextPlan?.metadata?.dropped || [],
    },
  };
}

// Backwards-compatible facade used by TaskService. The two-stage composition
// still happens internally, so callers cannot accidentally bypass ContextTemplate.
export function renderChatPlan(snapshot, input, options = {}) {
  return renderChatTask(renderContextPlan(snapshot, input, options), input, options);
}

export function renderTtsInput(input) {
  return { template: templateInfo('tts.direct.v1'), text: text(input?.text), voice: input?.voice || undefined };
}

export function getCachedTemplate(id) {
  if (!cache.has(id)) cache.set(id, templateInfo(id));
  return cache.get(id);
}
