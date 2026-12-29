import { parseFragment } from 'parse5';
import { TAGS } from './opening-layout.mjs';
import { xmlPanelRoots, xmlDisplayRules } from './xml-panels.mjs';
import { prepareAuthorRealm } from './author-api.mjs';
import { filterLockedStyles, protectInlineStyle, protectOsControls } from './xyuno-author-css.mjs';
import { parse as parseCss, generate, walk } from 'css-tree';
import { messageSpeaker, modelFragment, renderNamedBlock, semanticClass, showsProtagonistAvatar } from './semantic-prose.mjs';
import { dynamicDeclarations, resolveDynamicStyle } from './status-bar-rules.mjs';

// Only this explicit mode permits author scripts. The caller MUST use an opaque
// sandbox (allow-scripts, never allow-same-origin). No platform credentials are
// placed in this document. Model reply markup always takes the scriptless path.
export const ISOLATED_HTML_LIMIT = 1024 * 1024;
export const ISOLATED_CSS_LIMIT = 256 * 1024;
export const ISOLATED_TOTAL_LIMIT = 2 * 1024 * 1024;
const IMAGE_HOSTS = ['img.heliar.top', 'pic1.imgdb.cn'];
const MEDIA_HOSTS = ['music.163.com', 'music.126.net'];
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];
const ASSET = /^asset_[a-f0-9-]{36}$/i;
const VOID = new Set(['br', 'hr', 'img', 'source', 'input', 'col']);
const DISCARD_REPLY = new Set(['script', 'style', 'template', 'input', 'button', 'audio', 'video', 'source',
  'iframe', 'object', 'embed', 'state', 'variables', 'os', 'textarea', 'noscript', 'noembed', 'noframes', 'xmp', 'plaintext']);
const ATTRS = new Set(('id class title lang dir role hidden style open colspan rowspan width height alt controls loop muted preload type value min max step disabled tabindex for speaker viewbox d fill stroke stroke-width stroke-linecap stroke-linejoin opacity transform x y x1 y1 x2 y2 cx cy r rx ry points offset stop-color stop-opacity preserveaspectratio xmlns').split(' '));

export const escapeMarkup = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const attr = (node, name) => node.attrs?.find(a => a.name === name)?.value;
const text = node => (node.childNodes || []).map(n => n.value || '').join('');
const hostMatches = (host, allowed) => host === allowed || (allowed === 'music.126.net' && host.endsWith('.music.126.net'));
function resource(value, kind, trusted = [], externalResources = false) {
  if (kind === 'image' && /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z\d+/=\s]+$/i.test(value)) return value;
  if (/^#[\w-]+$/.test(value)) return value;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || (!externalResources && url.port)) return '';
    const hosts = kind === 'media' ? MEDIA_HOSTS : kind === 'font' ? FONT_HOSTS : IMAGE_HOSTS;
    return externalResources || hosts.some(host => hostMatches(url.hostname, host)) || trusted.includes(url.origin) ? url.href : '';
  } catch { return ''; }
}

