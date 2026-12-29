import { html as htmlNames, parseFragment } from 'parse5';

const inert = new Set(['script','style','template','textarea','pre','code','noscript','svg','math','iframe']);
const heading = /^(?:[【〔\[(（]?\s*)(?:(?:[\p{L}\p{N}· /_-]{0,30})(?:更新规则|核心规则|行为规则|变动规则|记忆规则|面板规则|状态规则|状态栏规则|输出规则|输出规范|更新指令|面板指令)|(?:AI|模型)\s*(?:指令|规则)|(?:panel|state|memory|gameplay|update)\s+rules?)\s*(?:[】〕\])）]|[（(][^\n)）]{1,45}[)）])?\s*(?:[：:]\s*|$)/iu;
const subject = /(?:记忆|剧情|事件|关系|好感|状态|变量|场景|约定|承诺|归档|计数|面板|角色|\{\{[\w\p{L}]+\}\}|\b(?:state|memory|relationship|counter|event)\b)/iu;
const directive = /(?:必须|须要|应当|不得|禁止|严禁|不可|每(?:次|轮)|当.{1,90}(?:时|则)|达到|累积|累计|增加|累加|更新|记录|归档|重置|保留|追加|\b(?:must|never|when|each|retain|append)\b)/iu;
const code = /(?:<\/?[\p{L}:][\p{L}\d_.:-]*\s*\/?>|<\/?[\p{L}:][\p{L}\d_.:-]*\s+[\w:-]+\s*=|<!--|-->|\x60{3}|\$\{|=>|\/\*|\*\/|\b(?:https?:\/\/|function\s*[\w$]*\s*\(|(?:const|var|let)\s+[$\w]+\s*=|(?:window|document|console)\s*\.|(?:alert|fetch|setTimeout|eval)\s*\(|@(?:media|import|keyframes))|[{}])/iu;
const decoration = /(?:配色|美化|样式表?|排版|界面布局|面板展开|字体|播放器|按钮颜色|\b(?:css|stylesheet|viewport|padding|margin|border-radius|z-index)\b)/iu;
const interpolation = /\{\{\s*[\p{L}_][\p{L}\p{N}_]{0,63}\s*\}\}/gu;

function proseRule(line) {
  // The source card sometimes names a line break in its instructions.
  const text = line.replace(/用\s*<br\s*\/?\s*>\s*换行/gi,'换行').replace(/<br\s*\/?\s*>/gi,'换行符').trim();
  const probe = text.replace(interpolation,'变量');
  if (!text || text.length > 2000 || code.test(probe) || decoration.test(probe)) return '';
  for (const match of probe.matchAll(/<([a-z][a-z0-9:-]*)\s+[^<>]*>/gi)) {
    if (htmlNames.getTagID(match[1].toLowerCase()) !== htmlNames.TAG_ID.UNKNOWN) return '';
  }
  return text;
}

// This is an import-time projection of explicit author instructions. Ordinary
// comments (including decorative anchors) stay outside the model input.
export function lumeowPanelRules(html) {
  if (typeof html !== 'string' || html.length > 1024*1024 || !html.includes('<!--')) return [];
  const root = parseFragment(html);
  const pending = [...root.childNodes].reverse();
  const result = new Map();
  while (pending.length) {
    const node = pending.pop();
    if (inert.has(node.tagName)) continue;
    if (node.nodeName !== '#comment') {
      for (let i=(node.childNodes?.length||0)-1;i>=0;i--) pending.push(node.childNodes[i]);
      continue;
    }
    if (node.data.length > 16000) continue;
    const lines = node.data.trim().split(/\r?\n/);
    const first = lines[0].trim(), matched = heading.exec(first);
    if (decoration.test(first)) continue;
    // Unheaded comments must themselves be one explicit gameplay instruction.
    // Do not collect numbered prose following a generic implementation note.
    if (!matched && (lines.length!==1 || !subject.test(first) || !directive.test(first))) continue;
    if (matched) lines[0] = first.slice(matched[0].length);
    for (const line of lines) {
      const text = proseRule(line);
      if (!text || !/[\p{L}]/u.test(text) || !(subject.test(text) || directive.test(text))) continue;
      const key = text.replace(/^\s*(?:[-*]|\d+[.)、．])\s*/u,'').replace(/\s+/g,' ').trim();
      if (!result.has(key)) result.set(key,text);
    }
  }
  return [...result.values()];
}

// Only an explicit dialogue-format instruction and its directly adjoining
// message prohibition authorize this edit. Examples elsewhere are author text.
const dialogueFormat = /(?:当(?:角色|人物|角色人物)(?:说话|发言|对话)时|(?:角色)?(?:对白|台词|发言))\s*[，,:：]?\s*(?:必须|务必|一律|统一|只能)(?:使用|采用|用|按)\s*(?:以下|如下|这种|该)?\s*(?:格式)?\s*(?:进行)?(?:生成|输出|书写)?\s*[：:]?\s*/gu;
const legacyPair = /^<(div|span)\s+class\s*=\s*(["'])chat\2\s*>([^<>\r\n]{1,256})<\/\1\s*>[ \t]*[，,；;][ \t]*(?:禁止|不得|不允许|严禁)[ \t]*(?:以任何形式)?[ \t]*(?:输出和生成|生成和输出|输出或生成|生成或输出|输出|使用|生成)[ \t]*<message>[ \t]*(?:标签)?(?=[。！!；;，,）)】\]\r\n]|$)/iu;

export function adaptLumeowPrompt(text) {
  if (typeof text !== 'string' || !text.includes('<message>')) return {text,changes:[]};
  const changes = [], chunks = [];
  let offset = 0;
  for (const m of text.matchAll(dialogueFormat)) {
    // A quoted example or negated instruction is not a format requirement.
    const previous = text.slice(Math.max(0,m.index-160),m.index);
    if (!/(?:^|[\r\n。！？；;])\s*(?:[【\[$*#-]|\d+[.、]){0,5}\s*$/u.test(previous)) continue;
    const start = m.index + m[0].length;
    const pair = legacyPair.exec(text.slice(start,start+600));
    if (!pair) continue;
    const before = pair[0], after = '<message>'+pair[3]+'</message>';
    chunks.push(text.slice(offset,start),after);
    offset = start + before.length;
    changes.push({before,after});
  }
  return {text:changes.length ? chunks.join('')+text.slice(offset) : text,changes};
}
