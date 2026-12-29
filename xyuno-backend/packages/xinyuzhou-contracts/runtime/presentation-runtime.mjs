import { parseFragment } from 'parse5';
import { parse as parseCss, generate, walk } from 'css-tree';
import { dynamicDeclarations, resolveDynamicStyle } from './status-bar-rules.mjs';
import { messageSpeaker, renderNamedBlock, semanticClass } from './semantic-prose.mjs';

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
const TAGS = new Set(('div section article aside header footer main span p br hr strong em b i u s mark small del ins sub sup h1 h2 h3 h4 h5 h6 pre code blockquote q cite abbr time address ul ol li dl dt dd figure figcaption table caption colgroup col thead tbody tfoot tr td th details summary ruby rt rp bdi bdo a img audio video source button input label template style script message narration scene emphasize status svg g path rect circle ellipse line polyline polygon defs linearGradient radialGradient stop clipPath mask text tspan use title desc').toLowerCase().split(' '));
// Tags dropped together with their content when text is all that may remain.
const DISCARD_TEXT = new Set(['script', 'style', 'template', 'input', 'button', 'audio', 'video', 'source',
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

export function stripCodeFence(source) {
  // A document can contain examples in several fences; retain all blocks unless
  // they are alternate versions of the same exported poster (duplicate root).
  const blocks = [...String(source || '').matchAll(/```(?:html|css)?\s*\n([\s\S]*?)```/gi)].map(m => m[1]);
  if (!blocks.length) return String(source || '').replace(/^\s*```(?:html|css)?\s*\n|\n```\s*$/gi, '');
  const posters = blocks.filter(b => /id=["']censy_mag_v4_core["']/.test(b));
  return posters.length > 1 ? posters[0] : blocks.join('\n');
}

export function runtimeCss(source, { inline = false, trusted = [], diagnostics = [], path = 'presentation.css', externalResources = false } = {}) {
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

export function runtimeHtml(source, options = {}) {
  const { scripts = true, styles = true, nonce, assetUrls = {}, values, character, diagnostics = [], path = 'presentation', externalResources = false } = options;
  const roots = parseFragment(stripCodeFence(source)).childNodes;
  const trusted = Object.values(assetUrls).flatMap(url => { try { return [new URL(url).origin]; } catch { return []; } });
  let count = 0;
  const substitute = value => values ? value.replace(/\{\{\s*([\w]+)\s*\}\}/g, (_, key) => String(key === 'char' ? character || '—' : Object.hasOwn(values, key) && ['string','number','boolean'].includes(typeof values[key]) ? values[key] : '—')) : value;
  const visit = (nodes, depth = 0, textOnly = false) => nodes.map(node => {
    if (++count > 12000 || depth > 64) return '';
    if (node.nodeName === '#text') return escapeMarkup(substitute(node.value));
    if (node.nodeName === '#comment') return textOnly ? '' : `<!--${node.data.replace(/-->/g, '')}-->`;
    const tag = node.tagName?.toLowerCase();
    if (textOnly && DISCARD_TEXT.has(tag)) return '';
    // Inside a named block only the text survives; no markup of any kind.
    if (textOnly) return node.namespaceURI === 'http://www.w3.org/1999/xhtml' ? visit(node.childNodes || [], depth + 1, true) : '';
    if (tag === 'charname' || tag === 'think') {
      if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return '';
      return renderNamedBlock(tag, visit(node.childNodes || [], depth + 1, true), attr(node, 'label'));
    }
    if (!TAGS.has(tag)) {
      // Status panels keep the readable content of an unknown HTML wrapper; the wrapper itself is never emitted.
      const statusTemplate = path === 'presentation.before' || path === 'presentation.after';
      return statusTemplate && node.namespaceURI === 'http://www.w3.org/1999/xhtml' && !DISCARD_TEXT.has(tag)
        ? visit(node.childNodes || [], depth + 1) : '';
    }
    if (tag === 'script') {
      if (!scripts && (path === 'presentation.before' || path === 'presentation.after') &&
          !diagnostics.some(item => item.code === 'status_script_removed' && item.path === path))
        diagnostics.push({ level: 'warning', code: 'status_script_removed', path, message: '前后状态栏仅显示静态模板，作者脚本已移除。' });
      if (!scripts || attr(node, 'src')) return '';
      const code = text(node);
      // Known Censy exporter bootstrap only: payload is mounted locally below.
      // Never emulate parent DOM or browser storage for arbitrary scripts.
      if (/cen_global_music_wrap|censy-music-orb|details\.censy-music-orb/.test(code) && /(?:window\.)?parent\.document/.test(code)) return '';
      return `<script${nonce ? ` nonce="${escapeMarkup(nonce)}"` : ''}>${code.replace(/http:\/\/music\.163\.com\//g, 'https://music.163.com/').replace(/<\/script/gi, '<\\/script')}</script>`;
    }
    if (tag === 'style') return styles ? `<style>${runtimeCss(text(node), { trusted, diagnostics, path, externalResources }).replace(/</g, '\\3c ')}</style>` : '';
    if (tag === 'template' && attr(node, 'id') === 'censy-music-orb') {
      diagnostics.push({ level: 'warning', code: 'local_player', path, message: '播放器在独立窗口内运行，不挂载父页面，也不保存到账号存储。' });
      return `<div class="xyuno-player-stage">${visit(node.content?.childNodes || [], depth + 1)}</div>`;
    }
    const attrs = [];
    const classes = semanticClass(tag);
    if (classes) attrs.push(`class="${classes}"`);
    for (const a of node.attrs || []) {
      if (a.name === 'class' && classes) { attrs[0] = `class="${escapeMarkup([...new Set([...classes.split(' '), ...a.value.split(/\s+/).filter(Boolean)])].join(' '))}"`; continue; }
      // The public speaker hooks always reflect the same parsed name.
      if (tag === 'message' && ['who', 'speaker', 'data-who'].includes(a.name)) continue;
      if (a.name === 'preload' && ['audio','video'].includes(tag) || a.name === 'type' && tag === 'button') continue;
      // parse5 canonicalizes these two names in the SVG namespace, so the lowercase allowlist never matches them.
      const viewport = tag === 'svg' && node.namespaceURI === 'http://www.w3.org/2000/svg' &&
        (a.name === 'viewBox' || a.name === 'preserveAspectRatio');
      if (viewport || ATTRS.has(a.name) || /^aria-[\w-]+$/.test(a.name) || /^data-[\w-]+$/.test(a.name)) {
        if (a.name === 'style') { if (styles) attrs.push(`style="${escapeMarkup(!values && dynamicDeclarations(a.value) ? a.value : runtimeCss(values ? resolveDynamicStyle(a.value, values) : a.value, { inline: true, trusted, diagnostics, path, externalResources }))}"`); }
        else if (a.name !== 'type' || tag !== 'input' || ['range','checkbox','radio','button'].includes(a.value)) attrs.push(`${a.name}="${escapeMarkup(substitute(a.value))}"`);
      }
      if ((a.name === 'href' || a.name === 'xlink:href') && /^#[\w-]+$/.test(a.value)) attrs.push(`href="${escapeMarkup(a.value)}"`);
      if (a.name === 'src' && ['img','audio','video','source'].includes(tag)) {
        // Authored正文 may reference an HTTPS image directly. Keep audio/video
        // and CSS resource rules unchanged; only <img src> gets this narrow
        // external-image exception.
        const url = resource(a.value, tag === 'img' ? 'image' : 'media', trusted, externalResources || tag === 'img');
        if (url) attrs.push(`src="${escapeMarkup(url)}"`);
        else diagnostics.push({ level: 'warning', code: 'resource_blocked', path, message: '部分外部资源不在允许的图片、音频或字体来源中。' });
      }
    }
    if (['img','audio','source'].includes(tag) && ASSET.test(attr(node, 'data-asset-id') || '')) {
      const url = assetUrls[attr(node, 'data-asset-id')];
      if (url && /^https?:\/\//.test(url)) attrs.push(`src="${escapeMarkup(url)}"`);
    }
    if (['audio','video'].includes(tag)) attrs.push('preload="none"');
    if (tag === 'img') attrs.push('referrerpolicy="no-referrer"');
    if (tag === 'button') attrs.push('type="button"');
    const speaker = messageSpeaker(node, options);
    if (speaker) attrs.push(`speaker="${escapeMarkup(speaker)}" data-who="${escapeMarkup(speaker)}"`);
    // Reinspection of saved author markup must not duplicate the speaker label.
    const hasSpeaker = node.childNodes?.some(child => child.tagName === 'span' && attr(child, 'class') === 'xyuno-speaker');
    const speakerLabel = speaker && !hasSpeaker ? `<span class="xyuno-speaker">${escapeMarkup(speaker)}</span>` : '';
    const name = node.tagName; // Preserve SVG camelCase (linearGradient etc.).
    return `<${name}${attrs.length ? ' ' + attrs.join(' ') : ''}>${VOID.has(tag) ? '' : speakerLabel + visit(tag === 'template' ? node.content?.childNodes || [] : node.childNodes || [], depth + 1) + `</${name}>`}`;
  }).join('');
  const html = visit(roots);
  if (count > 12000) diagnostics.push({ level: 'error', code: 'presentation_node_limit', path, message: '展示结构不能超过 12000 个节点。' });
  return html;
}

export function inspectIsolatedPresentation(input) {
  const diagnostics = [], presentation = { version: 2, runtime: 'isolated', shell: input.shell || 'none', before: '', after: '', showcase: '', css: '' };
  let total = 0;
  for (const key of Object.keys(input)) if (!['version','runtime','shell','before','after','showcase','css'].includes(key)) diagnostics.push({ level: 'error', code: 'presentation_field', path: `presentation.${key}`, message: `不支持展示字段 ${key}。` });
  if (input.version !== undefined && input.version !== 2 || !['none','panel'].includes(presentation.shell)) diagnostics.push({ level: 'error', code: 'presentation_version', path: 'presentation', message: '隔离展示需要版本 2 和有效的展示外壳。' });
  for (const field of ['before','after','showcase','css']) {
    const value = input[field] ?? '';
    if (typeof value !== 'string') { diagnostics.push({ level: 'error', code: 'presentation_field_type', path: `presentation.${field}`, message: '展示字段必须是文本。' }); continue; }
    total += value.length;
    const limit = field === 'css' ? ISOLATED_CSS_LIMIT : ISOLATED_HTML_LIMIT;
    if (value.length > limit) diagnostics.push({ level: 'error', code: 'presentation_field_limit', path: `presentation.${field}`, message: `此展示字段不能超过 ${limit} 个字符。` });
    if (field === 'css') {
      // Author CSS stays inside the opaque card iframe. Host styles still use
      // compileAuthorCss's separate, restricted projection. No content review.
      runtimeCss(value.slice(0, limit), { diagnostics, externalResources: true });
      presentation[field] = value.slice(0, limit);
    } else presentation[field] = runtimeHtml(value.slice(0, limit), { diagnostics, scripts: field === 'showcase', path: `presentation.${field}`, externalResources: true });
    if (presentation[field].length > limit) diagnostics.push({ level: 'error', code: 'presentation_normalized_field_limit', path: `presentation.${field}`, message: `转义后的展示内容超过 ${limit} 个字符，请缩短后保存。` });
  }
  if (total > ISOLATED_TOTAL_LIMIT) diagnostics.push({ level: 'error', code: 'presentation_total_limit', path: 'presentation', message: '展示代码合计不能超过 2 Mi 字符。' });
  if (['before','after','showcase','css'].reduce((n, field) => n + presentation[field].length, 0) > ISOLATED_TOTAL_LIMIT) diagnostics.push({ level: 'error', code: 'presentation_normalized_total_limit', path: 'presentation', message: '转义后的展示代码合计超过 2 Mi 字符，请缩短后保存。' });
  const assetIds = [...new Set(Object.values(presentation).join('').match(/asset_[a-f0-9-]{36}/gi) || [])];
  return { valid: !diagnostics.some(d => d.level === 'error'), presentation, diagnostics, assetIds };
}


// Runs before author scripts in the opaque frame. This bridge only reports
// bounded geometry/reading/resource failure; it never asks the host to run code.
function frameBridge(channel, formal) {
  const send = (type, data = {}) => parent.postMessage({ channel, type, ...data }, '*');
  const root = () => document.querySelector('[data-card-root]');
  let scheduled = false, paused = false;
  const measure = () => {
    if (scheduled || paused) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      if (root()) send('resize', { height: Math.min(6000, Math.max(32, Math.ceil(Math.max(root().scrollHeight, root().getBoundingClientRect().height)))) });
    });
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
  for (const type of ['pointerdown','wheel','keydown']) document.addEventListener(type, () => send('reading'), { passive: true });
  document.addEventListener('DOMContentLoaded', () => {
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
        send('resize', { height: 80 });
      } else measure();
    }).observe(root(), { subtree: true, childList: true });
    document.addEventListener('toggle', measure, true);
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

export function isolatedDocument({ body, css, base, nonce, channel, assetUrls = {}, assets = {}, workId = 'preview', dark = false, externalResources = false }) {
  const origins = [...new Set(Object.values(assetUrls).flatMap(value => { try { const url = new URL(value); return /^https?:$/.test(url.protocol) ? [url.origin] : []; } catch { return []; } }))];
  const cardAssets = presentationAssetVariables(assets);
  const imageOrigins = [...new Set([...origins, ...cardAssets.origins])];
  const cardStyle = 'position:relative!important;display:flow-root!important;max-width:100%!important' + (cardAssets.style ? ';' + cardAssets.style : '');
  const token = /^[a-zA-Z0-9_-]{16,128}$/.test(nonce || '') ? nonce : '';
  // Without a caller-generated nonce this is a scriptless server preview.
  const csp = `default-src 'none'; script-src ${token ? `'nonce-${token}'` : "'none'"}; script-src-attr 'none'; style-src 'unsafe-inline' ${externalResources ? 'https:' : 'https://fonts.googleapis.com'}; img-src data: https:; font-src ${externalResources ? 'https:' : 'https://fonts.gstatic.com https://fonts.googleapis.com'}; media-src ${externalResources ? 'https:' : 'https://music.163.com https://*.music.126.net ' + origins.join(' ')}; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; upgrade-insecure-requests`;
  const guards = `.xyuno-player-stage{height:640px;max-width:100%;position:relative}#cen_global_music_wrap{position:absolute!important;height:640px!important}.xyuno-card{overflow:visible}html{overflow-x:hidden}audio{max-width:100%}@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}}`;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escapeMarkup(csp)}"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${base.replace(/</g, '\\3c ')}</style><style data-xyuno-author>${css.replace(/</g, '\\3c ')}</style><style>${guards}</style>${token ? `<script nonce="${token}">(${frameBridge.toString()})(${JSON.stringify(channel)},${externalResources === true});</script>` : ''}</head><body><main class="xyuno-card" data-card-root data-xyuno-slot="skin" data-theme="${dark ? 'dark' : 'light'}" data-xyuno-work="${escapeMarkup(workId)}" style="${escapeMarkup(cardStyle)}">${body}</main></body></html>`;
}
