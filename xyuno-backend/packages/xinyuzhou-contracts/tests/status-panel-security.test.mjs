// Security cases for the status-panel (before/after) relaxations taken from V4:
// static SVG shapes, message/think/charname tags, unknown-wrapper unwrapping,
// SVG viewport attributes and the speaker-bubble selector. Every payload below
// must stay rejected or be neutralised; none of it may reach the rendered document.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'parse5';
import { parse as parseCss, walk, generate } from 'css-tree';
import { compileAuthorCss, inspectPresentation, renderPresentation } from '../runtime/role-presentation.mjs';

function elements(document) {
  const result = [];
  const pending = [parse(document)];
  while (pending.length) {
    const node = pending.pop();
    if (node.tagName) result.push(node);
    pending.push(...(node.childNodes ?? []), ...(node.content?.childNodes ?? []));
  }
  return result;
}
const card = document => elements(document).find(node => node.tagName === 'main' && node.attrs.some(a => a.name === 'data-card-root'));
function inside(node) {
  const result = [];
  const pending = [...(node.childNodes ?? [])];
  while (pending.length) {
    const item = pending.pop();
    if (item.tagName) result.push(item);
    pending.push(...(item.childNodes ?? []), ...(item.content?.childNodes ?? []));
  }
  return result;
}
const FORBIDDEN_TAGS = ['script', 'iframe', 'object', 'embed', 'foreignobject', 'use', 'image', 'animate', 'set', 'style', 'link', 'meta', 'base', 'form', 'math', 'a', 'img'];
function assertInert(document, { allow = [] } = {}) {
  const nodes = inside(card(document));
  for (const node of nodes) {
    const tag = node.tagName.toLowerCase();
    if (!allow.includes(tag)) assert.ok(!FORBIDDEN_TAGS.includes(tag), `forbidden <${tag}> reached the document`);
    for (const attr of node.attrs) {
      assert.ok(!/^on/i.test(attr.name), `event attribute ${attr.name}`);
      assert.ok(!/^(?:xlink:)?href$/i.test(attr.name) && attr.name !== 'src' && attr.name !== 'srcdoc', `resource attribute ${attr.name}`);
      assert.doesNotMatch(attr.value, /javascript:/i);
    }
  }
}
const hostPanel = (field, fragment) => ({ version: 2, [field]: fragment });
const sandboxPanel = (field, fragment) => ({ version: 2, runtime: 'isolated', [field]: fragment });

