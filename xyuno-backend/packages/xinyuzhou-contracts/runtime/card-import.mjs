// 角色卡导入：JSON（chara_card_v2/v3）、PNG（tEXt/iTXt 里的 chara/ccv3）、XML（mufy-character）的解析。
// 取自 V4 `business-core/works/card-import.mjs` 的格式识别与字段映射，范围缩小为文本字段：
// 展示用的 HTML、CSS、小剧场、状态栏面板、外链图片、世界书与正则脚本不导入，只在报告里列为警告
// （这些依赖 V4 的 XML 面板与展示改写，v1 未引入，见 docs/BATCH6_CHAT_ENHANCE_DESIGN_20261230.md 第 3 节）。
// 本模块只做纯解析，不访问数据库、网络与素材；保存与校验由调用方走 `POST /works` 同一套规则。
import { inflateSync } from 'node:zlib';
import { parseFragment } from 'parse5';

const MIB = 1024 * 1024;
export const CARD_JSON_LIMIT = 5 * MIB;
export const CARD_FILE_LIMIT = 10 * MIB;
const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const STORY_LIMIT = 5;

export class CardImportError extends Error {
  constructor(code, message, kind = 'invalid') {
    super(message);
    this.code = code;
    this.kind = kind;
  }
}
const fail = (code, message, kind) => { throw new CardImportError(code, message, kind); };

function pngCard(bytes) {
  let metadata, count = 0, textChunks = 0, end = false;
  const invalid = () => fail('invalid_card_source', 'PNG 角色卡元数据损坏。');
  for (let pos = 8; pos < bytes.length;) {
    if (++count > 65536 || pos + 12 > bytes.length) invalid();
    const length = bytes.readUInt32BE(pos), type = bytes.toString('ascii', pos + 4, pos + 8);
    if (pos + length + 12 > bytes.length) invalid();
    const data = bytes.subarray(pos + 8, pos + 8 + length);
    pos += length + 12;
    if (type === 'IEND') { end = true; break; }
    if (type !== 'tEXt' && type !== 'iTXt') continue;
    if (++textChunks > 64) invalid();
    const zero = data.indexOf(0);
    if (zero < 0 || !['chara', 'ccv3'].includes(data.toString('latin1', 0, zero))) continue;
    let content = data.subarray(zero + 1);
    if (type === 'iTXt') {
      const flag = content[0];
      if ((flag !== 0 && flag !== 1) || content[1] !== 0) invalid();
      const lang = content.indexOf(0, 2), translated = content.indexOf(0, lang + 1);
      if (lang < 0 || translated < 0) invalid();
      content = content.subarray(translated + 1);
      if (flag) {
        try { content = inflateSync(content, { maxOutputLength: Math.ceil(CARD_JSON_LIMIT / 3) * 4 }); }
        catch { invalid(); }
      }
    }
    metadata = content;
  }
  if (!end) invalid();
  if (!metadata) fail('PNG_WITHOUT_CARD_DATA', '这张 PNG 是普通图片，未找到角色卡数据。');
  const encoded = metadata.toString('latin1');
  if (encoded.length > Math.ceil(CARD_JSON_LIMIT / 3) * 4) fail('card_too_large', '卡片 JSON 超过 5 MiB。', 'payload_too_large');
  if (!encoded || encoded.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) invalid();
  const decoded = Buffer.from(encoded, 'base64');
  if (decoded.length > CARD_JSON_LIMIT) fail('card_too_large', '卡片 JSON 超过 5 MiB。', 'payload_too_large');
  if (decoded.toString('base64') !== encoded) invalid();
  return decoded.toString('utf8');
}

/** 取出卡片源文本：PNG 读元数据，其余按 UTF-8 读 JSON 或 XML。 */
export function readCardSource(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) fail('invalid_card_source', '文件为空。');
  if (bytes.length > CARD_FILE_LIMIT) fail('card_too_large', 'PNG / XML 文件上限为 10 MiB。', 'payload_too_large');
  if (bytes.subarray(0, 8).equals(PNG_MAGIC)) return pngCard(bytes);
  const source = bytes.toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (!source.startsWith('{') && !source.startsWith('<')) fail('unsupported_card_format', '请选择 JSON、PNG 或 XML 角色卡。');
  if (source.startsWith('{') && bytes.length > CARD_JSON_LIMIT) fail('card_too_large', 'JSON 文件上限为 5 MiB。', 'payload_too_large');
  return source;
}