function authoredParts(source) {
  source = String(source || '');
  if (!source.includes('```')) return [source];
  const blocks = [];
  let end = 0, hasPoster = false;
  for (const match of source.matchAll(/^[ \t]*```(?:html|css)?[ \t]*\r?\n([\s\S]*?)^[ \t]*```[ \t]*\r?$/gmi)) {
    const loose = source.slice(end, match.index).trim();
    if (loose.startsWith('<')) blocks.push(loose);
    end = match.index + match[0].length;
    // Two editions of the same interactive poster share IDs and handlers.
    // Remove only the duplicate, not the other sections of the opening card.
    const poster = match[1].includes('censy_mag_v4_core') && /<[a-z][^<>]*\sid=["']censy_mag_v4_core["']/i.test(match[1]);
    if (!poster || !hasPoster) blocks.push(match[1]);
    if (poster) hasPoster = true;
  }
  if (!end) return [source.replace(/^\s*```(?:html|css)?\s*\n|\n```\s*$/gi, '')];
  const tail = source.slice(end).trim();
  if (tail.startsWith('<')) blocks.push(tail);
  return blocks;
}
export function stripCodeFence(source) {
  return authoredParts(source).join('\n');
}

// A complete HTML page pasted between fragments owns its body and universal
// rules, not those of its siblings. Only the opaque author document uses this.
function standaloneStyles(nodes, index, diagnostics, path) {
  const slot = `[data-xyuno-document="${index}"]`;
  const marker = parseCss(':where('+slot+')', { context:'selector' }).children.first;
  const pending = [...nodes];
  while (pending.length) {
    const node = pending.pop();
    if (node.tagName !== 'style') { for (const child of node.childNodes || []) pending.push(child); continue; }
    let ast;
    try { ast = parseCss(text(node), { onParseError: error => { throw error; } }); }
    catch {
      node.childNodes = [];
      diagnostics.push({ level:'warning', code:'presentation_css_recovery', path, message:'独立页面片段的样式无法完整解析，已跳过该样式块。' });
      continue;
    }
    walk(ast, { visit: 'Rule', enter(rule) {
      if (rule.prelude?.type !== 'SelectorList' || this.atrule?.name?.endsWith('keyframes')) return;
      for (const selector of rule.prelude.children) {
        const first = selector.children.first;
        if (first?.type === 'TypeSelector' && ['html','body'].includes(first.name.toLowerCase()) ||
            first?.type === 'PseudoClassSelector' && first.name === 'root') {
          selector.children.remove(selector.children.head);
          const space = selector.children.head;
          if (first.name === 'html' && space?.data.type === 'Combinator' &&
              space.next?.data.type === 'TypeSelector' && space.next.data.name === 'body') {
            selector.children.remove(space.next); selector.children.remove(space);
          }
        } else selector.children.prependData({ type: 'Combinator', name: ' ' });
        selector.children.prependData(marker);
      }
    } });
    node.childNodes = [{ nodeName: '#text', value: generate(ast) }];
  }
  return { tagName:'section', attrs:[{ name:'data-xyuno-document', value:String(index) }], childNodes:nodes };
}

// Older snapshots have already lost the HTML fences. Restore only this known
// complete component with its original sibling boundaries, never move a
// guessed range of unrelated author markup.
function scopedLegacyFeed(nodes, diagnostics, path) {
  const elements = nodes.map((node,i)=>({node,i})).filter(({node})=>node.tagName);
  const mid = elements.findIndex(({node})=>attr(node,'id') === 'weiboContainer');
  if (mid < 3 || mid + 2 >= elements.length) return nodes;
  const [style,header,trending,,footer,script] = elements.slice(mid-3,mid+3).map(e=>e.node);
  if (style.tagName !== 'style' || attr(header,'class') !== 'header' || attr(trending,'class') !== 'trending-topics' ||
      attr(footer,'class') !== 'footer' || script.tagName !== 'script' || !text(script).includes('trendingList')) return nodes;
  const start=elements[mid-3].i, end=elements[mid+2].i+1;
  return [...nodes.slice(0,start),standaloneStyles(nodes.slice(start,end),'feed',diagnostics,path),...nodes.slice(end)];
}

export function presentationImageUrl(url, externalResources = false) { return resource(url, 'image', [], externalResources); }

const sheets = [new Map(), new Map()];
export function runtimeCss(source, options = {}) {
  if (!source || options.inline || options.trusted?.length || options.path && options.path !== 'presentation.css' || source.length > ISOLATED_CSS_LIMIT)
    return compileRuntimeCss(source, options);
  const cache = sheets[Number(options.externalResources === true)];
  if (!cache.has(source)) {
    const diagnostics = [];
    const css = compileRuntimeCss(source, { ...options, diagnostics });
    if (cache.size >= 12) cache.delete(cache.keys().next().value);
    cache.set(source, {css, diagnostics});
  }
  const result = cache.get(source);
  for (const d of result.diagnostics) options.diagnostics?.push({...d});
  return result.css;
}

function compileRuntimeCss(source, { inline = false, trusted = [], diagnostics = [], path = 'presentation.css', externalResources = false } = {}) {
  let css = stripCodeFence(source);
  if (/<style\b/i.test(css)) css = [...css.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map(m => m[1]).join('\n');
  try {
    const ast = parseCss(css, { context: inline ? 'declarationList' : 'stylesheet', parseCustomProperty: true, onParseError: () => {
      diagnostics.push({ level: 'warning', code: 'presentation_css_recovery', path, message: '部分样式语法需要浏览器容错处理，建议检查粘贴内容。' });
    } });
    walk(ast, {
      visit: 'Atrule', enter(node, item, list) {
        if (!['media', 'supports', 'keyframes', '-webkit-keyframes', 'font-face', 'import', 'layer', 'container'].includes(node.name.toLowerCase())) list?.remove(item);
        else if (node.name.toLowerCase() === 'import') {
          const url = node.prelude && generate(node.prelude).match(/(?:url\()?['"]?(https:[^\s'";)]+)/)?.[1];
          if (!url || !resource(url, 'font', trusted, externalResources)) list?.remove(item);
        }
      },
    });
    // Saved imports used to concatenate independent <style> blocks verbatim.
    // Browsers ignore the later font imports after the first CSS rule.
    if (!inline && path === 'presentation.css' && /\.xyuno-import-(?:style|document)-\d+\b/.test(css)) {
      const imports = [];
      ast.children.forEach((rule, item, list) => {
        if (rule.type === 'Atrule' && rule.name.toLowerCase() === 'import') imports.push(list.remove(item));
      });
      for (const item of imports.reverse()) ast.children.prepend(item);
    }
    walk(ast, { visit: 'Declaration', enter(node, item, list) {
      if (/^(?:behavior|-moz-binding)$/i.test(node.property) || /expression\s*\(/i.test(generate(node.value))) { list?.remove(item); return; }
      let invalid = false;
      walk(node.value, child => {
        if (child.type === 'Url' && !resource(child.value, /src/i.test(node.property) ? 'font' : 'image', trusted, externalResources)) invalid = true;
      });
      if (invalid) list?.remove(item);
    } });
    // Viewport-height dimensions use a stable virtual viewport, avoiding iframe
    // auto-height -> vh -> auto-height feedback loops.
    const bounded = generate(ast).replace(/(-?[\d.]+)(?:d|s|l)?vh\b/gi, (_, n) => `calc(var(--xyuno-viewport-height, 640px)*${Number(n) / 100})`);
    const final = parseCss(bounded, { context: inline ? 'declarationList' : 'stylesheet', parseCustomProperty: true });
    const guard = block => {
      if ([...block.children].some(n => n.type === 'Declaration' && n.property === 'writing-mode' && /^vertical-/.test(generate(n.value)))) {
        block.children.forEach((n, item) => { if (n.type === 'Declaration' && ['max-height', 'max-inline-size', 'overflow'].includes(n.property)) block.children.remove(item); });
        block.children.appendList(parseCss('max-height:1200px!important;max-inline-size:1200px!important;overflow:auto!important', { context: 'declarationList' }).children);
      }
    };
    if (inline) guard(final);
    else walk(final, { visit: 'Rule', enter(node) { guard(node.block); } });
    return generate(final);
  } catch {
    diagnostics.push({ level: 'error', code: 'presentation_css_parse', path, message: '样式代码语法不完整，请检查括号和属性格式。' });
    return '';
  }
}

// Mixed replies contain loose prose between the card's existing HTML blocks.
// Keep inline emphasis with its sentence while turning blank lines into paragraphs.
const proseInline = new Set(['strong','em','b','i','u','s','small','code','mark','charname','emphasize','br']);
function replyParagraphs(roots) {
  const result = [];
  let run = [];
  const flush = () => {
    if (run.some(node => node.nodeName === '#text' && node.value.trim())) {
      if (run[0].nodeName === '#text') run[0].value = run[0].value.replace(/^\s*\n/, '');
      if (run.at(-1).nodeName === '#text') run.at(-1).value = run.at(-1).value.replace(/\n\s*$/, '');
      result.push({ tagName:'p', attrs:[], childNodes:run });
    } else for (const node of run) result.push(node);
    run = [];
  };
  for (const node of roots) {
    if (node.nodeName === '#text') {
      const parts = node.value.split(/\n(?:[ \t]*\n)+/);
      for (let i = 0; i < parts.length; i++) {
        if (i) flush();
        if (parts[i]) run.push({nodeName:'#text', value:parts[i]});
      }
    } else if (proseInline.has(node.tagName) || (node.tagName === 'span' && !attr(node,'class') && !attr(node,'style'))) run.push(node);
    else { flush(); result.push(node); }
  }
  flush();
  return result;
}

// Import strips executable handlers. Restore only known visual states at
// render time, never during validation or for authored interactive cards.
function importedVisuals(markup, css, trusted, externalResources) {
  const imported = css &&
    !/<script\b/i.test(markup) && /xyuno-import-document-\d+/.test(markup);
  if (!imported) return;
  const entrances = new Set();
  for (const match of css.matchAll(/:where\(\.(xyuno-import-document-\d+)\)[^{}]*?\[(data-rise|data-e)\]\.in\s*\{\s*opacity\s*:\s*1\b/g))
    entrances.add(match[1] + ':' + match[2]);
  return (node, tag, attrs) => {
    const lazyImage = tag === 'i' && /^(zjq|lvx)-ph$/.test(attr(node, 'class')) &&
      attr(node, 'style') == null && attr(node, 'data-src');
    if (!lazyImage && attr(node, 'data-rise') == null && attr(node, 'data-e') == null) return;
    let scope;
    for (let parent = node.parentNode; parent && !scope; parent = parent.parentNode) {
      if (parent.tagName === 'section') scope = attr(parent, 'class')?.match(/^xyuno-import-document-\d+$/)?.[0];
    }
    if (!scope) return;
    const addClass = name => {
      const existing = node.attrs.find(a => a.name === 'class');
      if (!existing) node.attrs.push({ name: 'class', value: name });
      else if (!existing.value.split(/\s+/).includes(name)) existing.value += ' ' + name;
    };
    for (const key of ['data-rise', 'data-e'])
      if (attr(node, key) != null && entrances.has(scope + ':' + key)) addClass('in');
    if (!lazyImage) return;
    const url = resource(lazyImage, 'image', trusted, externalResources);
    if (url.startsWith('https://') && !/["\\\s]/.test(url)) {
      attrs.push(`style="background-image:url(&quot;${escapeMarkup(url)}&quot;)"`);
      addClass('ok');
    }
  };
}

export function runtimeHtml(source, options = {}) {
  const { scripts = true, styles = true, nonce, assetUrls = {}, values, character, diagnostics = [], path = 'presentation', externalResources = false } = options;
  const { reply = false, protagonist } = options;
  // Lumeow wraps the showcase field in a labelled fence around its HTML fences.
  // Earlier imports retained the label and inner opener after removing the outer one.
  const markup = path === 'presentation.showcase' && typeof source === 'string'
    ? source.replace(/^\s*(?:```html[ \t]*\r?\n\s*)?小剧场[ \t]*\r?\n\s*(?=```html[ \t]*\r?\n\s*<)/i, '')
    : source;
  const parts = authoredParts(markup);
  const roots = parts.flatMap((part, index) => {
    const nodes = (reply ? modelFragment(part, false, !options.opening) : parseFragment(part)).childNodes;
    if (!reply && parts.length > 1 && /^\s*(?:<!doctype\s+html\b[^>]*>\s*)?<html\b/i.test(part)) {
      return [standaloneStyles(nodes, index, diagnostics, path)];
    }
    if (!reply && parts.length === 1 && part.includes('weiboContainer') && part.includes('trendingList'))
      return scopedLegacyFeed(nodes, diagnostics, path);
    return nodes;
  });
  const trusted = Object.values(assetUrls).flatMap(url => { try { return [new URL(url).origin]; } catch { return []; } });
  const restoreVisuals = !reply && styles && path === 'presentation.showcase'
    ? importedVisuals(markup, options.importedStyles, trusted, externalResources) : undefined;
  let count = 0;
  let stylesheets = 0;
  function islandScript(code) {
    if (reply || !scripts || path !== 'presentation.showcase' || code.length > 65536 ||
        !code.includes('censy-dynamic-island') || !(code.includes('cen-core-audio') || code.includes('parent.document'))) return '';
    if (!nonce) return `<template data-xyuno-session-widget="censy-dynamic-island">${escapeMarkup(code)}</template>`;
    options.onIsland?.(code);
    return `<script nonce="${escapeMarkup(nonce)}">Object.defineProperty(window,'parent',{value:window,configurable:false});\n${code.replace(/<\/script/gi, '<\\/script')}</script>`;
  }
  const reportStyle = (code, message) => diagnostics.push({level:'warning', code, message, path});
  const substitute = value => values ? value.replace(/\{\{\s*([\w]+)\s*\}\}/g, (_, key) => String(key === 'char' ? character || '—' : Object.hasOwn(values, key) && ['string','number','boolean'].includes(typeof values[key]) ? values[key] : '—')) : value;
  const visit = (nodes, depth = 0, textOnly = false) => nodes.map(node => {
    if (++count > 12000 || depth > 64) return '';
    if (node.nodeName === '#text') return escapeMarkup(options.literalStatusText ? node.value : substitute(node.value));
    if (node.nodeName === '#comment') return textOnly ? '' : `<!--${node.data.replace(/-->/g, '')}-->`;
    const tag = node.tagName?.toLowerCase();
    if ((reply || textOnly) && DISCARD_REPLY.has(tag)) return '';
    if (reply && !options.opening && tag === 'aside') return '';
    if (textOnly || (reply && !TAGS.has(tag) && tag !== 'charname' && tag !== 'think')) {
      if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return '';
      return visit(node.childNodes || [], depth + 1, true);
    }
    if (tag === 'charname' || tag === 'think') {
      if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return '';
      const body = visit(node.childNodes || [], depth + 1, !reply);
      return renderNamedBlock(tag, body, attr(node, 'label'));
    }
    if (tag === 'link') {
      if (reply || !styles || path !== 'presentation.showcase' || !externalResources ||
          attr(node, 'rel')?.toLowerCase() !== 'stylesheet' || stylesheets >= 4) return '';
      try {
        const url = new URL(attr(node, 'href'));
        if (url.protocol !== 'https:' || url.username || url.password) return '';
        stylesheets++;
        return `<link rel="stylesheet" href="${escapeMarkup(url.href)}" referrerpolicy="no-referrer">`;
      } catch { return ''; }
    }
    if (!TAGS.has(tag)) {
      const statusTemplate = path === 'presentation.before' || path === 'presentation.after';
      // Exported opening cards can wrap the entire document in <plot>.
      // Unwrap just that marker, never its attributes or the child filters.
      const plot = !reply && path === 'presentation.showcase' && tag === 'plot';
      return (statusTemplate || plot) && node.namespaceURI === 'http://www.w3.org/1999/xhtml' && !DISCARD_REPLY.has(tag)
        ? visit(node.childNodes || [], depth + 1) : '';
    }
    // Replies never inherit executable author capabilities. Historical safe
    // containers/classes and numeric variable bindings remain renderable.
    if (tag === 'script') {
      if (!scripts && !reply && (path === 'presentation.before' || path === 'presentation.after') &&
          !diagnostics.some(item => item.code === 'status_script_removed' && item.path === path))
        diagnostics.push({ level:'warning', code:'status_script_removed', path, message:'前后状态栏仅显示静态模板，作者脚本已移除。' });
      if (!scripts || attr(node, 'src')) return '';
      const code = text(node);
      const island = islandScript(code);
      if (island) return island;
      // Known Censy exporter bootstrap only: payload is mounted locally below.
      // Never emulate parent DOM or browser storage for arbitrary scripts.
      if (/cen_global_music_wrap|censy-music-orb|details\.censy-music-orb/.test(code) && /(?:window\.)?parent\.document/.test(code)) return '';
      if ((code.includes('censy-dynamic-island') && code.includes('parent.document') ||
           code.includes('CENSY_NAV_CAPSULE_V1') && code.includes('window.parent'))) {
        if (!diagnostics.some(d=>d.code==='parent_widget_unsupported')) diagnostics.push({ level:'warning', code:'parent_widget_unsupported', path,
          message:'此挂件依赖源平台的聊天页或浏览器存储，不能在隔离卡片中挂载；其他展示片段不受影响。' });
        return '';
      }
      return `<script${nonce ? ` nonce="${escapeMarkup(nonce)}"` : ''}>${code.replace(/http:\/\/music\.163\.com\//g, 'https://music.163.com/').replace(/<\/script/gi, '<\\/script')}</script>`;
    }
    if (tag === 'style') {
      if (!styles) return '';
      const css = runtimeCss(filterLockedStyles(text(node), reportStyle), { trusted, diagnostics, path, externalResources });
      return `<style>${(values ? protectOsControls(css) : css).replace(/</g, '\\3c ')}</style>`;
    }
    const widget = tag === 'template' && attr(node,'data-xyuno-session-widget');
    if (widget === 'censy-dynamic-island' || widget === 'registered-overlay') {
      const children=node.content?.childNodes || [];
      if (reply || path !== 'presentation.showcase' || children.some(child=>child.nodeName!=='#text')) return '';
      const source=children.map(child=>child.value).join('');
      if (!source || source.length>64*1024) return '';
      if (widget === 'censy-dynamic-island') return islandScript(source);
      // Preserve literal code as inert template text; variable substitution is for display HTML only.
      return `<template data-xyuno-session-widget="${widget}">${escapeMarkup(source)}</template>`;
    }
    if (tag === 'template' && attr(node, 'id') === 'censy-music-orb') {
      diagnostics.push({ level: 'warning', code: 'local_player', path, message: '播放器在独立窗口内运行，不挂载父页面，也不保存到账号存储。' });
      return `<div class="xyuno-player-stage">${visit(node.content?.childNodes || [], depth + 1)}</div>`;
    }
    const attrs = [];
    restoreVisuals?.(node, tag, attrs);
    const savingOpening = path === 'presentation.openingHtml' && !values;
    const classes = savingOpening ? '' : semanticClass(tag, reply && options.pureChat) +
      (tag === 'message' && options.openingChat ? ' chat xyuno-opening-dialogue' : '');
    if (classes) attrs.push(`class="${classes}"`);
    for (const a of node.attrs || []) {
      if (a.name === 'class' && classes) { attrs[0] = `class="${escapeMarkup([...new Set([...classes.split(' '), ...a.value.split(/\s+/).filter(Boolean)])].join(' '))}"`; continue; }
      // The public speaker hooks always reflect the same parsed name.
      if (tag === 'message' && ['who', 'speaker', 'data-who'].includes(a.name)) continue;
      if (a.name === 'preload' && ['audio','video'].includes(tag) || a.name === 'type' && tag === 'button') continue;
      // parse5 canonicalizes these names in the SVG namespace.
      const viewport = tag === 'svg' && node.namespaceURI === 'http://www.w3.org/2000/svg' &&
        (a.name === 'viewBox' || a.name === 'preserveAspectRatio');
      if (viewport || ATTRS.has(a.name) || /^aria-[\w-]+$/.test(a.name) || /^data-[\w-]+$/.test(a.name)) {
        if (a.name === 'style') {
          if (!styles) continue;
          const source = protectInlineStyle(attr(node,'class'), a.value, reportStyle);
          if (source) attrs.push(`style="${escapeMarkup(!values && dynamicDeclarations(source) ? source : runtimeCss(values ? resolveDynamicStyle(source, values) : source, { inline: true, trusted, diagnostics, path, externalResources }))}"`);
        }
        else if (a.name !== 'type' || tag !== 'input' || ['range','checkbox','radio','button'].includes(a.value)) attrs.push(`${a.name}="${escapeMarkup(substitute(a.value))}"`);
      }
      if ((a.name === 'href' || a.name === 'xlink:href') && /^#[\w-]+$/.test(a.value)) attrs.push(`href="${escapeMarkup(a.value)}"`);
      if (a.name === 'src' && ['img','audio','video','source'].includes(tag)) {
        // Authored正文 may reference an HTTPS image directly. Keep audio/video
        // and CSS resource rules unchanged; only <img src> gets this narrow
        // external-image exception.
        const url = resource(a.value, tag === 'img' ? 'image' : 'media', trusted, externalResources || tag === 'img');
        if (url) attrs.push(`src="${escapeMarkup(url)}"`);
        else if (tag === 'img' && !reply && !ASSET.test(attr(node,'data-asset-id') || '')) {
          // Do not echo rejected URLs (they may contain temporary signatures).
          const problem = !a.value.trim() ? 'missing' : !/^[a-z][\w+.-]*:|^\/\//i.test(a.value) ? 'unresolved' : 'blocked';
          if (!attr(node,'data-xyuno-image-issue')) attrs.push(`data-xyuno-image-issue="${problem}"`);
        } else diagnostics.push({ level: 'warning', code: 'resource_blocked', path, message: '部分外部资源不在允许的图片、音频或字体来源中。' });
      }
    }
    if (['img','audio','source'].includes(tag) && ASSET.test(attr(node, 'data-asset-id') || '')) {
      const url = assetUrls[attr(node, 'data-asset-id')];
      if (url && /^https?:\/\//.test(url)) attrs.push(`src="${escapeMarkup(url)}"`);
    }
    if (['audio','video'].includes(tag)) attrs.push('preload="none"');
    if (tag === 'img') {
      if (!reply && !attr(node,'data-asset-id') && !node.attrs?.some(a => a.name === 'src' || a.name === 'data-xyuno-image-issue')) attrs.push('data-xyuno-image-issue="missing"');
      attrs.push('referrerpolicy="no-referrer"');
      for (const [reason, message] of [['unresolved','图片地址是占位文字或相对路径，请替换为完整图片地址。'], ['missing','图片未填写地址。'], ['blocked','图片地址不符合资源规则，未发起请求。']]) {
        if (attrs.includes(`data-xyuno-image-issue="${reason}"`) && !diagnostics.some(d => d.path === path && d.code === 'image_'+reason)) {
          diagnostics.push({ level:'warning', code:'image_'+reason, path, message });
        }
      }
    }
    if (tag === 'button') attrs.push('type="button"');
    const speaker = messageSpeaker(node, options);
    if (speaker) attrs.push(`speaker="${escapeMarkup(speaker)}" data-who="${escapeMarkup(speaker)}"`);
    // Reinspection of saved author markup must not duplicate the speaker label.
    const hasSpeaker = node.childNodes?.some(child => child.tagName === 'span' && attr(child, 'class') === 'xyuno-speaker');
    const speakerLabel = speaker && !hasSpeaker && !savingOpening ? `<span class="xyuno-speaker">${escapeMarkup(speaker)}</span>` : '';
    let avatar = '';
    if (tag === 'message' && showsProtagonistAvatar(speaker, protagonist, options.multiCharacter)) {
      const url = resource(protagonist.url || '', 'image', trusted, true);
      avatar = `<span class="xyuno-default-avatar xyuno-pure-avatar" aria-hidden="true">${url ? `<img data-main-avatar="true" src="${escapeMarkup(url)}" alt="" referrerpolicy="no-referrer">` : escapeMarkup((protagonist.name || '角').slice(0, 1))}</span>`;
    }
    const name = node.tagName; // Preserve SVG camelCase (linearGradient etc.).
    return `<${name}${attrs.length ? ' ' + attrs.join(' ') : ''}>${VOID.has(tag) ? '' : avatar + speakerLabel + visit(tag === 'template' ? node.content?.childNodes || [] : node.childNodes || [], depth + 1) + `</${name}>`}`;
  }).join('');
  const html = visit(reply && !options.opening && roots.some(n => n.nodeName === '#text' && n.value.includes('\n')) ? replyParagraphs(roots) : roots);
  if (count > 12000) diagnostics.push({ level: 'error', code: 'presentation_node_limit', path, message: '展示结构不能超过 12000 个节点。' });
  return html;
}

export function supportsIsolatedTag(tag) {
  return TAGS.has(tag) || tag === 'charname' || tag === 'think' || tag === 'link';
}

export function inspectIsolatedPresentation(input) {
  const diagnostics = [], presentation = { version: 2, runtime: 'isolated', shell: input.shell || 'none', before: '', after: '', showcase: '', css: '' };
  const fields = ['before','after','showcase','css'];
  if (Object.hasOwn(input,'bodyCode')) fields.push('bodyCode');
  if (Object.hasOwn(input,'openingHtml')) fields.push('openingHtml');
  let total = 0;
  for (const key of Object.keys(input)) if (!['version','runtime','shell','xmlDisplayRules','lumeowDialogue',...fields].includes(key)) diagnostics.push({ level: 'error', code: 'presentation_field', path: `presentation.${key}`, message: `不支持展示字段 ${key}。` });
  if (input.lumeowDialogue === true) presentation.lumeowDialogue = true;
  else if (input.lumeowDialogue !== undefined && input.lumeowDialogue !== false)
    diagnostics.push({level:'error',code:'presentation_field_type',path:'presentation.lumeowDialogue',message:'开场对白标记必须是布尔值。'});
  if (input.version !== undefined && input.version !== 2 || !['none','panel'].includes(presentation.shell)) diagnostics.push({ level: 'error', code: 'presentation_version', path: 'presentation', message: '隔离展示需要版本 2 和有效的展示外壳。' });
  if (input.xmlDisplayRules !== undefined) {
    presentation.xmlDisplayRules = xmlDisplayRules(input.xmlDisplayRules, message => diagnostics.push({
      level:'error', code:'xml_display_rule', path:'presentation.xmlDisplayRules', message,
    }));
    total += JSON.stringify(presentation.xmlDisplayRules).length;
  }
  for (const field of fields) {
    const value = input[field] ?? '';
    if (typeof value !== 'string') { diagnostics.push({ level: 'error', code: 'presentation_field_type', path: `presentation.${field}`, message: '展示字段必须是文本。' }); continue; }
    total += value.length;
    const limit = field === 'css' ? ISOLATED_CSS_LIMIT : ISOLATED_HTML_LIMIT;
    if (value.length > limit) diagnostics.push({ level: 'error', code: 'presentation_field_limit', path: `presentation.${field}`, message: `此展示字段不能超过 ${limit} 个字符。` });
    if (field === 'css') {
      // Author CSS stays inside the opaque card iframe. Host styles still use
      // compileAuthorCss's separate, restricted projection. No content review.
      const permitted = filterLockedStyles(value.slice(0, limit), (code, message) =>
        diagnostics.push({ level: 'warning', code, message, path: 'presentation.css' }));
      runtimeCss(permitted, { diagnostics, externalResources: true });
      presentation[field] = permitted;
    } else if (['before','after'].includes(field) && xmlPanelRoots(value)) presentation[field] = value.trim();
    else presentation[field] = runtimeHtml(value.slice(0, limit), { diagnostics, scripts: field === 'showcase', path: `presentation.${field}`, externalResources: true });
    if (field === 'showcase' && /<plot(?=[\s/>])/i.test(value) && !presentation.showcase.trim())
      diagnostics.push({ level: 'error', code: 'presentation_empty_plot', path: 'presentation.showcase',
        message: '开场卡片过滤后没有可展示的内容，请检查 <plot> 内的 HTML，或清空此栏。' });
    if (presentation[field].length > limit) diagnostics.push({ level: 'error', code: 'presentation_normalized_field_limit', path: `presentation.${field}`, message: `转义后的展示内容超过 ${limit} 个字符，请缩短后保存。` });
  }
  if (total > ISOLATED_TOTAL_LIMIT) diagnostics.push({ level: 'error', code: 'presentation_total_limit', path: 'presentation', message: '展示代码合计不能超过 2 Mi 字符。' });
  if (fields.reduce((n, field) => n + (presentation[field]?.length || 0), 0) > ISOLATED_TOTAL_LIMIT) diagnostics.push({ level: 'error', code: 'presentation_normalized_total_limit', path: 'presentation', message: '转义后的展示代码合计超过 2 Mi 字符，请缩短后保存。' });
  const assetIds = [...new Set(Object.values(presentation).join('').match(/asset_[a-f0-9-]{36}/gi) || [])];
  return { valid: !diagnostics.some(d => d.level === 'error'), presentation, diagnostics, assetIds };
}


// Runs before author scripts in the opaque frame. This bridge only reports
// bounded geometry/reading/resource failure; it never asks the host to run code.
function frameBridge(channel, formal, parent) {
  const send = (type, data = {}) => parent.postMessage({ channel, type, ...data }, '*');
  const root = () => document.querySelector('[data-card-root]');
  let scheduled = false, paused = false, revision = 0, measureReason = '';
  const measure = () => {
    if (scheduled || paused) return;
    scheduled = true;
    // Mobile WebKit can suspend animation frames inside a visible iframe.
    // A toggle still needs one fresh measurement, including on collapse.
    const report = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      scheduled = false;
      const currentReason = measureReason;
      measureReason = '';
      if (root()) send('resize', { revision, height: Math.min(12000, Math.max(32, Math.ceil(Math.max(root().scrollHeight, root().getBoundingClientRect().height)))), ...(currentReason ? { reason: currentReason } : {}) });
    };
    const frame = requestAnimationFrame(report);
    const timer = setTimeout(() => {
      // A paused compositor can also leave ::details-content halfway through
      // its height transition. Measure the final open/closed state instead.
      document.documentElement.setAttribute('data-xyuno-stalled-layout', '');
      report();
    }, 100);
  };
  const requestMeasure = (reason = '') => {
    if (reason) measureReason = reason;
    measure();
  };
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (!formal && !navigator.userActivation?.hasBeenActive) return Promise.reject(new DOMException('请点击后播放', 'NotAllowedError'));
    for (const media of document.querySelectorAll('audio,video')) if (media !== this) media.pause();
    return play.call(this);
  };
  document.addEventListener('playing', () => send('media-playing'), true);
  addEventListener('pagehide', () => document.querySelectorAll('audio,video').forEach(m => m.pause()));
  document.addEventListener('visibilitychange', () => { if (document.hidden) document.querySelectorAll('audio,video').forEach(m => m.pause()); });
  document.addEventListener('error', e => {
    if (e.target instanceof HTMLImageElement && e.target.dataset.assetId) send('asset-error', { id: e.target.dataset.assetId });
    else if (e.target instanceof HTMLImageElement && e.target.currentSrc) {
      e.target.dataset.xyunoImageIssue = 'load_failed';
      if (!e.target.title) e.target.title = '图片未能加载，请检查外链或资源权限。';
    }
    if (e.target instanceof HTMLMediaElement) {
      let notice = document.getElementById('xyuno-media-notice');
      if (!notice) { notice = document.createElement('p'); notice.id = 'xyuno-media-notice'; notice.setAttribute('role', 'status'); root()?.append(notice); }
      notice.textContent = '音频暂时无法播放，请尝试其他曲目。';
      measure();
    }
  }, true);
  addEventListener('message', e => {
    if (e.source !== parent || e.data?.channel !== channel) return;
    if (e.data.type === 'pause-media') { document.querySelectorAll('audio,video').forEach(m => m.pause()); return; }
    if (e.data.type !== 'asset-url' || typeof e.data.id !== 'string' || typeof e.data.url !== 'string') return;
    for (const img of document.querySelectorAll('img[data-asset-id]')) if (img.dataset.assetId === e.data.id) img.src = e.data.url;
  });
  for (const type of ['pointerdown','touchmove','wheel','keydown']) document.addEventListener(type, event => {
    if (type === 'pointerdown' && !event.target?.closest?.('summary,button,input,textarea,select,a,[role="button"]')) return;
    if (type === 'keydown' && !['ArrowUp','PageUp','Home','Enter',' '].includes(event.key)) return;
    send('reading');
  }, { passive: true });
  document.addEventListener('DOMContentLoaded', () => {
    revision = Number(document.querySelector('meta[name="xyuno-layout-revision"]')?.content || 0);
    for (const [id, label] of [['cen_music_orb','打开音乐播放器'],['cen_panel_close','关闭音乐播放器'],['card_trigger_event','展开或收起开场卡片']]) {
      const element = document.getElementById(id);
      if (!element) continue;
      element.tabIndex = 0; element.setAttribute('role','button'); element.setAttribute('aria-label',label);
      element.addEventListener('keydown', e => {
        if (e.target !== element || !['Enter',' '].includes(e.key)) return;
        e.preventDefault();
        if (id === 'cen_music_orb') { element.dispatchEvent(new MouseEvent('mousedown',{bubbles:true})); element.dispatchEvent(new MouseEvent('mouseup',{bubbles:true})); }
        else element.click();
      });
    }
    new ResizeObserver(measure).observe(root());
    new MutationObserver(() => {
      if (root().getElementsByTagName('*').length > 12000) {
        paused = true;
        root().textContent = '展示内容过多，请精简代码后重试。';
        send('resize', { revision, height: 80 });
      } else measure();
    }).observe(root(), { subtree: true, childList: true });
    document.addEventListener('toggle', event => {
      requestMeasure(event.target?.matches?.('.xyuno-after-collapsed') ? 'after-toggle' : '');
    }, true);
    document.addEventListener('load', measure, true);
    document.fonts.ready.then(measure);
    measure();
  });
}

// Render-time inputs only: never persisted as author presentation fields.
export function presentationAssetVariables(assets = {}) {
  const declarations = [], origins = new Set();
  for (const [key, property] of [['cover', '--xyuno-cover'], ['avatar', '--xyuno-avatar'], ['playerAvatar', '--xyuno-player-avatar']]) {
    const value = assets?.[key];
    if (typeof value !== 'string' || !value) continue;
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password) continue;
      // CSS string escaping precedes the existing HTML attribute escaping.
      const quoted = url.href.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      declarations.push(`${property}:url("${quoted}")`);
      origins.add(url.origin);
    } catch { /* Missing or unresolved assets leave var(..., none) available. */ }
  }
  return { style: declarations.join(';'), origins: [...origins] };
}

// Serialized only into a recognized opening-card island. The host supplies
// the initial account/work snapshot; no author-selected storage key crosses realms.
function islandStorage(initial, channel) {
  const host = window.parent;
  function storage(seed, persist) {
    let values = new Map(seed);
    function commit(next) {
      const entries = [...next];
      if (new TextEncoder().encode(JSON.stringify(entries)).length > 65536)
        throw new DOMException('卡片存储超过 64 KB', 'QuotaExceededError');
      values = next;
      if (persist) host.postMessage({ channel, type: 'island-storage', entries }, '*');
    }
    return Object.freeze({
      get length() { return values.size; },
      key: i => [...values.keys()][i] ?? null,
      getItem: k => values.get(String(k)) ?? null,
      setItem: (k, v) => commit(new Map(values).set(String(k), String(v))),
      removeItem(k) { const next = new Map(values); if (next.delete(String(k))) commit(next); },
      clear: () => commit(new Map()),
    });
  }
  Object.defineProperty(window, 'localStorage', { value: storage(initial, true) });
  Object.defineProperty(window, 'sessionStorage', { value: storage([], false) });
  Object.defineProperty(document, 'cookie', { get: () => '', set() {} });
  document.addEventListener('DOMContentLoaded', () => {
    const island = document.getElementById('censy-dynamic-island');
    if (!island) return;
    const revision = Number(document.querySelector('meta[name="xyuno-layout-revision"]')?.content || 0);
    host.postMessage({ channel, type: 'island-mounted', revision }, '*');
    const audio = document.getElementById('cen-core-audio');
    const tracks = [...island.querySelectorAll('#cen-playlist-box .cen-song-item')];
    const next = island.querySelector('#btn-next');
    if (!audio || !tracks.length || !next) return;
    const key = 'xyuno:island-playback';
    let saved;
    try { saved = JSON.parse(localStorage.getItem(key)); } catch { /* Older card storage. */ }
    if (Number.isInteger(saved?.index) && saved.index >= 0 && saved.index < tracks.length) {
      // Next advances the author's selection without starting playback.
      for (let i = 0; i < tracks.length && !tracks[saved.index].classList.contains('playing-now'); i++) next.click();
      if (Number.isFinite(saved.time) && saved.time > 0) audio.currentTime = saved.time;
    }
    let last = '';
    function remember() {
      const index = tracks.findIndex(track => track.classList.contains('playing-now'));
      if (index < 0) return;
      const value = JSON.stringify({ index, time: Math.floor(audio.currentTime) });
      if (value === last) return;
      try { localStorage.setItem(key, value); last = value; } catch { /* Quota is shared with the author. */ }
    }
    for (const type of ['loadedmetadata', 'timeupdate', 'pause']) audio.addEventListener(type, remember);
  }, { once: true });
  document.addEventListener('click', event => {
    const button = event.target.closest?.('#censy-dynamic-island .btn-copy');
    if (button && event.isTrusted && navigator.userActivation?.isActive &&
        (button.dataset.xyunoCopy === '1' || button.getAttribute('onclick')?.trim() === 'window.parent.copy_Cmd_Censy(this)')) {
      button.removeAttribute('onclick');
      button.dataset.xyunoCopy = '1';
      const text = button.closest('.cen-cmd-details')?.querySelector('.cen-cmd-textarea');
      if (!text) return;
      text.focus({ preventScroll: true });
      text.select();
      if (document.execCommand('copy')) {
        const label = button.textContent;
        button.textContent = 'COPIED';
        setTimeout(() => { button.textContent = label; }, 1500);
      } else window.copy_Cmd_Censy?.(button);
    }
  }, true);
}
export function isolatedDocument({ body, islandSource = '', islandEntries = [], css, base, nonce, channel, assetUrls = {}, assets = {}, workId = 'preview', dark = false, externalResources = false }) {
  const origins = [...new Set(Object.values(assetUrls).flatMap(value => { try { const url = new URL(value); return /^https?:$/.test(url.protocol) ? [url.origin] : []; } catch { return []; } }))];
  const cardAssets = presentationAssetVariables(assets);
  const imageOrigins = [...new Set([...origins, ...cardAssets.origins])];
  const cardStyle = 'position:relative!important;display:flow-root!important;max-width:100%!important' + (cardAssets.style ? ';' + cardAssets.style : '');
  const token = /^[a-zA-Z0-9_-]{16,128}$/.test(nonce || '') ? nonce : '';
  // Without a caller-generated nonce this is a scriptless server preview.
  const audioHosts = new Set();
  for (const [, address] of islandSource.matchAll(/\burl\s*:\s*['"](https:\/\/[^'"\s]+)['"]/g)) {
    try {
      const url = new URL(address);
      if (!url.username && !url.password) audioHosts.add(url.origin);
    } catch { /* An invalid track does not grant a resource origin. */ }
    if (audioHosts.size === 8) break;
  }
  const requests = islandSource ? [...new Set([...audioHosts, ...imageOrigins].filter(origin => origin.startsWith('https://')))] : [];
  const csp = `default-src 'none'; script-src ${token ? `'nonce-${token}'` : "'none'"}; script-src-attr 'none'; style-src 'unsafe-inline' ${externalResources ? 'https:' : 'https://fonts.googleapis.com'}; img-src data: https:; font-src https:; media-src blob: data: ${externalResources ? 'https:' : 'https://music.163.com https://*.music.126.net ' + [...audioHosts, ...origins].join(' ')}; connect-src ${requests.join(' ') || "'none'"}; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; upgrade-insecure-requests`;
  const islandLayout = islandSource ? '#censy-dynamic-island{position:absolute!important;top:12px!important;left:50%!important;transform:translateX(-50%)!important;max-width:calc(100% - 8px)!important}body:has(#censy-dynamic-island) .xyuno-card{min-height:64px}body:has(#censy-dynamic-island.cen-expanded) .xyuno-card{min-height:560px}' : '';
  const guards = islandLayout + `.xyuno-player-stage{height:640px;max-width:100%;position:relative}#cen_global_music_wrap{position:absolute!important;height:640px!important}.xyuno-card{overflow:visible}html{overflow-x:hidden}audio{max-width:100%}@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}}`;
  // Imported timelines retain their initial opacity but can lose the script
  // that reveals each stage. Show their content on the first paint.
  const timeline = body.includes('cen-mag-wrapper-v11') ? '.xyuno-showcase .cen-mag-wrapper-v11 .cen-block :is(.cen-mag-desc-body,.cen-mag-en-sub,.cen-img-tag,.cen-pic-left,.cen-pic-right){opacity:1!important;transform:none!important}' : '';
  const storageScript = islandSource ? `(${islandStorage.toString()})(${JSON.stringify(islandEntries).replace(/</g, '\\u003c')},${JSON.stringify(channel)});` : '';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escapeMarkup(csp)}"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${base.replace(/</g, '\\3c ')}</style><style>${guards+timeline}</style>${token ? `<script nonce="${token}">((host)=>{${storageScript}(${prepareAuthorRealm.toString()})(window,${JSON.stringify(requests)});(${frameBridge.toString()})(${JSON.stringify(channel)},${externalResources === true},host);})(window.parent);</script>` : ''}</head><body><main class="xyuno-card" data-card-root data-xyuno-slot="skin" data-theme="${dark ? 'dark' : 'light'}" data-xyuno-work="${escapeMarkup(workId)}" style="${escapeMarkup(cardStyle)}">${body}</main><style id="xyuno-stylecode" data-xyuno-author>${css.replace(/</g, '\\3c ')}</style></body></html>`;
}
