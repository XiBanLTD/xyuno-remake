import { SaxesParser } from 'saxes';
import { RE2JS } from 're2js';
import { html, parseFragment, serialize } from 'parse5';

// XML is panel data. Author CSS, markup, regex replacements and script are
// never part of the model's XML example or the returned value tree.
const xmlLimit = 65536;
const reserved = new Set('state message mes narration scene scenario aside emphasize charname think os status stage variables template svg math iframe'.split(' '));
const isCustom = name => html.getTagID(name.toLowerCase()) === html.TAG_ID.UNKNOWN && !reserved.has(name.toLowerCase());
const escapeText = value => value.replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'})[c]);
const escapeAttr = value => escapeText(value).replace(/"/g, '&quot;');
const decodeCapture = value => value.replace(/&(amp|lt|gt|quot|apos);/g,
  (_, key) => ({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"})[key]);
const childElements = node => node.children.filter(item => typeof item !== 'string');
const reject = () => { throw new Error('invalid panel XML'); };

function parseXml(source, allowRules = false) {
  if (typeof source !== 'string' || source.length > xmlLimit) return null;
  const first = /<([^\s/<>!?]+)/u.exec(source)?.[1];
  if (!first || !isCustom(first)) return null;
  const root = {name:'',children:[]};
  const stack = [root];
  const parser = new SaxesParser({fragment:true});
  for (const event of ['doctype','processinginstruction','xmldecl','comment']) parser.on(event,reject);
  let nodes = 0;
  parser.on('opentag', ({name, attributes}) => {
    if (++nodes > 1024 || stack.length > 40 || name.length > 100 || /^(?:state|script|style|variables|iframe|object|embed|link|meta)$/i.test(name)) reject();
    if (stack.length === 1 && !isCustom(name)) reject();
    const attrs = Object.entries(attributes);
    if (attrs.length > 8 || attrs.some(([key,value]) => key.length > 100 || value.length > 256 ||
      /^(?:on|xmlns)|^(?:style|src|href|srcdoc)$/i.test(key))) reject();
    const node = {name, attrs, children:[]};
    stack.at(-1).children.push(node);
    stack.push(node);
  });
  const text = value => { stack.at(-1).children.push(value); };
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', () => {
    const node = stack.pop();
    if (childElements(node).length && node.children.some(item => typeof item === 'string' && item.trim())) reject();
  });
  try {
    parser.write(source).close();
    if (!childElements(root).length || !allowRules && root.children.some(item => typeof item === 'string' && item.trim())) return null;
    return root;
  } catch { return null; }
}

function serializeXml(root, positions) {
  const chunks = [];
  let at = 0;
  function append(chunk) { chunks.push(chunk); at += chunk.length; }
  function emit(node, parent) {
    if (typeof node === 'string') { append(escapeText(node)); return; }
    const start = at;
    append('<' + node.name + node.attrs.map(([key,value]) => ' ' + key + '="' + escapeAttr(value) + '"').join('') + '>');
    for (const item of node.children) emit(item,node);
    append('</' + node.name + '>');
    if (positions) positions.set(start,{node,parent,end:at});
  }
  for (const item of root.children) emit(item,root);
  return chunks.join('');
}

export function authoredXmlPanel(source) {
  const root = parseXml(source,true);
  if (!root) return null;
  const rules = root.children.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim()).join('\n');
  root.children = root.children.filter(item => typeof item !== 'string' || !item.trim());
  return {xml:serializeXml(root).trim(),rules};
}
// The source platform places an independent front panel before the greeting.
// A lone custom dialogue tag is ambiguous and stays in the original prose.
export function splitLeadingXmlPanel(source) {
  if (typeof source !== 'string') return null;
  const first = /^\s*<([^\s/<>!?]+)/u.exec(source)?.[1];
  if (!first || !isCustom(first)) return null;
  const parser = new SaxesParser({fragment:true});
  let depth = 0, roots = 0, end = 0, nested = false;
  const boundary = Symbol('opening boundary');
  const stop = () => { throw boundary; };
  parser.on('text', value => { if (!depth && value.trim()) stop(); });
  parser.on('opentag', ({name}) => {
    if (!depth && !isCustom(name)) stop();
    if (depth++) nested = true;
  });
  parser.on('closetag', () => { if (!--depth) { roots++; end = parser.position; } });
  for (const event of ['doctype','comment','xmldecl','processinginstruction']) parser.on(event,stop);
  try { parser.write(source.slice(0,xmlLimit+1)).close(); }
  catch (error) { if (error !== boundary && !end) return null; }
  if (!end || end > xmlLimit || (!nested && roots < 2)) return null;
  const before = source.slice(0,end).trim(), rest = source.slice(end);
  if (!/^(?:[^\S\n]*\r?\n[^\S\n]*\r?\n|\s*<(?:message|mes|narration|scenario|sce|emphasize)\b)/i.test(rest) || !rest.trim() || !xmlPanelRoots(before)) return null;
  return {before,opening:rest.trimStart()};
}
// Repeated frames and stream updates reference the same authored schema and
// last valid state. Bound the cache to a few panels per process/browser.
const trees = new Map();
function panelTree(source) {
  if (trees.has(source)) return trees.get(source);
  const root = parseXml(source);
  if (root) {
    if (trees.size >= 12) trees.delete(trees.keys().next().value);
    trees.set(source,root);
  }
  return root;
}
export function xmlPanelRoots(source) {
  const root = panelTree(source);
  return root && childElements(root).map(node => node.name);
}

function sameField(example, item) {
  return item && example.name === item.name && example.attrs.length === item.attrs.length &&
    example.attrs.every(([name,value]) => item.attrs.some(([k,v]) => k === name && v === value));
}
function sameShape(a, b) {
  if (!sameField(a,b)) return false;
  const left = childElements(a), right = childElements(b);
  return left.length === right.length && left.every((node,i) => sameShape(node,right[i]));
}
function fits(example, actual) {
  const expected = childElements(example), received = childElements(actual);
  if (!expected.length) return received.length === 0;
  if (actual.children.some(item => typeof item === 'string' && item.trim())) return false;
  let at = 0;
  for (let i = 0; i < expected.length;) {
    const field = expected[i];
    let end = i + 1;
    while (end < expected.length && sameShape(field,expected[end])) end++;
    // Multiple equal siblings declare a list. A single item/entry prototype
    // in a named container can also start a list empty.
    const repeating = end > i+1 || (expected.length === 1 && example.name && /^(?:item|entry|条目|记录项|项)$/iu.test(field.name));
    if (repeating) {
      while (sameField(field,received[at]) && fits(field,received[at])) at++;
    } else {
      if (!sameField(field,received[at]) || !fits(field,received[at++])) return false;
    }
    i = end;
  }
  return at === received.length;
}
export function reconcileXmlPanel(example, returned, limit = xmlLimit) {
  if (typeof returned !== 'string' || returned.length > limit) return null;
  const schema = panelTree(example), actual = panelTree(returned);
  return schema && actual && fits(schema,actual) ? serializeXml(actual).trim() : null;
}

const validTags = new Set('section article div span p b strong small em i h1 h2 h3 h4 h5 h6 header footer details summary dl dt dd ol ul li table tr th td tbody thead br hr img'.split(' '));
const cached = new Map();
const groupPlaceholder = /\$(?:\d{1,2}|&|<[^>]+>)/;
const maxRules = 12;

function compileRule(rule) {
  const {findRegex,replaceString} = rule || {};
  if (typeof findRegex !== 'string' || !findRegex || findRegex.length > 768 ||
      typeof replaceString !== 'string' || !replaceString.trim() || replaceString.length > 4096) throw Error('匹配式或替换模板超过限制或为空');
  const cacheKey = findRegex+'\u0000'+replaceString;
  if (cached.has(cacheKey)) return cached.get(cacheKey);
  let source = findRegex, flags = '';
  if (source.startsWith('/')) {
    const tail = source.lastIndexOf('/');
    if (!tail) throw Error('正则分隔符不完整');
    flags = source.slice(tail+1);
    source = source.slice(1,tail);
  }
  if (/[^gimsu]/.test(flags) || new Set(flags).size !== flags.length || !source) throw Error('不支持的匹配标志');
  let re;
  try {
    re = RE2JS.compile(RE2JS.translateRegExp(source),
      (flags.includes('i') ? RE2JS.CASE_INSENSITIVE : 0) | (flags.includes('s') ? RE2JS.DOTALL : 0) |
      (flags.includes('m') ? RE2JS.MULTILINE : 0));
  } catch { throw Error('正则语法超出安全线性匹配范围'); }
  if (re.programSize() > 512 || re.groupCount() > 16) throw Error('正则过于复杂');
  const namedPlaceholders = replaceString.replace(/\$<([a-zA-Z0-9_]+)>/g, '$$&lt;$1&gt;');
  const root = parseFragment(namedPlaceholders,{onParseError(){throw Error('替换模板含无效 HTML');}});
  const all = [...root.childNodes];
  let placeholders = 0;
  const marker = '\uEFFE';
  if (serialize(root).includes(marker)) throw Error('替换模板包含保留字符');
  while (all.length) {
    const n = all.pop();
    if (n.nodeName === '#text') {
      n.value = n.value.replace(/\$(\d{1,2}|&|<([a-zA-Z0-9_]+)>)/g, (_,key,named) => {
        if (++placeholders > 32 || (/^\d/.test(key) && +key > re.groupCount()) ||
            (named && !Object.hasOwn(re.namedGroups(),named))) throw Error('无效的捕获组占位符');
        return marker + (named ? re.namedGroups()[named] : key === '&' ? 0 : Number(key)) + marker;
      });
      continue;
    }
    if (!validTags.has(n.tagName) || n.attrs.some(a => groupPlaceholder.test(a.value) || !(
      /^(?:id|class|title|open|alt|role|aria-label)$/.test(a.name) ||
      n.tagName === 'img' && a.name === 'src' && /^https:\/\//i.test(a.value)))) throw Error('替换模板仅支持静态 HTML，捕获组须放在文字位置');
    all.push(...n.childNodes);
  }
  // Serialize once so placeholders in text can only contribute escaped text.
  const template = serialize(root);
  const compiled = {re,template,global: flags.includes('g') || !findRegex.startsWith('/')};
  if (cached.size >= 24) cached.delete(cached.keys().next().value);
  cached.set(cacheKey,compiled);
  return compiled;
}

export function xmlDisplayRules(rules, onProblem = () => {}) {
  if (!Array.isArray(rules)) { onProblem('展示正则必须是数组'); return []; }
  const accepted = [];
  if (rules.length > maxRules) onProblem('每张卡最多支持 '+maxRules+' 条展示正则');
  for (const [i,rule] of rules.slice(0,maxRules).entries()) {
    if (rule?.disabled || rule?.promptOnly || (Array.isArray(rule?.placement) && !rule.placement.includes(2))) continue;
    try { compileRule(rule); accepted.push({findRegex:rule.findRegex,replaceString:rule.replaceString}); }
    catch (error) { onProblem('第 '+(i+1)+' 条：'+error.message); }
  }
  return accepted;
}

export function renderXmlPanel(example, stored, rules = [], side = 'after') {
  const valid = reconcileXmlPanel(example,stored);
  if (!valid) return null;
  const root = panelTree(valid), positions = new Map();
  const xml = serializeXml(root,positions);
  const ends = new Map([...positions.values()].map(info => [info.end,info]));
  const wrap = side === 'after' ? '<state>' : '';
  const matches = new Map();
  let inserted = 0;
  // Only replace complete sibling fields. Unmatched fields are still shown
  // with their own names; captured model text never supplies HTML.
  for (const rule of xmlDisplayRules(rules)) {
    const {re,template,global} = compileRule(rule);
    const matcher = re.matcher(wrap + xml + (wrap ? '</state>' : ''));
    for (let i = 0; i < 128 && matcher.find(); i++) {
      const start = Math.max(0,matcher.start()-wrap.length), end = Math.min(xml.length,matcher.end()-wrap.length);
      const first = positions.get(start), last = ends.get(end);
      if (end > start && first && last && first.parent === last.parent && !matches.has(first.node)) {
        const replacement = template.replace(/\uEFFE(\d+)\uEFFE/g, (_,key) => {
          const value = matcher.group(Number(key)) || '';
          return escapeText(decodeCapture(value));
        });
        inserted += replacement.length;
        if (inserted > 131072) break;
        matches.set(first.node,{last:last.node,replacement});
      }
      if (!global) break;
    }
    if (inserted > 131072) break;
  }
  function render(parent) {
    const rows = childElements(parent);
    if (!rows.length) return escapeText(parent.children.join(''));
    const output = [];
    for (let i=0; i<rows.length; i++) {
      const node = rows[i], match = matches.get(node);
      if (match) { output.push(match.replacement); i = rows.indexOf(match.last,i); }
      else output.push('<div class="xyuno-xml-field"><strong>'+escapeText(node.name)+'</strong> '+render(node)+'</div>');
    }
    return output.join('');
  }
  return render(root);
}