const entities = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const decode = (value) => value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name) => {
  if (name[0] === '#') {
    const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  }
  return Object.hasOwn(entities, name) ? entities[name] : whole;
});

/** 只支持 `mufy-character`：返回"路径 → 文本"，路径不含根元素。不接受 DOCTYPE、实体声明与处理指令之外的结构。 */
function xmlFields(source) {
  const names = [], fields = new Map();
  let root = '', nodes = 0, pos = 0;
  const text = (value, cdata) => {
    if (!value.trim() || names.length < 2) return;
    const path = names.slice(1).join('/');
    fields.set(path, (fields.get(path) || '') + (cdata ? value : decode(value)));
  };
  while (pos < source.length) {
    const lt = source.indexOf('<', pos);
    if (lt < 0) { text(source.slice(pos)); break; }
    if (lt > pos) text(source.slice(pos, lt));
    if (source.startsWith('<!--', lt)) {
      const close = source.indexOf('-->', lt + 4);
      if (close < 0) throw Error('XML 注释未闭合。');
      pos = close + 3;
    } else if (source.startsWith('<![CDATA[', lt)) {
      const close = source.indexOf(']]>', lt + 9);
      if (close < 0) throw Error('CDATA 未闭合。');
      text(source.slice(lt + 9, close), true);
      pos = close + 3;
    } else if (source.startsWith('<?', lt)) {
      const close = source.indexOf('?>', lt + 2);
      if (close < 0) throw Error('XML 声明未闭合。');
      pos = close + 2;
    } else if (source.startsWith('<!', lt)) {
      throw Error('不支持 DOCTYPE。');
    } else if (source[lt + 1] === '/') {
      const close = source.indexOf('>', lt);
      if (close < 0) throw Error('结束标签未闭合。');
      const name = source.slice(lt + 2, close).trim();
      if (names.pop() !== name) throw Error('标签不匹配。');
      pos = close + 1;
    } else {
      const match = /^<([^\s/>!?=<]+)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/.exec(source.slice(lt, lt + 8192));
      if (!match) throw Error('开始标签无效。');
      if (!names.length) {
        if (root) throw Error('只允许一个根元素。');
        root = match[1];
      }
      if (++nodes > 30000) throw Error('XML 超过结构上限。');
      if (!match[3]) {
        names.push(match[1]);
        if (names.length > 32) throw Error('XML 超过结构上限。');
      }
      pos = lt + match[0].length;
    }
  }
  if (names.length) throw Error('标签未闭合。');
  if (root !== 'mufy-character') throw Error('仅支持 mufy-character XML。');
  return fields;
}

const BLOCK = new Set(['p', 'div', 'section', 'article', 'li', 'ul', 'ol', 'tr', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre']);
const DROP = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'object', 'embed', 'svg', 'math', 'head', 'title', 'textarea']);
/** 展示用标记不导入：去掉标签，只留文字。含标记时返回 `markup: true`，由调用方给出警告。 */
export function plainText(value) {
  const text = typeof value === 'string' ? value : '';
  if (!/<[a-z!/]/i.test(text)) return { text: text.trim(), markup: false };
  let output = '';
  const walk = (nodes) => {
    for (const node of nodes) {
      if (node.nodeName === '#text') output += node.value;
      else if (node.nodeName === '#comment') continue;
      else if (node.tagName && DROP.has(node.tagName)) continue;
      else if (node.tagName === 'br') output += '\n';
      else if (node.childNodes) {
        const block = node.tagName && BLOCK.has(node.tagName);
        if (block && output && !output.endsWith('\n')) output += '\n';
        walk(node.childNodes);
        if (block && !output.endsWith('\n')) output += '\n';
      }
    }
  };
  walk(parseFragment(text).childNodes);
  return { text: output.replace(/\n{3,}/g, '\n\n').trim(), markup: true };
}

const str = (value) => (typeof value === 'string' ? value : '');
const present = (value) => (Array.isArray(value) ? value.length > 0 : value && (typeof value !== 'object' || Object.keys(value).length > 0));
const trim = (value, limit) => {
  const original = value.trim();
  return original.length <= limit ? original : original.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');
};

