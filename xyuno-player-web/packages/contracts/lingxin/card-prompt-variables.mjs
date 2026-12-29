// Only fields of the model-facing projection may be referenced by templates.
export const promptVariableGroups = {
  '角色卡': {
    'card.characterName':'角色名称','card.prompt':'角色卡核心提示词','card.workName':'作品名称',
    'card.identity':'角色身份','card.description':'角色描述','card.gender':'角色性别','card.age':'角色年龄',
    'card.personality':'角色性格','card.scenario':'场景与关系','card.openingReference':'开场白',
    'card.storyTitle':'故事名称','card.multiCastRule':'多主角名单与规则','card.supportingRoles':'配角设定',
    'card.cast':'故事角色','card.selectedChapter':'当前章节','card.plotRules':'剧情规则',
    'card.replyStyle':'回复风格','card.outputRules':'输出规范','card.before':'前置状态栏更新规则',
    'card.postHistoryInstruction':'历史后作者指令','card.after':'后置状态栏更新规则','card.variables':'玩法变量声明',
  },
  '用户': {'user.name':'玩家名称','user.gender':'玩家性别','user.description':'玩家设定','user.input':'本轮输入'},
  '平台': {'platform.kind':'作品类型','platform.mode':'对话模式','platform.stage':'舞台开关','platform.innerOs':'内心 OS 开关'},
};

const variablePattern = /\$\{((?:card|user|platform|state)\.[A-Za-z][A-Za-z0-9_]*|lingxin\.[\p{L}]+)\}/gu;
const known = new Set(Object.values(promptVariableGroups).flatMap(Object.keys));
export function promptVariableText(key, snapshot, input) {
  const [group, field] = key.split('.');
  const work = snapshot.work || {};
  const content = work.content || {};
  let value;
  if (group === 'lingxin') return snapshot.lingxinRuntime?.[field] ?? '';
  if (group === 'state') {
    if (!Object.hasOwn(content.variables || {}, field)) return '';
    value = snapshot.state?.variables?.[field] ?? content.variables[field]?.default;
  } else if (!known.has(key)) return '';
  else if (group === 'card') value = field === 'workName' ? work.name : content[field];
  else if (group === 'user') {
    const persona = snapshot.persona || {};
    const override = persona[field];
    value = field === 'input' ? input?.text : override && override !== 'unspecified' ? override : content.player?.[field];
  } else if (field === 'kind') value = work.kind;
  else if (field === 'mode') value = content.dialogueMode?.enabled ? '纯聊' : '剧情';
  else value = Boolean(field === 'stage' ? content.dialogueMode?.stageEnabled : content.innerOsEnabled);
  return value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
}

export function hasCardReferences(config) {
  const references = value => typeof value === 'string' && /\$\{(?:card|user|platform|state|lingxin)\./.test(value);
  return [config.intro,config.outro,config.inputTemplate,...Object.values(config.texts || {})].some(references) ||
    config.layers?.some(layer => references(layer.content));
}

export function bindCardReferences(config, snapshot, input, capacity, encode = value => value) {
  const result = {...config};
  const seen = new Map();
  const expand = text => text.replace(variablePattern, (_, key) => {
    if (seen.has(key)) return seen.get(key);
    let value = promptVariableText(key, snapshot, input);
    if (typeof capacity === 'function') value = capacity(key, value);
    else if (key.startsWith('card.') && key !== 'card.variables') {
      value = value.slice(0, capacity).replace(/[\uD800-\uDBFF]$/, '');
      capacity -= value.length;
    }
    const result = encode(value);
    seen.set(key, result);
    return result;
  });
  for (const key of ['intro','outro','inputTemplate']) if (typeof result[key] === 'string') result[key] = expand(result[key]);
  if (config.texts) result.texts = Object.fromEntries(Object.entries(config.texts).map(([k,v]) => [k,expand(v)]));
  if (config.layers) result.layers = config.layers.map(layer => typeof layer.content === 'string' ? {...layer,content:expand(layer.content)} : layer);
  return result;
}
