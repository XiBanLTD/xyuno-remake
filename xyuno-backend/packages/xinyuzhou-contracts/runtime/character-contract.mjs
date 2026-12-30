// The same authoring contract is used by the editor, API and conversation snapshots.
import { CHARACTER_CARD_LIMIT } from './work-budget.mjs';
import { validThinkingPhrases } from './thinking-phrases.mjs';
import { effectivePureChat } from './pure-chat.mjs';
import { STORY_INTRO_LIMIT } from './story-lines.mjs';
export const CHARACTER_REPLY_STYLE = '每轮正文380至600字（含标点，不含排版标签、状态栏和内心OS）；普通日常控制在380至430字，明确冲突、追逐、危险或重大转折控制在550至600字；不要把日常写得比冲突更长。台词1至2句，允许说半句后停住。旁白长短错落，忌等长：至少一段明显短、一段明显长，短段用于瞬间动作，长段展开关键行动；不要平均分配每段字数，不固定为两段。动作细到手边物件、触感、声音和细小反应。主角每轮主动推进一件可观察的事，结尾留出可回应的接口；不替玩家说话、行动或决定。';
export const CHARACTER_EXTRA_FIELDS = Object.freeze([
  'thinkingPhrases', 'characterName', 'authorNote', 'cardType', 'source', 'player',
  'supportingRoles', 'protagonists', 'storyTitle', 'plotRules', 'postHistoryInstruction', 'replyStyle', 'displayRules', 'commands',
  'innerOs', 'pureChat', 'stageEnabled', 'age', 'outputRules', 'backgroundImageId', 'storyTags', 'voiceConfigurationId', 'statusBarMode',
  'artwork', 'promptTier', 'stories', 'storyIntro',
]);
export const MULTI_CHARACTER_LIMIT = 10;
const fail = (message) => { throw Object.assign(new Error(message), { code: 'invalid_character' }); };
const object = (value, name, allowed) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${name}必须是对象。`);
  if (Object.keys(value).some((key) => !allowed.includes(key))) fail(`${name}包含未支持的字段。`);
};
const string = (value, name, max, required = false) => {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || (required && !value.trim()))
    fail(`${name}${required ? '不能为空，且' : ''}最多 ${max} 字符。`);
};
const age = (value) => {
  if (value !== undefined && (!Number.isInteger(value) || value < 1 || value > 999)) fail('年龄必须在 1–999 之间。');
};
// Model-facing text is bounded by the shared card budget, not per-field limits.
const modelText = (value, name, required = false) => {
  if (typeof value !== 'string' || value.includes('\0') || (required && !value.trim())) fail(`${name}${required ? '不能为空' : '必须是文本'}。`);
};
export function characterNameOf(value = {}) {
  const content = value.content || value;
  if (content.cardType === 'multi' && Array.isArray(content.protagonists) && content.protagonists[0]?.name?.trim()) return content.protagonists[0].name.trim();
  return content.characterName?.trim() || value.name || '';
}
// A multi-character card keeps its leads in protagonists. Older cards stored the
// first lead in the root fields; fold both shapes into the structured one.
export function protagonistFields(content = {}) {
  if (content.cardType !== 'multi') return content;
  let leads = content.protagonists;
  if (leads === undefined && content.supportingRoles?.length && content.characterName?.trim()) {
    const {identity, ...legacy} = content;
    const persona = [...new Set([identity, content.personality].filter(value => value?.trim()))].join('\n\n');
    leads = [{name:content.characterName, persona, ...(content.age !== undefined && {age:content.age})}];
    content = legacy;
  }
  if (!Array.isArray(leads) || !leads.length) return content;
  const {supportingRoles, age:oldAge, ...base} = content;
  if (supportingRoles?.length) leads = [...leads, ...supportingRoles.map(({name, age, description}) =>
    ({name, ...(age !== undefined && {age}), persona:description || ''}))];
  return {...base, protagonists:leads, characterName:leads[0].name, personality:leads[0].persona,
    ...(leads[0].age !== undefined && {age:leads[0].age})};
}

// Display-only regex subset: escaped/literal text and at most one bounded dot.
// No groups, alternation, lookarounds, backreferences or unbounded repetition.
// One bounded wildcard makes match work linear in text length with a fixed cap.
export function compileDisplayPattern(pattern, flags = 'g') {
  string(pattern, '显示规则表达式', 200, true);
  if (!['', 'g', 'i', 'gi', 'ig'].includes(flags)) fail('显示规则仅支持 g、i 标志。');
  let wildcard = false;
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === '\\') {
      const next = pattern[++i];
      if (!next || !'\\.^$|?*+()[]{}nt'.includes(next)) fail('显示规则仅支持转义标点、\\n 和 \\t。');
    } else if (char === '.') {
      const match = /^\.\{(\d{1,3}),(\d{1,3})\}/.exec(pattern.slice(i));
      if (!match || wildcard || +match[1] > +match[2] || +match[2] > 200)
        fail('显示规则最多包含一个 .{最小,最大}，最大值不超过 200。');
      wildcard = true;
      i += match[0].length - 1;
    } else if ('^$|?*+()[]{}'.includes(char)) {
      fail('显示规则不支持分组、断言或无限重复；标点请用反斜杠转义。');
    }
  }
  const expression = new RegExp(pattern, flags);
  if (expression.test('')) fail('显示规则不能匹配空文本。');
  expression.lastIndex = 0;
  return expression;
}
export function validateCharacterExtras(content = {}, {castLimit = MULTI_CHARACTER_LIMIT} = {}) {
  if (content.promptTier !== undefined && !['standard', 'extended'].includes(content.promptTier))
    fail('角色卡提示词档位无效。');
  if (content.thinkingPhrases !== undefined && !validThinkingPhrases(content.thinkingPhrases))
    fail('角色状态句必须为20条不重复的纯文本，每条不超过8字。');
  if (content.artwork !== undefined) {
    const artwork = content.artwork;
    object(artwork, '取景设置', ['cover', 'avatar', 'holo']);
    const crop = value => {
      object(value, '取景位置', ['x', 'y', 'zoom']);
      for (const key of ['x', 'y', 'zoom'])
        if (!Number.isFinite(value[key]) || value[key] < (key === 'zoom' ? 1 : 0) || value[key] > (key === 'zoom' ? 4 : 1)) fail('取景位置无效。');
    };
    if (artwork.cover !== undefined) crop(artwork.cover);
    if (artwork.holo !== undefined && typeof artwork.holo !== 'boolean') fail('全息设置无效。');
    if (artwork.avatar !== undefined) {
      object(artwork.avatar, '作品头像', ['imageId', 'crop', 'origin']);
      if (typeof artwork.avatar.imageId !== 'string' || !/^asset_[a-f0-9-]{36}$/.test(artwork.avatar.imageId)) fail('头像素材无效。');
      if (!['cover', 'manual'].includes(artwork.avatar.origin)) fail('头像来源无效。');
      // Replacing a cover and cancelling avatar selection retains the previous
      // avatar and its independently authorized source reference.
      crop(artwork.avatar.crop);
    }
  }
  for (const [key, label, max] of [['authorNote', '作者的话', 1500], ['storyTitle', '故事名称', 100], ['storyIntro', '故事简介', STORY_INTRO_LIMIT]])
    if (key in content) string(content[key], label, max);
  for (const [key, label] of Object.entries({characterName:'角色名称', plotRules:'故事走向', postHistoryInstruction:'历史后置指令', replyStyle:'回复风格', outputRules:'输出规范'}))
    if (key in content) modelText(content[key], label);
  age(content.age);
  if (content.statusBarMode !== undefined && content.statusBarMode !== 'unified') fail('状态栏编辑模式无效。');
  if ('backgroundImageId' in content) string(content.backgroundImageId, '背景图片', 100);
  if ('voiceConfigurationId' in content) string(content.voiceConfigurationId, '音色', 100);
  if (content.storyTags !== undefined) {
    if (!Array.isArray(content.storyTags) || content.storyTags.length > 6 || new Set(content.storyTags).size !== content.storyTags.length) fail('故事标签最多选 6 个，不能重复。');
    for (const tag of content.storyTags) string(tag, '故事标签', 8, true);
  }
  if ('innerOs' in content && typeof content.innerOs !== 'boolean') fail('内心 OS 开关必须是布尔值。');
  if ('stageEnabled' in content && typeof content.stageEnabled !== 'boolean') fail('舞台开关设置无效。');
  if ('pureChat' in content) {
    if (!content.pureChat || typeof content.pureChat !== 'object' || Array.isArray(content.pureChat) ||
      Object.keys(content.pureChat).some(key => !['enabled', 'supplementalDescription', 'beforeStatus', 'afterStatus'].includes(key)) ||
      Object.values(content.pureChat).some(value => typeof value !== 'boolean'))
      fail('纯聊模式设置无效。');
  }
  if ('cardType' in content && !['single', 'story', 'multi', 'tool', 'simulator'].includes(content.cardType)) fail('请选择有效的卡片类型。');
  if ('source' in content && !['original', 'adapted'].includes(content.source)) fail('请选择有效的作品来源。');
  if (content.player !== undefined) {
    object(content.player, '玩家默认设定', ['name', 'gender', 'description']);
    if ('name' in content.player) modelText(content.player.name, '玩家名称');
    if ('description' in content.player) modelText(content.player.description, '玩家初始设定');
    if (content.player.gender !== undefined && !['unspecified', 'female', 'male', 'other'].includes(content.player.gender)) fail('玩家性别无效。');
  }
  if (content.cardType === 'multi' && content.protagonists !== undefined) {
    if (!Array.isArray(content.protagonists) || !content.protagonists.length) fail('多角色卡至少需要一位角色。');
    if (content.protagonists.length + (Array.isArray(content.supportingRoles) ? content.supportingRoles.length : 0) > castLimit)
      fail(`多角色卡最多 ${castLimit} 位角色。`);
    for (const lead of content.protagonists) {
      object(lead, '主角', ['name', 'age', 'persona']);
      modelText(lead.name, '主角名称', true);
      modelText(lead.persona, '角色人设');
      age(lead.age);
    }
  }
  for (const [field, max, allowed] of [
    ['supportingRoles', 9, ['id', 'name', 'age', 'description']],
    ['displayRules', 20, ['id', 'name', 'pattern', 'replacement', 'flags', 'enabled']],
    ['commands', 20, ['id', 'label', 'text']],
  ]) {
    if (content[field] === undefined) continue;
    const values = content[field];
    const label = { supportingRoles:'配角', displayRules:'显示规则', commands:'指令' }[field];
    if (!Array.isArray(values) || values.length > max) fail(`${label}最多 ${max} 项。`);
    const ids = new Set();
    for (const value of values) {
      object(value, label, allowed);
      string(value.id, '条目标识', 100, true);
      if (ids.has(value.id)) fail(`${label}条目标识不能重复。`);
      ids.add(value.id);
      if (field === 'supportingRoles') {
        modelText(value.name, '配角名称', true);
        if (value.description !== undefined) modelText(value.description, '配角设定');
        age(value.age);
      } else if (field === 'commands') {
        if (typeof value.label !== 'string' || !value.label.trim() || value.label.length > 12) fail('指令名称不能为空，最多 12 字');
        string(value.text, '指令内容', 500, true);
      } else {
        string(value.name, '显示规则名称', 40, true);
        string(value.replacement, '替换文本', 500);
        if (/[<>]/.test(value.replacement)) fail('替换结果仅支持纯文本，不支持 HTML 标签。');
        if (typeof value.enabled !== 'boolean') fail('显示规则启用状态必须为布尔值。');
        compileDisplayPattern(value.pattern, value.flags);
      }
    }
  }
  return content;
}
export function applyDisplayRules(text = '', rules = []) {
  let result = String(text);
  // Old/imported snapshots are not allowed to execute arbitrary expressions.
  for (const rule of (Array.isArray(rules) ? rules : []).slice(0, 20)) {
    if (!rule.enabled) continue;
    try {
      validateCharacterExtras({ displayRules: [rule] });
      // The replacement callback treats dollar signs literally. Never execute code.
      result = result.replace(compileDisplayPattern(rule.pattern, rule.flags), () => rule.replacement);
      if (result.length > 100000) return String(text);
    } catch { /* A stale invalid display rule must not hide the original reply. */ }
  }
  return result;
}
export function parseDisplayRules(source) {
  if (typeof source !== 'string' || source.length > 50000) fail('显示规则文件不能超过 50 KB。');
  let value;
  try { value = JSON.parse(source); } catch { fail('显示规则文件不是有效 JSON。'); }
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 1 || Object.keys(value).some(key => !['version','displayRules'].includes(key)) || !Array.isArray(value.displayRules)) fail('请选择 version 为 1 的显示规则文件。');
  validateCharacterExtras({ displayRules:value.displayRules });
  return value.displayRules;
}
// 多主角卡的主角清单（取 V4）：名单第一个是默认角色，其余列出姓名、年龄与人设；配角已并入名单，不再单独列出。
export function multiCastPrompt(content = {}) {
  const leads = protagonistFields(content).protagonists;
  if (content.cardType !== 'multi' || !Array.isArray(leads) || !leads.length) return '';
  const rest = leads.slice(1);
  return [
    '【多角色卡｜主角清单｜平台规则】',
    '名单第一个角色是默认角色。名单内的所有角色均可参与对白。',
    ...rest.map((p, i) => `${i + 2}. ${[p.name, p.age, p.persona].filter(value => value !== undefined && value !== '').join('｜')}`),
    '每条对白必须带 speaker，填写当前实际发言人的名字，取自「角色名称」或上述名单。',
  ].join('\n');
}
export function characterExtensionsPrompt(content = {}, { playerDefault = true, currentPacing = false, pureChat: pureChatOverride } = {}) {
  content = protagonistFields(content);
  const pureChat = effectivePureChat(content, pureChatOverride === undefined ? undefined : { pureChat: pureChatOverride });
  // Upgrade only known former default constraints in the request, never the
  // saved card or unrelated author rules. A trailing override alone leaves
  // contradictory length and paragraph instructions in old conversations.
  const pacing = value => !currentPacing || typeof value !== 'string' ? value : value
    .replace(/每轮\s*2\s*段旁白\s*\+\s*1\s*[~～至-]\s*3\s*句台词[，,]?\s*150\s*[~～至-]\s*260\s*字/gu, '每轮380至600字，旁白长短错落，台词1至2句')
    .replace(/(?:每轮\s*)?150\s*[~～至-]\s*260\s*字/gu, '380至600字')
    .replace(/台词\s*(?:≤|不超过)\s*20\s*字/gu, '台词1至2句，可说半句')
    .replace(/每轮\s*2\s*段旁白/gu, '旁白长短错落，不固定段数');
  const lines = [
    (content.age !== undefined || content.supportingRoles?.some(role => role.age !== undefined)) && '以下年龄为初始年龄，随故事时间推移计算当前年龄。',
    content.age !== undefined && `主角年龄：${content.age} 岁`,
    content.storyTitle && `故事名称：${content.storyTitle}`,
    playerDefault && content.player && (content.player.name || content.player.description || (content.player.gender && content.player.gender !== 'unspecified'))
      && `【玩家默认设定】${JSON.stringify(content.player)}`,
    ...(content.supportingRoles || []).map((role) => `【配角：${role.name}】\n${role.age === undefined ? '' : `初始年龄：${role.age} 岁\n`}${role.description}`),
    multiCastPrompt(content),
    content.plotRules && `【剧情发展规则】\n${content.plotRules}`,
    content.replyStyle && `【回复风格】\n${pacing(content.replyStyle)}`,
    content.outputRules && `【输出规范】\n${pacing(content.outputRules)}`,
    content.postHistoryInstruction && `【历史后置指令】\n${pacing(content.postHistoryInstruction)}`,
  ].filter(Boolean);
  if (pureChat.enabled) lines.push([
    '【纯聊模式｜平台规则，优先于本卡其他输出风格】',
    '后续回复只生成角色对白，不生成 narration、scene 或其他独立旁白；对白必须放在 <message speaker="角色名">...</message> 中。',
    pureChat.supplementalDescription
      ? '允许在对白气泡内使用少量角括号「」，「」内只能写角色动作或少量现场描写，「」外只能写角色实际说出的对白。'
      : '不要在对白中使用角括号动作或场景描写，只保留角色实际说出的对白。',
  ].join('\n'));
  return lines.join('\n');
}
