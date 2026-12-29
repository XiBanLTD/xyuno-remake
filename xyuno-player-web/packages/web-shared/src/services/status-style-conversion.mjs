import { parseFragment } from 'parse5';
import { parse, generate } from 'css-tree';
import { dynamicDeclarations, inspect, inspectOpening } from '../../../contracts/runtime/status-bar-rules.mjs';
import { ISOLATED_CSS_LIMIT, ISOLATED_HTML_LIMIT, runtimeCss, stripCodeFence } from '../../../contracts/runtime/presentation-runtime.mjs';

const strictCss = (value, context) => parse(value, { context, positions: true, parseCustomProperty: true,
  onParseError: error => { throw error; } });
const excerpt = value => String(value).replace(/\s+/g, ' ').trim().slice(0, 90);

export function proposeOpeningAliases(source, css) {
  const failed = problem => ({ ready: false, html: source, css, addedCss: '', problems: [problem] });
  if (source.length > ISOLATED_HTML_LIMIT) return failed('开场白超出长度限制。');
  const aliases = new Map([['mes','message'], ['scenario','narration'], ['sce','narration']]);
  const root = parseFragment(source, { sourceCodeLocationInfo: true });
  const edits = [];
  for (const node of root.childNodes) {
    const name = aliases.get(node.tagName);
    if (!name) continue;
    const loc = node.sourceCodeLocation;
    if (!loc.startTag || !loc.endTag || node.attrs.length || node.childNodes.some(n => n.nodeName !== '#text'))
      return failed('第 ' + loc.startLine + ' 行：带属性、嵌套或未闭合的 <' + node.tagName + '> 需手工处理。');
    edits.push([loc.startTag, '<' + name + '>'], [loc.endTag, '</' + name + '>']);
  }
  let html = '', offset = 0;
  for (const [loc, replacement] of edits) {
    html += source.slice(offset, loc.startOffset) + replacement; offset = loc.endOffset;
  }
  html += source.slice(offset);
  if (!edits.length || !inspectOpening(html).valid) {
    for (const node of root.childNodes) {
      const loc = node.sourceCodeLocation;
      if (node.nodeName === '#text' && node.value.trim()) {
        const leadingLines = node.value.match(/^\s*/)[0].split('\n').length - 1;
        return failed('第 ' + (loc.startLine + leadingLines) + ' 行有未配对标签或标签外的正文：' + excerpt(node.value));
      }
      if (node.tagName && !aliases.has(node.tagName) && !inspectOpening(source.slice(loc.startOffset, loc.endOffset)).valid)
        return failed('第 ' + loc.startLine + ' 行有不能直接转换的内容：' + excerpt(source.slice(loc.startOffset, loc.startTag.endOffset)));
    }
    return failed('原文不只包含可转换的旧式开场标签，请检查未配对标签。');
  }
  return { ready: true, html, css, addedCss: '', problems: [] };
}

// Never discard a declaration to make the proposal pass. Unsupported input
// stays editable in its original form; rendering and saving keep their own guards.
function checkedCss(text, inline = false) {
  const diagnostics = [];
  const css = generate(strictCss(text, inline ? 'declarationList' : 'stylesheet'));
  const approved = runtimeCss(text, { inline, externalResources: true, diagnostics });
  if (css !== approved || diagnostics.length) throw Error('包含无法等价移动的样式');
}

