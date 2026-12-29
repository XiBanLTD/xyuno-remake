// Rendered markup and shell CSS aligned with V4, except the host-coupled pieces listed in the design record
// (html/body overflow, hidden scrollbars, pure-chat avatar gutter, platform OS control guards).
import test from 'node:test';
import assert from 'node:assert/strict';
import { parse as parseCss, walk, generate } from 'css-tree';
import { renderProse } from '../runtime/semantic-prose.mjs';
import { inspectPresentation, renderPresentation } from '../runtime/role-presentation.mjs';

const render = (options = {}) => renderPresentation({ presentation: { version: 2 }, character: '陆时', ...options });
function rules(document) {
  const result = new Map();
  for (const [, css] of document.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
    walk(parseCss(css.replace(/\\3c /g, '<')), { visit: 'Rule', enter(rule) { result.set(generate(rule.prelude), generate(rule.block)); } });
  }
  return result;
}

test('speaker messages carry the bubble class and a data-who hook, escaped', () => {
  const html = renderProse('<message speaker="玄&quot;微">你好</message><narration>旁白</narration>', { semantic: true });
  assert.match(html, /class="xyuno-message xyuno-message-bubble" speaker="玄&quot;微" data-who="玄&quot;微"/);
  assert.match(html, /<div class="xyuno-narration xyuno-message-narration">/);
  const injected = renderProse('<message speaker=\'"><img src=x onerror=alert(1)>\'>x</message>', { semantic: true });
  assert.doesNotMatch(injected, /<img/);
});

test('a plain opening is one paragraph; markup in it is escaped, never interpreted', () => {
  assert.equal(renderProse('第一行\n第二行', { opening: true, semantic: true }), '<p>第一行<br>第二行</p>');
  assert.equal(renderProse('1 < 2 & 3', { opening: true, semantic: true }), '<p>1 &lt; 2 &amp; 3</p>');
  assert.equal(renderProse('', { opening: true, semantic: true }), '');
  const html = renderProse('<script>alert(1)</script><narration>安全</narration><os>内心</os>', { opening: true, semantic: true });
  assert.doesNotMatch(html, /script|alert|内心/);
  assert.match(html, /安全/);
});

test('the reply container tells an opening from a later reply', () => {
  const opening = render({ text: '你好', opening: true }).document;
  assert.match(opening, /class="xyuno-prose xyuno-opening xyuno-para" data-xyuno-role="assistant" data-xyuno-message-kind="opening"/);
  const reply = render({ text: '<narration>好</narration>', messageRole: 'assistant' }).document;
  assert.match(reply, /data-xyuno-message-kind="reply"/);
  assert.doesNotMatch(reply, /class="xyuno-prose xyuno-opening/);
  const user = render({ text: '嗨', messageRole: 'user' }).document;
  assert.match(user, /class="xyuno-prose" data-xyuno-role="user"/);
});

test('shell defaults have no specificity so author CSS wins, and the host keeps its scrolling', () => {
  for (const presentation of [{ version: 2 }, { version: 2, runtime: 'isolated' }]) {
    const found = rules(render({ presentation, text: '你好', opening: true }).document);
    assert.ok([...found.keys()].some(selector => selector.startsWith(':where(.xyuno-prose .xyuno-message:not(.xyuno-opening-dialogue))')));
    assert.ok(found.has(':where(.xyuno-prose p)'));
    assert.ok(found.has('.xyuno-state-bar'));
    // Admin previews use a fixed-height frame; clipping html/body would remove the only scroll path.
    assert.doesNotMatch(found.get('html,body') ?? '', /overflow:hidden/);
    assert.ok(![...found.keys()].some(selector => selector.includes('::-webkit-scrollbar')));
  }
});

test('author CSS beats the default message bubble regardless of selector weight', () => {
  const saved = inspectPresentation({ version: 2, runtime: 'isolated', css: '.xyuno-message{background:#123456}' });
  assert.ok(saved.valid);
  const { document } = renderPresentation({ presentation: saved.presentation, text: '<message speaker="甲">话</message>', messageRole: 'assistant' });
  assert.match(document, /background:#123456/);
});