const rejectedInHostPanel = [
  ['script in svg', '<svg viewBox="0 0 8 8"><script>alert(1)</script></svg>'],
  ['event handler on svg', '<svg viewBox="0 0 8 8" onload="alert(1)"><path d="M0 0L8 8"></path></svg>'],
  ['event handler on shape', '<svg viewBox="0 0 8 8"><path d="M0 0L8 8" onclick="alert(1)"></path></svg>'],
  ['foreignObject with iframe', '<svg><foreignObject><iframe src="javascript:alert(1)"></iframe></foreignObject></svg>'],
  ['use with external reference', '<svg><use href="https://evil.example/x.svg#a"></use></svg>'],
  ['image with external href', '<svg><image href="https://evil.example/x.png"></image></svg>'],
  ['anchor with javascript href', '<svg><a xlink:href="javascript:alert(1)"><path d="M0 0"></path></a></svg>'],
  ['animate that rewrites href', '<svg><a><animate attributeName="href" values="javascript:alert(1)"></animate></a></svg>'],
  ['fill with url()', '<svg><path d="M0 0L8 8" fill="url(javascript:alert(1))"></path></svg>'],
  ['stroke with url()', '<svg><path d="M0 0L8 8" stroke="url(https://evil.example/x)"></path></svg>'],
  ['path data with a script payload', '<svg><path d="M0 0 alert(1)"></path></svg>'],
  ['numeric attribute with a payload', '<svg><rect width="1" height="2;alert(1)"></rect></svg>'],
  ['style element in svg', '<svg><style>@import url(https://evil.example/x.css)</style></svg>'],
  ['svg style attribute loading a resource', '<svg><path d="M0 0" style="fill:url(https://evil.example/x)"></path></svg>'],
  ['math namespace', '<math><mi xlink:href="javascript:alert(1)">x</mi></math>'],
  ['noscript breakout', '<noscript><p title="</noscript><img src=x onerror=alert(1)>"></p></noscript>'],
  ['iframe', '<iframe src="https://evil.example"></iframe>'],
  ['object', '<object data="https://evil.example/x"></object>'],
  ['embed', '<embed src="https://evil.example/x">'],
  ['form', '<form action="https://evil.example"><input name="x"></form>'],
  ['meta refresh', '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">'],
  ['base', '<base href="https://evil.example/">'],
  ['stylesheet link', '<link rel="stylesheet" href="https://evil.example/x.css">'],
  ['template', '<template><script>alert(1)</script></template>'],
  ['anchor with javascript href', '<a href="javascript:alert(1)">x</a>'],
  ['unknown wrapper with an event handler', '<custom-wrap onclick="alert(1)">x</custom-wrap>'],
  ['message with an event handler', '<message who="甲" onclick="alert(1)">x</message>'],
  ['think with an event handler', '<think label="想" onmouseover="alert(1)">x</think>'],
  ['charname with an event handler', '<charname onclick="alert(1)">甲</charname>'],
  ['svg with a namespaced attribute', '<svg xmlns:xlink="http://www.w3.org/1999/xlink"><path d="M0 0" xlink:href="javascript:alert(1)"></path></svg>'],
  ['svg xmlns pointing elsewhere', '<svg xmlns="https://evil.example/ns"><path d="M0 0"></path></svg>'],
  ['svg transform attribute', '<svg><path d="M0 0" transform="rotate(1)"></path></svg>'],
];
for (const field of ['before', 'after']) for (const [name, fragment] of rejectedInHostPanel)
  test(`host ${field} panel rejects: ${name}`, () => {
    const result = inspectPresentation(hostPanel(field, fragment));
    assert.equal(result.valid, false, JSON.stringify(result.diagnostics));
  });

test('host panels keep static SVG shapes and drop everything else around them', () => {
  const fragment = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" preserveAspectRatio="xMidYMid meet"><g fill="none"><path d="M0 0L8 8" stroke="#f00" stroke-width="2" stroke-linecap="round"></path><rect x="1" y="1" width="4" height="4" rx="1"></rect><circle cx="5" cy="5" r="2" fill="currentColor"></circle></g></svg>';
  const saved = inspectPresentation(hostPanel('before', fragment));
  // preserveAspectRatio is outside the host allowlist and must be an error, not a silent pass.
  assert.equal(saved.valid, false);
  const plain = inspectPresentation(hostPanel('before', fragment.replace(' preserveAspectRatio="xMidYMid meet"', '')));
  assert.ok(plain.valid, JSON.stringify(plain.diagnostics));
  const { document } = renderPresentation({ presentation: plain.presentation });
  const shapes = inside(card(document)).filter(node => node.namespaceURI === 'http://www.w3.org/2000/svg').map(node => node.tagName);
  assert.deepEqual(shapes.sort(), ['circle', 'g', 'path', 'rect', 'svg']);
  assertInert(document, {});
  assert.match(plain.presentation.before, /viewBox="0 0 24 24"/);
});

test('host panels unwrap an unknown wrapper but never emit it', () => {
  const result = inspectPresentation(hostPanel('after', '<custom-wrap data-x="1">保留文字</custom-wrap>'));
  assert.ok(result.valid);
  assert.ok(result.diagnostics.some(d => d.code === 'html_tag_unwrapped'));
  assert.match(result.presentation.after, /保留文字/);
  assert.doesNotMatch(result.presentation.after, /custom-wrap/);
});

