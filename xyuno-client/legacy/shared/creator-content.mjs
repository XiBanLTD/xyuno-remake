import { parseProse } from './semantic-prose.mjs';

// One content/opening contract, shared by all three creation entries. Rendering
// consumes the typed result; it never classifies or rewrites authored words.
const clean = value => typeof value === 'string' ? value.trim() : '';
const chars = (value, n) => Array.from(clean(value)).slice(0, n).join('');
const safeExternalImage = value => {
  if (typeof value !== 'string' || /[\u0000-\u0020\\]/.test(value)) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
};
const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const profiles = [
  { test: /星际|太空|飞船|宇航|空间站/, place: '飞船舷窗旁', tags: ['星际航行','舱内值守','航线记录','远航伙伴'], hooks: ['航行日志','舷窗星图','舱门信号','补给记录','返航坐标'], reject: /马车|宗门|御剑/ },
  { test: /修仙|仙侠|宗门|剑修|灵力|渡劫/, place: '宗门山门', tags: ['修行日常','宗门规矩','剑意初成','同门之谊'], hooks: ['入门旧事','修行手记','剑痕来历','山门约定','灵力异动'], reject: /车票|末班车|电池|频道|机器人|诊所/ },
  { test: /古代|古风|江湖|侠客|剑客|皇|王爷|宫廷|将军/, place: '庭院廊下', tags: ['旧时风物','礼数分寸','故人之约','江湖旧事'], hooks: ['旧物来历','未寄书信','廊下旧约','行旅见闻','故人消息'], reject: /车票|末班车|电池|频道|机器人|地铁|诊所/ },
  { test: /海底|人鱼|深海|海洋/, place: '海底珊瑚旁', tags: ['潮汐变化','海中来客','珊瑚踪迹','深海回声'], hooks: ['潮汐旧闻','珊瑚印记','海流方向','沉船遗物','礁石回声'], reject: /车站|车票|窗台|门牌|电池/ },
  { test: /猫|喵/, place: '窗台', tags: ['猫的习性','窗边小憩','脚步轻巧','尾巴心事'], hooks: ['爪印方向','窗外鸟鸣','旧铃来历','食盆印记','屋檐踪迹'], reject: /车票|诊所|机甲|手写|宗门/ },
  { test: /机器人|机械|仿生|机甲/, place: '维修站', tags: ['机械构造','检修记录','运行习惯','指令边界'], hooks: ['检修日志','零件编号','故障记录','信号来源','出厂信息'], reject: /宗门|御剑|尾巴|食盆/ },
  { test: /医生|医师|诊所|医院/, place: '诊室门口', tags: ['接诊日常','医患分寸','值班习惯','病历线索'], hooks: ['值班记录','病历批注','来诊时间','诊室旧物','未结问诊'], reject: /宗门|御剑|机甲|尾巴/ },
  { test: /便利店|店员|售货/, place: '便利店柜台旁', tags: ['夜班交接','货架陈列','店内来客','值班习惯'], hooks: ['交班记录','货架标签','进货清单','柜台旧物','来客留言'], reject: /宗门|御剑|机甲|尾巴/ },
  { test: /图书馆|管理员|书屋|书店/, place: '书架旁', tags: ['馆藏整理','借阅往来','书页批注','归还约定'], hooks: ['借阅记录','书页批注','归还日期','馆藏编号','夹页便笺'], reject: /宗门|御剑|机甲|尾巴/ },
  { test: /学生|校园|同学|高中|大学/, place: '教室门口', tags: ['校园日常','课间相遇','同窗往事','放学时分'], hooks: ['课堂笔记','课表变动','值日安排','借书记录','同窗旧约'], reject: /宗门|御剑|机甲|诊所/ },
];
function setting(input) { return [input.name, input.identity, input.intro, input.introduction, input.personality, input.scenario, ...(input.tags || [])].filter(v => typeof v === 'string').join(' '); }
function profileOf(input) { return profiles.find(p => p.test.test(setting(input))); }
function placeFrom(text) {
  return clean(text).match(/(?:在|来到|位于|身处)([^，。！？；\n]{2,12}?(?:便利店|图书馆|诊所|教室|屋檐|窗台|门外|门口|船舱|庭院|客栈|酒馆|山门|桥边|长街|车站|海底|走廊|店里|屋内|门内))/u)?.[1] || '';
}
export function creatorMaterials(input = {}, generated = {}) {
  const profile = profileOf(input), source = setting(input);
  const fit = value => !!clean(value) && !/[<>\r\n]|AI\s*生成/u.test(value) && !/万能|通用标签|神秘线索/.test(value) && !profile?.reject.test(value);
  const stem = chars(clean(input.identity || input.intro || input.name).split(/[，。；、\s]/)[0], 4) || '旅人';
  const fallback = profile || { place: `${stem}所在之处`, tags: [`${stem}身份`,`${stem}经历`,`${stem}职责`,`${stem}交往`], hooks: [`${stem}身世`,`${stem}经历`,`${stem}职责`,`${stem}交往`,`${stem}来意`] };
  const scene = clean(input.scenario);
  const scenarioPlace = scene && scene.length <= 12 && !/[。！？]/.test(scene) ? scene : '';
  // An explicit scene wins over a heuristic match in enriched prose (e.g.
  // '还在滴水的长柄伞靠在门外' is an action, not a new location).
  const explicitPlace = placeFrom(input.scenario) || scenarioPlace || placeFrom(input.openingRaw || input.opening) || placeFrom(input.idea);
  const chooseList = (values, defaults, count, limit) => {
    const result = [];
    for (let i = 0; i < count; i++) {
      const value = chars(values?.[i], limit);
      // A generated candidate must match setting vocabulary or the selected
      // domain. Unsupported pool words are replaced before filling the slot.
      const related = value && (source.includes(value) || profile && (profile.test.test(value) || defaults.includes(value)) || generated.materialsChecked === true);
      const candidate = fit(value) && related && !result.includes(value) ? value : defaults[i];
      result.push(result.includes(candidate) ? defaults.find(v => !result.includes(v)) : candidate);
    }
    return result;
  };
  const candidate = clean(generated.before?.place);
  const place = explicitPlace || (fit(candidate) && (source.includes(candidate) || generated.materialsChecked === true) ? chars(candidate,12) : fallback.place);
  return { place, tags: chooseList(generated.hero?.tags || input.tags, fallback.tags, 4, 8), hooks: chooseList(generated.hero?.derive, fallback.hooks, 5, 6) };
}
// Keep supported authored images/formatting when an opening is already typed.
// Serialize only the semantic parser's whitelist, never raw author HTML.
function semantic(nodes, depth = 0) {
  if (!Array.isArray(nodes) || depth > 32) return '';
  return nodes.map(n => {
    if (!n || typeof n !== 'object') return '';
    if (['text','strong'].includes(n.kind)) return n.kind === 'strong' ? `<strong>${escape(String(n.text || ''))}</strong>` : escape(String(n.text || ''));
    if (n.kind === 'image' && /^asset_[a-f0-9-]{36}$/i.test(n.assetId)) return `<img data-asset-id="${escape(n.assetId)}" alt="${escape(String(n.alt || ''))}">`;
    if (n.kind === 'image' && safeExternalImage(n.src)) return `<img src="${escape(n.src)}" alt="${escape(String(n.alt || ''))}">`;
    const body = semantic(n.children, depth + 1);
    const tag = n.kind === 'element' ? n.tag : n.kind === 'paragraph' ? 'p' : n.kind;
    if (!['p','span','br','strong','em','small','blockquote','ul','ol','li','details','summary','h1','h2','h3','h4','h5','h6','narration','scene','message','emphasize','status'].includes(tag)) return body;
    return tag === 'br' ? '<br>' : `<${tag}${tag === 'message' && n.speaker ? ` speaker="${escape(n.speaker)}"` : ''}${tag === 'details' && n.open ? ' open' : ''}>${body}</${tag}>`;
  }).join('');
}
function sentences(text) { return text.match(/[^。！？!?]+[。！？!?]+[”」』"]*|[^。！？!?]+$/gu) || [text]; }
function plain(node) { return typeof node.text === 'string' ? node.text : (node.children || []).map(plain).join(''); }
export function validOpeningParts(parts) {
  return Array.isArray(parts) && parts.length > 0 && parts.length <= 100 && parts.every(p => p && ['narration','dialogue'].includes(p.type) && typeof p.text === 'string' && (p.text.trim() || semantic(p.nodes)) && !/[<>]|AI\s*生成/.test(p.text) && (!p.speaker || typeof p.speaker === 'string'));
}
function splitPlain(source, name) {
  const result = [], quotes = /[“「『"]([^”」』"]+)[”」』"]/gu;
  let offset = 0;
  const push = (type, text) => { for (const sentence of sentences(text)) if (sentence.trim()) result.push({ type, text: sentence.trim(), ...(type === 'dialogue' ? { speaker: name } : {}) }); };
  for (const match of source.matchAll(quotes)) {
    push('narration', source.slice(offset, match.index)); push('dialogue', match[0]); offset = match.index + match[0].length;
  }
  if (offset) push('narration', source.slice(offset));
  else for (const line of source.split(/\n+/)) {
    const tagged = line.match(/^(?:旁白|叙述|narration)[:：]\s*(.*)$/i), spoken = line.match(/^(?:对白|台词|dialogue)[:：]\s*(.*)$/i);
    if (tagged) push('narration',tagged[1]);
    else if (spoken) push('dialogue',spoken[1]);
    else if (name && line.startsWith(name + '：')) push('dialogue',line.slice(name.length+1));
    else push(/^(?:你好|您好|欢迎|请[进坐问]|你[好是想]|我[是叫想会愿]|别|这么|要不要|喵)/.test(line.trim()) ? 'dialogue' : 'narration',line);
  }
  return result;
}
export function splitOpening(source = '', name = '') {
  if (!/<(?:message|narration|scene)\b/.test(source)) return splitPlain(source, name);
  const parts = [];
  for (const node of parseProse(source, { semantic: true })) {
    if (['message','narration','scene'].includes(node.kind)) {
      const type = node.kind === 'message' ? 'dialogue' : 'narration';
      const formatted = /<(?:img|emphasize|status|strong|em|details)\b/.test(semantic(node.children));
      if (formatted) parts.push({ type, text:plain(node), nodes:node.children, ...(type === 'dialogue' ? {speaker:node.speaker || name} : {}) });
      else for (const text of sentences(plain(node))) if (text.trim()) parts.push({ type, text:text.trim(), ...(type === 'dialogue' ? {speaker:node.speaker || name} : {}) });
    } else if (node.kind === 'image' || node.kind === 'status') parts.push({type:'narration',text:plain(node),nodes:[node]});
    else parts.push(...splitPlain(plain(node),name));
  }
  return parts.filter(p => p.text.trim() || semantic(p.nodes));
}
// Model output is text-only. Author AST nodes are accepted only from the local
// semantic parser, never from generated JSON. Both types are required before
// default presentation can distinguish scene narration from spoken dialogue.
export function validPolishedOpening(parts) {
  return validOpeningParts(parts) && parts.every(p => !Object.hasOwn(p, 'nodes') && p.text.trim() &&
    (p.speaker === undefined || typeof p.speaker === 'string' && p.speaker.length <= 80)) &&
    parts.some(p => p.type === 'narration') && parts.some(p => p.type === 'dialogue') &&
    parts.reduce((n, p) => n + p.text.length, 0) <= 8000;
}
export function prepareOpening(input = {}, generated, { idea = false, polish = false } = {}) {
  const name = input.characterName || input.name || '角色';
  let raw = clean(input.openingRaw ?? input.opening);
  if (!raw && idea && /雨|夜|门|站|坐|走|看|望|手|风|灯|声|说|问|笑|来到|递|靠/.test(input.idea || '')) {
    raw = clean(input.idea).split(/(?<=[。！？!?])\s*/u).filter(line => !/^(?:请|帮我|给我|生成|创建|设计|我要|我想要).*(?:角色|设定|生成|创建|设计)/.test(line)).join('');
    if (raw && !/[。！？.!?…][”」』"]?$/.test(raw)) raw += '。';
  }
  const parts = splitOpening(raw, name), profile = profileOf(input);
  const valid = validOpeningParts(parts) && /[。！？.!?…]/.test(parts.map(p=>p.text).join('')) && !profile?.reject.test(raw);
  // Quick/idea creation explicitly requests enrichment. Previously valid raw
  // text returned here before the model's polished opening could be used.
  // Keep rich author content intact: a text-only model cannot recreate assets.
  if (polish && !parts.some(p => p.nodes) && validPolishedOpening(generated) &&
      !profile?.reject.test(generated.map(p => p.text).join(''))) {
    return generated.map(p => ({ type: p.type, text: p.text.trim(),
      ...(p.type === 'dialogue' ? { speaker: p.speaker?.trim() || name } : {}) }));
  }
  if (valid || polish && validOpeningParts(parts)) return parts; // Failed polish keeps even an unfinished source sentence.
  if (validOpeningParts(generated) && generated.length === 2 && generated[0].type === 'narration' && generated[1].type === 'dialogue') return generated;
  const materials = creatorMaterials(input);
  const identity = chars(input.identity || input.intro || input.personality || name, 80);
  const cat = /猫|喵/.test(setting(input));
  return [{ type:'narration', text:`此刻，${name}在${materials.place}。` },
    { type:'dialogue', speaker:name, text:cat ? '喵，你也听见了吗？' : `我是${name}，${identity.replace(/[。！？.!?]+$/,'')}，你想先问什么？` }];
}
export function renderOpening(parts, name = '') {
  if (!validOpeningParts(parts)) throw new Error('开场白结构缺失，请先完成旁白与对白。');
  return parts.map(p => p.type === 'dialogue' ? `<message speaker="${escape(p.speaker || name)}">${p.nodes ? semantic(p.nodes) : escape(p.text)}</message>` : `<narration>${p.nodes ? semantic(p.nodes) : escape(p.text)}</narration>`).join('\n');
}
