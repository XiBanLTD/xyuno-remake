// Status bars (before/after) keep only static markup, as in V4: author scripts are removed when saving
// and are never emitted at render time, including for content saved before this rule. The showcase keeps
// its scripts (opaque sandbox) and is unaffected.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectPresentation, renderPresentation } from '../runtime/role-presentation.mjs';
const sandbox = fields => ({ version: 2, runtime: 'isolated', ...fields });
const BEFORE = '<div class="scene-bar"><span class="who">雨夜</span><script>document.title="before-script"</script><b>第三幕</b></div>';
const AFTER = '<section class="hud"><script>window.__after = 1</script><p class="hp">体力 {{hp}}</p></section>';
const variables = { hp: { label: '体力', type: 'number', default: 80, mutable: true } };
const scripts = html => [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(match => match[1]);

test('saving removes status-bar scripts, keeps the rest of the markup and reports a warning per field', () => {
  const result = inspectPresentation(sandbox({ before: BEFORE, after: AFTER, showcase: '<div id="show"></div>', css: '.hud{color:red}' }), variables);
  assert.equal(result.valid, true, JSON.stringify(result.diagnostics));
  const { before, after, showcase, css } = result.presentation;
  assert.doesNotMatch(before, /script|before-script/);
  assert.doesNotMatch(after, /script|__after/);
  assert.match(before, /<div class="scene-bar"><span class="who">雨夜<\/span><b>第三幕<\/b><\/div>/);
  assert.match(after, /<section class="hud"><p class="hp">体力 \{\{hp\}\}<\/p><\/section>/);
  assert.equal(showcase, '<div id="show"></div>');
  assert.equal(css, '.hud{color:red}');
  const removed = result.diagnostics.filter(item => item.code === 'status_script_removed');
  assert.deepEqual(removed.map(item => [item.level, item.path]).sort(), [['warning', 'presentation.after'], ['warning', 'presentation.before']]);
});

test('the warning is reported once per field even with several scripts, and a script-free bar reports nothing', () => {
  const twice = inspectPresentation(sandbox({ before: '<script>a()</script><i>x</i><script>b()</script>' }));
  assert.equal(twice.diagnostics.filter(item => item.code === 'status_script_removed').length, 1);
  assert.match(twice.presentation.before, /^<i>x<\/i>$/);
  const clean = inspectPresentation(sandbox({ before: '<i>x</i>', after: '<b>y</b>' }));
  assert.equal(clean.diagnostics.some(item => item.code === 'status_script_removed'), false);
  assert.equal(clean.presentation.before, '<i>x</i>');
});

test('external script sources and script-bearing wrappers are removed from status bars too', () => {
  const result = inspectPresentation(sandbox({ before: '<script src="https://evil.example/x.js"></script><div><script>x()</script><em>留</em></div>' }));
  assert.equal(result.valid, true);
  assert.equal(result.presentation.before, '<div><em>留</em></div>');
});

test('the showcase keeps its scripts', () => {
  const result = inspectPresentation(sandbox({ showcase: '<div id="a"></div><script>document.getElementById("a").textContent="ok"</script>' }));
  assert.equal(result.diagnostics.some(item => item.code === 'status_script_removed'), false);
  assert.match(result.presentation.showcase, /<script>document\.getElementById/);
});

test('saving is stable: inspecting the saved output again changes nothing and warns nothing', () => {
  const first = inspectPresentation(sandbox({ before: BEFORE, after: AFTER }), variables);
  const second = inspectPresentation(first.presentation, variables);
  assert.deepEqual(second.presentation, first.presentation);
  assert.equal(second.diagnostics.some(item => item.code === 'status_script_removed'), false);
});

test('rendering never executes status-bar scripts, for newly saved and for previously saved content', () => {
  const opened = renderPresentation({ presentation: sandbox({ before: BEFORE, after: AFTER, showcase: '<script>window.__show = 1</script><div id="show"></div>' }), variables, nonce: 'n0nce', character: '陆时', text: '<narration>正文</narration>' });
  const code = scripts(opened.document).filter(body => /before-script|__after/.test(body));
  assert.deepEqual(code, []);
  assert.match(opened.document, /雨夜/);
  assert.match(opened.document, /第三幕/);
  assert.match(opened.document, /体力 80/);
  assert.ok(scripts(opened.document).some(body => body.includes('window.__show')), 'showcase script still runs in the sandbox');
  // Content stored before this rule bypassed inspection when it was written; rendering re-inspects it.
  const legacy = { ...sandbox({}), before: BEFORE, after: AFTER };
  const rendered = renderPresentation({ presentation: legacy, variables, nonce: 'n0nce', character: '陆时', text: '正文' });
  assert.deepEqual(scripts(rendered.document).filter(body => /before-script|__after/.test(body)), []);
  assert.match(rendered.document, /体力 80/);
});

test('status bars of the same card render identically with and without the removed scripts', () => {
  const plain = renderPresentation({ presentation: sandbox({ before: BEFORE.replace(/<script>.*?<\/script>/, ''), after: AFTER.replace(/<script>.*?<\/script>/, '') }), variables, nonce: 'n0nce', character: '陆时', text: '正文' });
  const scripted = renderPresentation({ presentation: sandbox({ before: BEFORE, after: AFTER }), variables, nonce: 'n0nce', character: '陆时', text: '正文' });
  assert.equal(scripted.document, plain.document);
});
