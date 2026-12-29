import { generate, parse, walk } from 'css-tree';
import { parseFragment } from 'parse5';
import { compileAuthorCss } from './xyuno-author-css.mjs';
import { stripCodeFence } from './presentation-runtime.mjs';

const limit = 262144;
function memoize(make, max) {
  const values = new Map();
  return (source = '', context = '') => {
    if (source.length > limit) return make(source.slice(0, limit), context);
    let contexts = values.get(source);
    if (contexts?.has(context)) return contexts.get(context);
    const result = make(source, context);
    if (!contexts) {
      if (values.size >= max) values.delete(values.keys().next().value);
      values.set(source, contexts = new Map());
    }
    if (contexts.size >= 3) contexts.delete(contexts.keys().next().value);
    contexts.set(context, result);
    return result;
  };
}
const ai = '.xyuno-message';
const user = ['[data-xyuno-role="user"]>.xyuno-prose', '.xyuno-prose[data-xyuno-role="user"]'];
// These are appearance slots on the conversation screen. Components without
// a matching control (e.g. Lumeow's branch/delete buttons) have no projection.
const lumeowText = new Map(Object.entries({
  '.lumeow-message-bubble': [ai], '.lumeow-message-bubble-user': user,
  '.lumeow-message-emphasize': ['.xyuno-emphasize'],
  '.lumeow-message-scenario': ['.xyuno-scene'], '.lumeow-message-narration': ['.xyuno-narration'],
  '.lumeow-message-charname': ['.xyuno-message-charname', '.xyuno-speaker'],
  '.markdown-body code': ['.xyuno-message-charname', '.xyuno-speaker'],
  '.markdown-body p': ['.xyuno-prose p'],
}));
const lumeowChrome = new Map(Object.entries({
  '.lumeow-header-wrapper': '#xyuno-header', '.lumeow-header-return': '#xyuno-back',
  '.lumeow-header-expand': '[data-xyuno-slot="avatar"]:is(button)',
  '.lumeow-header-light': '.xyuno-appearance-toggle', '.lumeow-header-light-dialog': '#xyuno-bg-panel',
  '.lumeow-chat-content-creator': '.xyuno-author-note', '.lumeow-chat-input': '#xyuno-input',
  '.lumeow-chat-send-btn': '#xyuno-send', '.lumeow-toolbox-btn': '#xyuno-tools',
  '.lumeow-message-btn-edit': '.xyuno-message-edit', '.lumeow-message-btn-regenerate': '.xyuno-message-regenerate',
  '.lumeow-model-select': '.xyuno-model-select', '.lumeow-select-model-dialog': '.xyuno-model-panel',
}));
const aliases = new Map(Object.entries({
  '.mufy_ai_message_bubble': [ai], 'pre.mufy_ai_message_bubble': [ai],
  '.mufy_user_message_bubble': user, 'pre.mufy_user_message_bubble': user,
  '.mufy_ai_message_bubble *': [ai+' *'], '.mufy_user_message_bubble *': user.map(s => s+' *'),
  '.chat_text_container': ['.xyuno-prose[data-xyuno-role="assistant"]'],
  '.chat_reply_bubble': [ai], '.chat_reply_dialogue_text': [ai],
  '.chat_reply_action_text': ['.xyuno-narration'], '.chat_reply_thought_text': ['.xyuno-emphasize'],
  '.chat_my_bubble': user, '.chat_text_container_me': user,
  '#chat_header': ['#xyuno-header'], '#chat_header_left_name': ['#xyuno-title'],
  '#chat_input_bar_container': ['#xyuno-composer .conversation-composer'],
  '#chat_input_bar_text_container': ['#xyuno-composer .composer-input-wrap'],
  '#chat_input_bar_text_input': ['#xyuno-input'], '#chat_input_bar_text_input::placeholder': ['#xyuno-input::placeholder'],
}));
const avatarTargets = new Map(['char','user'].map((side, i) => [
  generate(parse('div.rc-image:has(>img.rc-image-img'+(i ? '.ml-3' : '[class*="left-[-52px]"]')+')::after', {context:'selector'})), side,
]));
const chrome = /^(?:background(?:-[a-z-]+)?|border(?:-[a-z-]+)?|box-shadow|text-shadow|color|font-(?:family|weight)|letter-spacing|backdrop-filter|-webkit-backdrop-filter)$/;
const visual = /^(?:background(?:-[a-z-]+)?|-webkit-background-clip|-webkit-text-fill-color|color|border(?:-[a-z-]+)?|box-shadow|box-sizing|font(?:-[a-z-]+)?|text-(?:shadow|align)|line-height|letter-spacing|white-space|word-break|overflow-wrap|padding(?:-[a-z-]+)?|backdrop-filter|-webkit-backdrop-filter)$/;
const wrapped = raw => {
  const source = stripCodeFence(raw);
  if (!/^[^{]*<style(?:\s[^>]*|)>/i.test(source)) return source;
  const styles = parseFragment(source).childNodes.filter(n => n.tagName === 'style');
  return styles.map(n => n.childNodes.map(child => child.value || '').join('')).join('\n');
};

/** Only named, equivalent selectors gain a projection. Nothing is persisted. */
const prepare = memoize(source => {
  const empty = { css: source, frames: {} };
  if (!/(?:\.xyuno-import-(?:document|style)-\d+|\.lumeow-|\.markdown-body\b|mufy_(?:ai|user)_message_bubble|\.chat_(?:reply|my|text)_|#chat_(?:header|input_bar)|\.rc-image|\.cen-v3-status-root)/.test(source)) return empty;
  let ast;
  try { ast = parse(wrapped(source), { parseCustomProperty: true }); } catch { return empty; }
  const frameSides = new Set(), vars = new Map(), projected = [];
  walk(ast, { visit:'Rule', enter(rule, item, list) {
    if (rule.prelude?.type === 'Raw') {
      // One exporter split the class "d1" into HTML class tokens "d 1".
      // css-tree cannot represent its invalid selector except as Raw.
      const blue = /^\.cen-v3-status-root\s+details\.d\s+1\s*>\s*summary(:hover)?$/.exec(rule.prelude.value.trim());
      if (blue) rule.prelude = parse('.cen-v3-status-root details.d[class~="1"]>summary'+(blue[1] || ''), {context:'selectorList'});
      return;
    }
    if (!item || !list || rule.prelude?.type !== 'SelectorList') return;
    const declarations = rule.block.children.toArray().filter(d => d.type === 'Declaration');
    rule.prelude.children.forEach((sel, selectorItem, selectors) => {
      const key = generate(sel), side = avatarTargets.get(key);
      const sandboxOnly = () => projected.push(() => {
        selectors.remove(selectorItem);
        if (selectors.isEmpty) list.remove(item);
      });
      // Imported documents and extracted inline styles live only inside the
      // iframe. Keep them there without consuming the page's 400-rule budget.
      if (/^(?::where\(\.xyuno-import-document-\d+\)|\.xyuno-import-style-\d+)(?![\w-])/.test(key)) {
        sandboxOnly();
        return;
      }
      if (side && !this.atrule && declarations.some(d => d.property === 'background-image' && generate(d.value) === 'var(--'+side+'-frame-url)'))
        frameSides.add(side);
      if (key === ':root') {
        for (const d of declarations) if (!this.atrule && /^--(?:char|user)-frame-(?:size|left|top|url)$/.test(d.property)) vars.set(d.property,d.value);
        // Keep platform theme/layout variables private. These exporter
        // namespaces are used for their colors and fonts; URLs still undergo
        // the host compiler's independent resource checks.
        const local = declarations.filter(d => /^--(?:(?:dock|wg)-|Ms_)[\w-]+$/.test(d.property));
        if (local.length) list.insertData(parse('[data-xyuno-slot="skin"]{'+local.map(generate).join(';')+'}').children.first,item);
      }
      // Pre-v2 static snapshots may have saved the sanitizer's card scope.
      const unscoped = key.replace(/^(?:\.xyuno-card )+/, '');
      const hover = unscoped.match(/:(?:hover|active|focus|focus-visible)$|::placeholder$/)?.[0] || '';
      const base = hover ? unscoped.slice(0,-hover.length) : unscoped;
      const control = lumeowChrome.get(base);
      const foreign = control ? [control] : lumeowText.get(base);
      const targets = foreign ? foreign.map(target => target + hover) : aliases.get(unscoped);
      if (!targets) return;
      const allowed = control || unscoped.startsWith('#') ? chrome : visual;
      // Some skins hide the original glyph and draw a replacement with
      // ::after. The replacement isn't mapped, so keep the native icon.
      const props = declarations.filter(d => allowed.test(d.property) &&
        !(control && d.property === 'color' && generate(d.value).toLowerCase() === 'transparent'));
      if (props.length) list.insertData(parse(targets.join(',')+'{'+props.map(generate).join(';')+'}').children.first,item);
      if (foreign) sandboxOnly();
    });
  }});
  const frames = {};
  for (const side of frameSides) {
    const get = key => vars.get('--'+side+'-frame-'+key)?.children?.first;
    const sourceUrl = get('url');
    if (sourceUrl?.type !== 'Url') continue;
    let url;
    try { url = new URL(sourceUrl.value); } catch { continue; }
    if (url.protocol !== 'https:' || url.username || url.password) continue;
    const px = (key, fallback) => {
      const n = get(key);
      return n?.type === 'Dimension' && n.unit.toLowerCase() === 'px' && Number.isFinite(Number(n.value)) ? Number(n.value) : fallback;
    };
    // Coordinates in the source target the already offset foreign avatar.
    // Our wrapper starts at the avatar itself. Bound the decorative hit area.
    const origin = side === 'char' ? -52 : 12;
    frames[side] = { src: url.href, size: Math.max(20,Math.min(64,px('size',40))),
      left: Math.max(-12,Math.min(12,px('left',origin)-origin)), top: Math.max(-12,Math.min(12,px('top',-2))) };
  }
  const css = generate(ast);
  // The author's own classes can still match inside the isolated document.
  // Only native aliases go to the host compiler and its editor diagnostics.
  for (const remove of projected) remove();
  return { css, projectionCss: projected.length ? generate(ast) : css, frames };
}, 12);

export const compileDisplayCss = memoize((source, workId) => {
  const result = prepare(source);
  return compileAuthorCss(result.projectionCss ?? result.css, workId);
}, 12);
export function displayStyleSource(source) { return prepare(source || '').css; }
export function avatarFrame(source, side) { return prepare(source || '').frames[side]; }
