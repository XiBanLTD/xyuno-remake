// Adapted from the V4 contract suite (xyuno-v2 8c08553, tests/xyuno-author-css.test.mjs); the sanitizer and CSS-scope guarantees are the same ones v1 enforces.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileAuthorCss, inspectPresentation } from '../runtime/role-presentation.mjs';
import { parse, walk, generate } from 'css-tree';

test('author CSS separates sandbox position freedom from bounded page declarations', () => {
  const { cssA, cssB, diagnostics } = compileAuthorCss('.xyuno-message{position:fixed;inset:0;z-index:99999;width:100vw;height:100vh;color:red}', 'work-a');
  assert.match(cssA, /position:fixed/);
  assert.match(cssA, /inset:0/);
  assert.doesNotMatch(cssB, /fixed|inset:|100vw|100vh/);
  assert.match(cssB, /z-index:5/);
  assert.match(cssB, /data-xyuno-work="work-a"/);
  assert.ok(diagnostics.length);
});

test('selector and value escapes cannot read content, invent text, load insecure resources or restore fixed positioning', () => {
  for (const source of [
    '#xyuno-input[value^="a"]{background:url(https://example.com)}',
    '.xyuno-prose:has(input){color:red}', 'body{color:red}',
    '.xyuno-prose:is([checked],body){color:red}',
    '.xyuno-prose::before{content:"账号异常"}',
    '.xyuno-prose{background:url(http://example.com)}',
    '.xyuno-prose{background:image-set("https://example.com" 1x)}',
    '.xyuno-prose{position:var(--mode);--xyuno-z-composer:0}',
    '@import "https://example.com";', '@keyframes spin{to{opacity:0}}',
  ]) {
    const result = compileAuthorCss(source, 'work');
    assert.equal(result.cssB, '', source);
    assert.ok(result.diagnostics.length, source);
  }
});

test('media/supports, HTTPS resources and root/slot selectors remain usable', () => {
  const result = compileAuthorCss('@media(max-width:480px){#xyuno-skin[data-theme="dark"] .xyuno-prose{color:red}} @supports(display:grid){.xyuno-card{background:url(https://example.com/image)}} .xyuno-message::before{content:"◆";pointer-events:none}', 'work');
  assert.ok(result.diagnostics.every(d => ['css_page_resource', 'css_page_controls'].includes(d.code)), JSON.stringify(result.diagnostics));
  assert.match(result.cssB, /data-xyuno-slot="skin"/);
  assert.match(result.cssA, /@supports/);
  assert.match(result.cssA, /https:\/\/example.com/);
  assert.doesNotMatch(result.cssB, /https:\/\/example.com/);
  walk(parse(result.cssB), { visit: 'Rule', enter(node) {
    for (const s of node.prelude.children) assert.ok(generate(s).startsWith('[data-xyuno-work="work"]'));
  } });
});

test('parser limits and work IDs stay bounded and cannot escape a style element', () => {
  const result = compileAuthorCss('.xyuno-message{color:red}'.repeat(405), '"><style>bad');
  assert.ok(result.diagnostics.some(d => d.code === 'css_rule_limit'));
  assert.doesNotMatch(result.cssB, /<style>/);
  assert.doesNotThrow(() => parse(result.cssB));
});

test('a speaker portrait replaces only its matching default avatar inside the frame', () => {
  const selector = '.xyuno-message-bubble[data-who="玄微"]';
  const result = compileAuthorCss(`@media(max-width:480px){${selector}::before{content:"";background:var(--xyuno-avatar)}}`, 'work');
  assert.ok(result.diagnostics.every(d => d.level !== 'error'));
  const media = parse(result.cssA).children.first;
  const rules = [...media.block.children];
  assert.equal(rules.length, 2);
  assert.ok(generate(rules[1]).includes(selector + ')>.xyuno-default-avatar'));
  assert.doesNotMatch(result.cssB, /\.xyuno-default-avatar/);
  assert.doesNotMatch(compileAuthorCss(selector + '::before{content:"";background:red}').cssA, /\.xyuno-default-avatar/);
  assert.equal(compileAuthorCss('#xyuno-input[data-who]{color:red}').cssA, '');
});

test('custom properties retain case and host layout variables cannot override platform geometry', () => {
  const result = compileAuthorCss('#xyuno-skin{--Tone:rgb(1,2,3);color:var(--Tone);--conversation-viewport-height:0px}', 'work');
  for (const css of [result.cssA, result.cssB]) {
    assert.match(css, /--Tone:rgb\(1,2,3\)/);
    assert.match(css, /color:var\(--Tone\)/);
    assert.doesNotMatch(css, /--tone:/);
  }
  assert.match(result.cssA, /--conversation-viewport-height:0px/);
  assert.doesNotMatch(result.cssB, /--conversation-viewport-height/);
  assert.ok(result.diagnostics.some(d => d.code === 'css_page_variable'));
});

test('warning saturation never suppresses a later save-blocking error', () => {
  const warnings = Array.from({ length: 110 }, (_, n) => `.xyuno-message{top:calc(${n}px + 1px)}`).join('');
  const css = warnings + '.xyuno-prose{position:fixed;inset:0}';
  // Isolated CSS is unrestricted within its own frame; host checks remain strict.
  for (const runtime of [undefined]) {
    const result = inspectPresentation({ version: 2, runtime, css });
    assert.equal(result.valid, false);
    assert.ok(result.diagnostics.some(d => d.code === 'css_page_overlay' && d.level === 'error'));
    assert.ok(result.diagnostics.length <= 100);
  }
});