function jsonCard(source, note) {
  const root = JSON.parse(source), data = root?.data;
  if (!['chara_card_v2', 'chara_card_v3'].includes(root?.spec) || !data || typeof data !== 'object' || Array.isArray(data))
    throw Error('请选择支持的角色卡 JSON。');
  const entries = data.extensions?.lumeow?.character_settings;
  const roles = Array.isArray(entries) ? entries.filter((role) => str(role?.characterName).trim() || str(role?.characterPersona).trim()) : [];
  const out = { source: root.spec, name: str(data.name), scenario: str(data.scenario), authorNote: str(data.creator_notes), prompt: str(data.system_prompt),
    postHistoryInstruction: str(data.post_history_instructions), opening: str(data.first_mes), identity: str(data.description), personality: str(data.personality) };
  if (roles.length >= 2) {
    // 多主角：名单里每个角色一项，通用描述与性格并为共同说明；原卡里与名单重复的"## 名字"段不再重复。
    out.cardType = 'multi';
    out.protagonists = roles.map((role) => ({ name: str(role.characterName).trim(), persona: str(role.characterPersona).trim(),
      ...(Number.isInteger(role.characterAge) && role.characterAge >= 1 && role.characterAge <= 999 ? { age: role.characterAge } : {}) })).filter((role) => role.name);
    out.characterName = out.protagonists[0]?.name || '';
    const shared = [out.identity.trim(), out.personality.trim()].filter((value, index, all) => value && all.indexOf(value) === index).join('\n\n');
    out.identity = '';
    out.personality = '';
    if (shared) out.prompt = [shared, out.prompt.trim()].filter(Boolean).join('\n\n');
  } else if (roles.length === 1) {
    const role = roles[0];
    out.characterName = str(role.characterName).trim();
    if (str(role.characterPersona).trim()) out.identity = str(role.characterPersona).trim();
    if (Number.isInteger(role.characterAge) && role.characterAge >= 1 && role.characterAge <= 999) out.age = role.characterAge;
  }
  const greetings = Array.isArray(data.alternate_greetings) ? data.alternate_greetings.filter((value) => typeof value === 'string' && value.trim()) : [];
  out.alternates = greetings;
  const extension = data.extensions?.lumeow;
  if (extension) {
    for (const [field, value] of [['data.character_book', data.character_book], ['data.extensions.lumeow.instructions', extension.instructions], ['data.extensions.lumeow.scenarios', extension.scenarios]])
      if (present(value)) note({ code: 'LUMEOW_UNSUPPORTED', field, detail: '原卡包含此设置，当前导入不会启用它。' });
  } else if (present(data.character_book)) {
    note({ code: 'UNMAPPED_SOURCE', field: 'data.character_book', detail: '世界书未导入。' });
  }
  if (present(data.extensions?.regex_scripts)) note({ code: 'UNSUPPORTED_PANEL_REGEX', field: 'data.extensions.regex_scripts', detail: '正则脚本未导入。' });
  for (const field of ['avatar', 'cover']) if (str(data[field]).trim()) note({ code: 'IMAGE_NOT_IMPORTED', field, detail: '来源里的图片地址不会被抓取，请在编辑器里补充封面。' });
  return out;
}

function xmlCard(source, note) {
  const fields = xmlFields(source);
  const get = (key) => fields.get(key) || '';
  const out = { source: 'mufy-character', name: get('元信息/名称'), identity: get('人设'), scenario: get('情节设定'), authorNote: get('作者的话'),
    introduction: get('角色介绍'), outputRules: get('输出设定'), plotRules: get('逆境处理'), opening: get('招呼语'), alternates: [] };
  let showcase = get('小剧场');
  if (showcase && /^[A-Za-z0-9+/]+=*$/.test(showcase.trim())) {
    try {
      const envelope = JSON.parse(Buffer.from(showcase.trim(), 'base64').toString('utf8'));
      if (envelope && ['salt', 'iv', 'ciphertext'].every((key) => typeof envelope[key] === 'string')) {
        note({ code: 'ENCRYPTED_SECTION', field: '小剧场', detail: '小剧场内容为密文，未能导入。请使用原平台导出的可读版本。' });
        showcase = '';
      }
    } catch { /* 普通文本 */ }
  }
  if (showcase.trim()) note({ code: 'DISPLAY_NOT_IMPORTED', field: '小剧场', detail: '小剧场展示内容未导入。' });
  if (get('美化/样式代码').trim()) note({ code: 'DISPLAY_NOT_IMPORTED', field: '美化/样式代码', detail: '美化样式未导入。' });
  for (const field of ['元信息/封面图', '元信息/头像']) if (get(field).trim()) note({ code: 'IMAGE_NOT_IMPORTED', field, detail: '来源里的图片地址不会被抓取，请在编辑器里补充封面。' });
  const known = new Set(['元信息/名称', '人设', '情节设定', '作者的话', '角色介绍', '输出设定', '逆境处理', '招呼语', '小剧场', '美化/样式代码', '元信息/封面图', '元信息/头像']);
  for (const field of fields.keys()) if (!known.has(field)) note({ code: 'UNMAPPED_SOURCE', field, detail: '此来源字段未写入作品。' });
  return out;
}