test('speaker, label and class values from a host panel stay inside attribute values', () => {
  const payload = '"><img src=x onerror=alert(1)><script>alert(1)</script>';
  const saved = inspectPresentation(hostPanel('before', `<message who='${payload.replace(/'/g, '')}' class="a">话</message><think label='${payload.replace(/'/g, '')}'>想</think>`));
  assert.ok(saved.valid, JSON.stringify(saved.diagnostics));
  const { document } = renderPresentation({ presentation: saved.presentation });
  assertInert(document);
  const bubble = inside(card(document)).find(node => node.attrs.some(a => a.name === 'class' && a.value.includes('xyuno-message-bubble')));
  assert.ok(bubble.attrs.find(a => a.name === 'data-who').value.length <= 80);
  assert.ok(inside(card(document)).some(node => node.tagName === 'summary'));
});

test('sandbox panels drop markup inside think/charname and keep only text', () => {
  const fragment = '<think label="想"><script>alert(1)</script><b onclick="x()">加粗</b><iframe src="https://evil.example"></iframe><img src="https://evil.example/x.png"></think><charname><u>甲</u></charname>';
  const saved = inspectPresentation(sandboxPanel('before', fragment));
  assert.ok(saved.valid, JSON.stringify(saved.diagnostics));
  assert.doesNotMatch(saved.presentation.before, /script|iframe|<img|<b|<u|onclick|evil/);
  assert.match(saved.presentation.before, /加粗/);
  assert.match(saved.presentation.before, /<summary>想<\/summary>/);
});

test('sandbox panels unwrap unknown HTML wrappers but discard dangerous unknown elements with their content', () => {
  const saved = inspectPresentation(sandboxPanel('after', '<custom-wrap>留下</custom-wrap><textarea>丢弃</textarea><noscript>丢弃2</noscript><xmp>丢弃3</xmp>'));
  assert.ok(saved.valid, JSON.stringify(saved.diagnostics));
  assert.match(saved.presentation.after, /留下/);
  assert.doesNotMatch(saved.presentation.after, /custom-wrap|丢弃/);
});

test('SVG viewport attributes are kept on the svg element only, and only as inert attributes', () => {
  const saved = inspectPresentation(sandboxPanel('showcase', '<svg viewBox="0 0 24 24" preserveAspectRatio="xMidYMid meet" onload="alert(1)" href="javascript:alert(1)"><path d="M0 0L8 8"></path></svg><div viewBox="0 0 1 1" preserveAspectRatio="none">x</div>'));
  assert.ok(saved.valid, JSON.stringify(saved.diagnostics));
  const html = saved.presentation.showcase;
  assert.match(html, /<svg[^>]* viewBox="0 0 24 24"/);
  assert.match(html, /<svg[^>]* preserveAspectRatio="xMidYMid meet"/);
  assert.doesNotMatch(html, /onload|javascript:/);
  // Not an svg element: the camelCase attributes are not allowed.
  assert.doesNotMatch(html, /<div[^>]*(?:viewBox|preserveAspectRatio)/);
  const again = inspectPresentation(saved.presentation);
  assert.equal(again.presentation.showcase, html);
});

test('a viewport value cannot break out of its attribute', () => {
  const saved = inspectPresentation(sandboxPanel('showcase', `<svg viewBox='0 0 1 1"><script>alert(1)</script>' preserveAspectRatio="x&quot;onload=&quot;alert(1)"></svg>`));
  assert.ok(!/<script/i.test(saved.presentation.showcase));
  const { document } = renderPresentation({ presentation: saved.presentation });
  assert.ok(!elements(document).some(node => node.attrs?.some(a => /^on/i.test(a.name))));
});

