import defaults from './chat.lumeow-state.v1.json' with {type:'json'};

export const sources = {
  '主提示词':'prompt', '角色设定':'identity, description, personality, scenario, supportingRoles, cast, selectedChapter',
  '故事走向及回复文风':'plotRules, replyStyle', '开场白-正文':'openingReference',
  '前置状态栏':'panels.before', '开场白-后置状态栏':'panels.after',
  '面板输出规范':'outputRules, before, after', '后置指令':'postHistoryInstruction', '玩家输入':'input.text'
};

export const extraSources = {
  '玩家面具':'snapshot.persona', '会话摘要':'snapshot.summary', '启用记忆':'snapshot.memory[].text',
  '玩家画像':'snapshot.profile[].fact', '纯聊指令':'dialogueMode', '补充上下文':'providerFragments[].content',
  '最近面板':'panels.latest', '状态字段':'variables, current', '状态更新协议':'stateContract',
  '角色名称':'characterName', '玩家称呼':'persona.name',
};
export const maskFields = {'面具名称':'name','面具性别':'gender','面具描述':'description','面具身份':'identity','面具性格':'personality','面具场景':'scenario','面具文风':'replyStyle','面具输出规则':'outputRules'};
export const cardFields = {'角色身份':'identity','角色描述':'description','角色性格':'personality','角色场景':'scenario','配角':'supportingRoles','多角色规则':'multiCastRule','角色阵容':'cast','当前章节':'selectedChapter','剧情规则':'plotRules','回复文风':'replyStyle','作品输出规则':'outputRules','前栏规则':'before','后栏规则':'after'};
Object.assign(sources,extraSources,cardFields,Object.fromEntries(Object.entries(maskFields).map(([key,field])=>[key,'persona.'+field])));
export const slotGroups = {
  '平台':['会话摘要','启用记忆','玩家画像','纯聊指令','补充上下文','最近面板','状态字段','状态更新协议'],
  '用户':['玩家面具','玩家称呼','玩家输入',...Object.keys(maskFields)],
  '角色':['角色名称','主提示词','角色设定','故事走向及回复文风','开场白-正文','前置状态栏','开场白-后置状态栏','面板输出规范','后置指令',...Object.keys(cardFields)],
};
export const conditions = {always:'始终',innerOs:'启用内心 OS',latest:'有最近面板',hold:'单独更新状态栏',noPanel:'没有后置面板'};
const part = (name,content,when='always')=>({name,content,when,omitEmpty:true});
export function expandedLayout(rows,innerOsRule) {
  if (rows.some(r=>r.parts !== undefined)) return rows;
  const result = rows.map(r=>({...r}));
  if (!result.some(r=>r.role==='system')) result.unshift({role:'system',content:''});
  const first = result.find(r=>r.role==='system'), last = result.findLast(r=>r.role==='system');
  const variable = name=>part(name,'{{'+name+'}}');
  first.parts = ['玩家面具','会话摘要','启用记忆'].map(variable);
  first.parts.push(part('内心 OS',innerOsRule,'innerOs'),variable('纯聊指令'),variable('补充上下文'));
  last.parts = [...(last.parts || []),part('最近面板','<latest_state>\n{{最近面板}}\n</latest_state>','latest'),
    part('单独更新','本轮只写正文，状态栏单独更新。','hold'),
    part('无后置面板','仅输出本卡启用的面板。没有后置面板时省略后置 HTML 范例。','noPanel'),
    variable('状态字段'),variable('状态更新协议')];
  return result;
}

export function initialLayout(texts) {
  const rows = defaults.map(({role,content},i)=>({role,content:texts?.[i] ?? content}));
  rows.splice(2,0,{role:'history'});
  return rows;
}

export const originalSources = {'系统指令':'system.content','玩家输入':'user.content'};
export function originalLayout() {
  return [{role:'system',content:'{{系统指令}}'},{role:'history'},{role:'user',content:'{{玩家输入}}'}];
}

export function arrangeOriginal(messages, layout, historyLength) {
  const user = messages.at(-1).content;
  const userText = Array.isArray(user) ? user[0].text : user;
  const historyStart = messages.length - historyLength - 1;
  const system = messages.slice(0,historyStart).map(m=>m.content).join('\n\n');
  const result = [];
  for (const row of layout) {
    if (row.role === 'history') {
      result.push(...messages.slice(historyStart,-1));
      continue;
    }
    const content = row.content.replace(/\{\{(系统指令|玩家输入)\}\}/gu,(_,key)=>key==='系统指令' ? system : userText);
    if (row.role==='user' && row.content.includes('{{玩家输入}}') && Array.isArray(user))
      result.push({role:'user',content:[{type:'text',text:content},...user.slice(1)]});
    else if (content) result.push({role:row.role,content});
  }
  return result;
}

export function layoutError(rows, mode) {
  if (!Array.isArray(rows) || rows.length > 64) return '消息列表最多支持 64 项。';
  let history = -1, input = -1;
  for (const [i,row] of rows.entries()) {
    if (!row || typeof row !== 'object') return '消息格式无效。';
    if (row.role === 'history') {
      if (history !== -1 || Object.keys(row).length !== 1) return '只能有一个历史对话位置。';
      history = i;
      continue;
    }
    if (row.parts !== undefined && (mode === 'original' || !Array.isArray(row.parts) || row.parts.length > 64 ||
      row.parts.some(p=>!p || !Object.hasOwn(conditions,p.when) || typeof p.name !== 'string' || p.name.length > 100 ||
        typeof p.omitEmpty !== 'boolean' || typeof p.content !== 'string' || p.content.length > 16000 ||
        /[\0\uD800-\uDFFF]/u.test(p.content) || [...p.content.matchAll(/\{\{([^{}]+)\}\}/gu)].some(m=>!Object.hasOwn(sources,m[1]) || m[1]==='玩家输入')))) return '附加字段格式或变量无效。';
    if (!['system','assistant','user'].includes(row.role) || Object.keys(row).some(k=>!['role','content','parts'].includes(k)) ||
        typeof row.content !== 'string' || (!row.content.trim() && row.parts === undefined) || row.content.length > 16000 ||
        /[\0\uD800-\uDFFF]/u.test(row.content)) return '每条消息需要角色和有效正文，最多 16000 字符。';
    for (const [,key] of row.content.matchAll(/\{\{([^{}]+)\}\}/gu)) {
      if (!Object.hasOwn(mode === 'original' ? originalSources : sources,key)) return '未知变量：'+key;
      if (mode === 'original' && key === '系统指令' && row.role !== 'system') return '系统指令须放在 system 消息中。';
      if (key === '玩家输入') {
        if (row.role !== 'user' || input !== -1) return '请在一条 user 消息中引用一次 {{玩家输入}}。';
        input = i;
      }
    }
  }
  if (input < 0 || history < 0 || history >= input) return '历史对话位置须在本轮玩家输入之前。';
  if (input !== rows.length-1 && !(input === rows.length-2 && rows.at(-1).role === 'system'))
    return '本轮 user 消息后最多放一条 system 消息。';
  return '';
}