export function proposeStatusStyles(source, currentCss, field) {
  const edits = [], styles = [], inlineRules = [], problems = [];
  const failed = () => ({ ready: false, html: source, css: currentCss, addedCss: '', problems });
  if (source.length > ISOLATED_HTML_LIMIT || currentCss.length > ISOLATED_CSS_LIMIT || !['before','after'].includes(field)) {
    problems.push('状态栏或样式代码超过字段限制。'); return failed();
  }
  const root = parseFragment(source, { sourceCodeLocationInfo: true, onParseError(e) {
    if (problems.length < 10) problems.push('第 ' + e.startLine + ' 行 HTML 无法完整解析：' + excerpt(source.slice(e.startOffset)));
  } });
  const used = new Set([...source.matchAll(/\b(?:before|after)-\d+\b/g), ...currentCss.matchAll(/\b(?:before|after)-\d+\b/g)].map(m => m[0]));
  let serial = 0;
  const stack = [...root.childNodes].reverse();
  while (stack.length) {
    const node = stack.pop(), loc = node.sourceCodeLocation;
    if (!node.tagName || !loc?.startTag || node.tagName === 'variables') continue;
    const replace = (pos, text) => edits.push({ start: pos.startOffset, end: pos.endOffset, text });
    const inline = node.attrs.find(a => a.name === 'style');
    try {
      if (node.tagName === 'style') {
        if (!loc.endTag || node.attrs.length) throw Error('请单独处理带属性或未闭合的 <style>');
        const text = source.slice(loc.startTag.endOffset, loc.endTag.startOffset);
        checkedCss(text);
        styles.push(text); replace(loc, ''); continue;
      }
      if (inline && !dynamicDeclarations(inline.value)) {
        // A placeholder is not CSS syntax. Parse an equal-length numeric
        // stand-in and use the AST offsets to keep each original declaration.
        const masked = inline.value.replace(/\{\{\s*\w+\s*\}\}/g, token => '0'.repeat(token.length));
        const ds = strictCss(masked, 'declarationList');
        const bindings = [], statics = [], boundFamilies = new Set(), staticFamilies = new Set();
        for (const d of ds.children) {
          if (d.type !== 'Declaration') throw Error('style 中只能填写 CSS 属性');
          const part = inline.value.slice(d.loc.start.offset, d.loc.end.offset);
          const family = d.property.startsWith('--') ? d.property : d.property.split('-')[0].toLowerCase();
          if (part.includes('{{')) {
            if (!dynamicDeclarations(part)) throw Error('不能移动此变量绑定：' + excerpt(part));
            bindings.push(part); boundFamilies.add(family);
          } else { statics.push(part); staticFamilies.add(family); }
        }
        // Inline bindings win against stylesheet rules, regardless of source
        // order. Do not split overrides or shorthand/longhand pairs across them.
        if (bindings.length && (staticFamilies.has('all') || [...boundFamilies].some(name => staticFamilies.has(name))))
          throw Error('静态样式与动态绑定覆盖同一类属性，请手工拆分');
        const staticCss = statics.join(';');
        checkedCss(staticCss, true);
        if (node.attrs.some(a => a.name === 'data-bar-style')) throw Error('已有 data-bar-style，请保留原标记后手动合并样式');
        let marker;
        do { marker = field + '-' + (++serial); } while (used.has(marker));
        if (statics.length) inlineRules.push('.' + (field === 'before' ? 'xyuno-scene-bar' : 'xyuno-state-bar') +
          ' [data-bar-style="' + marker + '"]{' + staticCss + '}');
        replace(loc.attrs.style, [statics.length ? 'data-bar-style="' + marker + '"' : '',
          bindings.length ? 'style="' + bindings.join(';') + '"' : ''].filter(Boolean).join(' '));
      }
      // Check remaining placement issues on this element only, so the author
      // gets its real location without serializing or repairing their markup.
      const tag = source.slice(loc.startTag.startOffset, loc.startTag.endOffset);
      const pos = loc.attrs?.style;
      const bare = pos ? tag.slice(0, pos.startOffset - loc.startTag.startOffset) + tag.slice(pos.endOffset - loc.startTag.startOffset) : tag;
      if (!inspect(bare).valid) throw Error('该标签或属性需要手工处理');
    } catch (e) {
      if (problems.length < 10) problems.push('第 ' + loc.startLine + ' 行，' + excerpt(source.slice(loc.startOffset, loc.startTag.endOffset)) + '：' + e.message);
    }
    const children = node.content?.childNodes ?? node.childNodes;
    for (let i = (children?.length ?? 0) - 1; i >= 0; i--) stack.push(children[i]);
  }
  if (problems.length) return failed();
  let html = '', offset = 0;
  for (const edit of edits.sort((a,b) => a.start - b.start)) {
    html += source.slice(offset, edit.start) + edit.text;
    offset = edit.end;
  }
  html += source.slice(offset);
  if (!edits.length || !inspect(html).valid) {
    problems.push('没有可安全转换的样式；请检查原文。'); return failed();
  }
  const addedCss = [...styles, ...inlineRules].join('\n');
  // Older authors stored fenced code or <style> wrappers in the CSS field.
  // Append in the same format so runtimeCss does not silently skip the addition.
  let append = /<style\b/i.test(stripCodeFence(currentCss)) ? '<style>\n' + addedCss + '\n</style>' : addedCss;
  if (/```(?:html|css)?\s*\n[\s\S]*?```/i.test(currentCss)) append = '```css\n' + append + '\n```';
  const css = addedCss ? currentCss + (currentCss ? '\n' : '') + append : currentCss;
  if (css.length > ISOLATED_CSS_LIMIT || html.length > ISOLATED_HTML_LIMIT) {
    problems.push('转换后超出状态栏或样式代码的长度限制。'); return failed();
  }
  return { ready: true, html, css, addedCss, problems };
}