/**
 * 把卡片源文本映射为作品内容。返回的内容只含 v1 角色卡字段的文本，仍须经 `POST /works` 同一套校验与展示清洗后才保存。
 * `tier` 为 `standard` 或 `extended`。
 */
export function importCard(source, { tier = 'standard' } = {}) {
  const report = { source: '', stats: { warnings: 0, dropped: 0, markup: 0 }, warnings: [], dropped: [], fields: {}, placementOptions: [] };
  const note = (item) => { report.stats.warnings++; if (report.warnings.length < 250) report.warnings.push(item); };
  let data;
  try {
    data = source.trimStart().startsWith('<') ? xmlCard(source, note) : jsonCard(source, note);
  } catch (error) {
    if (error instanceof CardImportError) throw error;
    fail('invalid_card_source', '无法解析文件，请检查 JSON/XML 结构或角色卡格式。');
  }
  report.source = data.source;
  const text = (field, value) => {
    const result = plainText(value);
    if (result.markup) { report.stats.markup++; note({ code: 'DISPLAY_NOT_IMPORTED', field, detail: '内容里的展示标记（HTML、样式）未导入，只保留了文字。' }); }
    report.fields[field] = { sourceUnits: str(value).length };
    return result.text;
  };
  const name = trim(text('name', data.name), 100);
  if (!name) fail('invalid_card_source', '来源缺少作品名称。');
  const content = { promptTier: tier };
  const set = (key, value, limit) => { const clean = limit ? trim(value, limit) : value.trim(); if (clean) content[key] = clean; };
  set('identity', text('identity', data.identity));
  set('personality', text('personality', data.personality));
  set('scenario', text('scenario', data.scenario));
  set('authorNote', text('authorNote', data.authorNote), 1500);
  set('introduction', text('introduction', data.introduction || ''));
  set('prompt', text('prompt', data.prompt || ''));
  set('postHistoryInstruction', text('postHistoryInstruction', data.postHistoryInstruction || ''));
  set('outputRules', text('outputRules', data.outputRules || ''));
  set('plotRules', text('plotRules', data.plotRules || ''));
  set('opening', text('opening', data.opening || ''));
  if (data.characterName) content.characterName = trim(data.characterName, 100);
  if (data.cardType === 'multi' && data.protagonists?.length) {
    content.cardType = 'multi';
    content.protagonists = data.protagonists.map((role) => ({ name: trim(role.name, 100), persona: text('protagonists', role.persona), ...(role.age ? { age: role.age } : {}) }));
  }
  if (data.age) content.age = data.age;
  if (content.opening && data.alternates.length) {
    const lines = [content.opening, ...data.alternates.map((value) => text('alternate_greetings', value)).filter(Boolean)];
    const kept = lines.slice(0, STORY_LIMIT);
    for (const [index] of lines.slice(STORY_LIMIT).entries())
      { report.stats.dropped++; report.dropped.push({ code: 'STORY_LIMIT', field: 'alternate_greetings', detail: `开场白 ${STORY_LIMIT + index + 1} 超过作品的五个故事上限。` }); }
    if (kept.length > 1) {
      // 每个故事带着卡里的共用规则：第一个故事会回填根字段，不带就会把它们清空。
      const shared = Object.fromEntries(['outputRules', 'plotRules', 'postHistoryInstruction'].filter((key) => content[key]).map((key) => [key, content[key]]));
      content.stories = kept.map((opening, index) => ({ ...(index ? {} : { id: 'legacy' }), title: '世界线' + (index + 1), intro: '', opening, ...shared }));
      report.stories = `已生成 ${kept.length} 个故事，其余待补名称与简介`;
    }
  }
  report.stats.sourceBytes = Buffer.byteLength(source);
  return { work: { kind: 'character', name, content }, report };
}