test('speaker bubble selectors stay confined to their bubble', () => {
  const selector = '.xyuno-message-bubble[data-who="玄微"]';
  const ok = compileAuthorCss(`${selector}{color:red}`, 'work');
  assert.ok(ok.cssA.includes('data-who'));
  assert.ok(ok.diagnostics.every(d => d.level !== 'error'));
  // data-who is allowed only on a bubble rule; elsewhere it stays rejected.
  for (const css of ['.xyuno-prose[data-who="a"]{color:red}', '#xyuno-input[data-who]{color:red}', '.xyuno-message[data-who="a"]{color:red}']) {
    const result = compileAuthorCss(css, 'work');
    assert.equal(result.cssA, '', css);
    assert.ok(result.diagnostics.some(d => d.code === 'css_selector'), css);
  }
  // Other attributes, event-ish attributes and a quote breakout stay rejected or contained.
  assert.equal(compileAuthorCss('.xyuno-message-bubble[onclick]{color:red}', 'work').cssA, '');
  assert.equal(compileAuthorCss('.xyuno-message-bubble[href^="javascript:"]{color:red}', 'work').cssA, '');
  // An escaped quote stays inside the attribute value; it cannot end the selector and start a second rule.
  const breakout = compileAuthorCss('.xyuno-message-bubble[data-who="a\\"]{color:red}/*"]{color:blue}', 'work');
  const rules = [];
  walk(parseCss(breakout.cssA), { visit: 'Rule', enter: rule => rules.push(rule) });
  assert.equal(rules.length, 1);
  assert.equal(generate(rules[0].block), '{color:blue}');
  const attributes = [];
  walk(rules[0].prelude, { visit: 'AttributeSelector', enter: node => { if (node.name.name === 'data-who') attributes.push(node.value.value); } });
  assert.equal(attributes.length, 2);
  assert.ok(attributes.every(value => value === 'a"]{color:red}/*'));
  // HTTPS resources never reach the page projection.
  assert.doesNotMatch(compileAuthorCss('.xyuno-message-bubble[data-who="a"]{background:url(https://evil.example/x)}', 'work').cssB, /evil\.example/);
});

test('a speaker portrait companion rule only hides the platform avatar and never loads a resource', () => {
  const result = compileAuthorCss('.xyuno-message-bubble[data-who="玄微"]::before{content:"";background:var(--xyuno-avatar)}', 'work');
  assert.match(result.cssA, /\.xyuno-default-avatar\{display:none!important;\}/);
  assert.doesNotMatch(result.cssA + result.cssB, /url\(/);
  const bare = compileAuthorCss('.xyuno-message-bubble[data-who="玄微"]{background:var(--xyuno-avatar)}', 'work');
  assert.doesNotMatch(bare.cssA, /xyuno-default-avatar/);
});

test('gradient text clipping is allowed, transparent text fill without it is dropped', () => {
  const clipped = compileAuthorCss('.xyuno-message{background-image:linear-gradient(red,blue);background-clip:text;-webkit-background-clip:text;-webkit-text-fill-color:transparent}', 'work');
  assert.match(clipped.cssA, /-webkit-text-fill-color:transparent/);
  const hidden = compileAuthorCss('.xyuno-message{-webkit-text-fill-color:transparent;color:red}', 'work');
  assert.doesNotMatch(hidden.cssA, /text-fill-color/);
  assert.ok(hidden.diagnostics.some(d => d.code === 'TEXT_FILL_UNSAFE'));
  assert.equal(compileAuthorCss('.xyuno-message{-webkit-background-clip:border-box}', 'work').cssA, '');
  assert.equal(compileAuthorCss('.xyuno-message{-moz-binding:url(https://evil.example/x.xml)}', 'work').cssA, '');
  assert.equal(compileAuthorCss('.xyuno-message{behavior:url(https://evil.example/x.htc)}', 'work').cssA, '');
  assert.doesNotMatch(compileAuthorCss('.xyuno-message{-webkit-text-fill-color:expression(alert(1))}', 'work').cssA, /expression/);
});
