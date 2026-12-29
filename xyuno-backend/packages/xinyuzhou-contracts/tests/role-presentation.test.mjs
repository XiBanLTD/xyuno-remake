// Adapted from the V4 contract suite (xyuno-v2 8c08553, tests/role-presentation.test.mjs); the sanitizer and CSS-scope guarantees are the same ones v1 enforces.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'parse5';
import {
  hasPresentation,
  inspectPresentation,
  presentationInitialValues,
  renderPresentation,
  presentationAssetIds,
} from '../runtime/role-presentation.mjs';
import { characterCardCharacters } from '../runtime/work-budget.mjs';

const variables = {
  location: { type: 'string', default: '城门', label: '地点' },
  hp: { type: 'integer', default: 10, min: 0, max: 10 },
  alive: { type: 'boolean', default: false },
  empty: { type: 'string', default: '' },
  later: { type: 'string' },
};

function elements(document) {
  const result = [];
  const pending = [parse(document)];
  while (pending.length) {
    const node = pending.pop();
    if (node.tagName) result.push(node);
    pending.push(...(node.childNodes ?? []));
  }
  return result;
}

function textContent(node) {
  return node.nodeName === '#text' ? node.value : (node.childNodes ?? []).map(textContent).join('');
}

function classNode(document, name) {
  return elements(document).find((node) => node.attrs.some((attr) => attr.name === 'class' && attr.value.split(/\s+/).includes(name)));
}

function error(result, code) {
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((item) => item.level === 'error' && item.code === code), JSON.stringify(result.diagnostics));
}

test('presentation is optional, independently budgeted, and never consumes the model card budget', () => {
  assert.deepEqual(inspectPresentation(), {
    valid: true,
    presentation: { before: '', after: '', showcase: '', css: '' },
    diagnostics: [],
    assetIds: [],
  });
  assert.equal(hasPresentation(), false);
  assert.equal(hasPresentation({ before: ' \n' }), false);
  assert.equal(hasPresentation({ css: '.scene{color:red}' }), true);
  assert.equal(hasPresentation({ after: '<p>状态</p>' }), true);
  assert.equal(characterCardCharacters({ identity: '人物', before: '模型规则', presentation: { before: 'x'.repeat(12000) } }), 6);
  error(inspectPresentation(null), 'presentation_type');
  error(inspectPresentation('html'), 'presentation_type');
  error(inspectPresentation({ before: 1 }), 'presentation_field_type');
  error(inspectPresentation({ script: 'x' }), 'presentation_field');
});

test('versioned presentation keeps legacy shells and explicitly enables semantic prose', () => {
  const legacy = renderPresentation({ presentation: { before: '<p>场景</p>' }, text: '<message>你好</message>' });
  assert.match(legacy.document, /padding:14px 16px;border:1px solid/);
  assert.equal(elements(legacy.document).some((n) => n.attrs.some((a) => a.value === 'xyuno-message')), false);
  const modern = renderPresentation({ presentation: { version: 2, before: '<p>场景</p>' }, text: '<message>你好</message>' });
  assert.match(modern.document, /padding:0;border:0;border-radius:0;background:transparent/);
  assert.ok(classNode(modern.document, 'xyuno-message'));
  const panel = renderPresentation({ presentation: { version: 2, shell: 'panel' } });
  assert.match(panel.document, /padding:14px 16px;border:1px solid/);
  error(inspectPresentation({ version: 3 }), 'presentation_version');
  error(inspectPresentation({ shell: 'none' }), 'presentation_shell');
  error(inspectPresentation({ version: 2, shell: 'unsafe' }), 'presentation_shell');
});

test('platform assets and HTTPS body images render while unsafe image sources stay blocked', () => {
  const id = 'asset_22222222-2222-4222-8222-222222222222';
  const presentation = { version: 2, showcase: `<img data-asset-id="${id}" alt="馆员" width="320" height="400">` };
  const inspection = inspectPresentation(presentation);
  assert.equal(inspection.valid, true, JSON.stringify(inspection.diagnostics));
  assert.deepEqual(inspection.assetIds, [id]);
  assert.deepEqual(presentationAssetIds({ ...presentation, before: presentation.showcase }), [id]);
  assert.equal(inspection.presentation.showcase.includes('src='), false);
  const unavailable = renderPresentation({ presentation });
  assert.ok(classNode(unavailable.document, 'xyuno-image-unavailable'));
  const ready = renderPresentation({ presentation, assetUrls: { [id]: 'https://cdn.example.test/image.webp?x=1&signature=a' } });
  const img = elements(ready.document).find((n) => n.tagName === 'img');
  assert.ok(img);
  assert.equal(img.attrs.find((a) => a.name === 'src').value, 'https://cdn.example.test/image.webp?x=1&signature=a');
  assert.match(ready.document, /img-src https:/);
  for (const url of ['javascript:alert(1)', 'data:image/svg+xml,<svg>', 'https://user:pass@cdn.example.test/a', '//cdn.example.test/a'])
    assert.equal(elements(renderPresentation({ presentation, assetUrls: { [id]: url } }).document).some((n) => n.tagName === 'img'), false, url);
  for (const html of [`<img src="https://cdn.example.test/image.webp" data-asset-id="${id}">`, '<img data-asset-id="asset_demo">', `<img data-asset-id="${id}" onerror="alert(1)">`])
    assert.equal(inspectPresentation({ showcase: html }).valid, false, html);
  const external = { version: 2, showcase: '<p>正文<img src="https://cdn.example.test/body.webp" alt="场景图"></p>' };
  const inspectedExternal = inspectPresentation(external);
  assert.equal(inspectedExternal.valid, true, JSON.stringify(inspectedExternal.diagnostics));
  assert.match(inspectedExternal.presentation.showcase, /src="https:\/\/cdn\.example\.test\/body\.webp"/);
  assert.match(renderPresentation({ presentation: external }).document, /<img src="https:\/\/cdn\.example\.test\/body\.webp"/);
  for (const src of ['http://cdn.example.test/body.webp', 'javascript:alert(1)', 'data:image/svg+xml,<svg>', 'https://user:pass@cdn.example.test/body.webp', '//cdn.example.test/body.webp']) {
    const blocked = inspectPresentation({ showcase: `<img src="${src}" alt="危险">` });
    assert.equal(blocked.valid, false, src);
  }
});

test('material styles support bounded blur/stroke and gradient masks without broadening resource loading', () => {
  const source = { version: 2, css: '.xyuno-poster{mask-image:radial-gradient(#000 60%,transparent);-webkit-mask-image:linear-gradient(#000,transparent);object-fit:cover;backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(0px);-webkit-text-stroke:1px #123;writing-mode:vertical-rl;height:320px}' };
  const result = inspectPresentation(source);
  assert.equal(result.valid, true, JSON.stringify(result.diagnostics));
  assert.deepEqual(inspectPresentation(result.presentation), result, 'normalization must remain idempotent');
  for (const css of [
    '.x{mask-image:url(https://example.invalid/a)}', '.x{mask-image:var(--mask)}',
    '.x{mask-image:linear-gradient(#000,transparent),radial-gradient(#000,transparent)}',
    '.x{backdrop-filter:blur(25px)}', '.x{backdrop-filter:blur(1em)}', '.x{backdrop-filter:blur(calc(1px))}',
    '.x{backdrop-filter:brightness(1)}', '.x{-webkit-text-stroke:5px red}', '.x{-webkit-text-stroke:1em red}',
    '.x{-webkit-text-stroke:var(--stroke)}',
  ]) assert.equal(inspectPresentation({ css }).valid, false, css);
});

test('vertical children receive standalone finite guards while the measured root stays horizontal', () => {
  const rendered = renderPresentation({ presentation: {
    version: 2, before: '<div class="xyuno-vertical">竖排</div><div style="writing-mode:vertical-lr;height:300px">题签</div>',
    css: '.xyuno-vertical{writing-mode:vertical-rl;inline-size:100%}.xyuno-card{writing-mode:vertical-rl}',
  } });
  assert.equal(rendered.valid, true, JSON.stringify(rendered.diagnostics));
  assert.match(rendered.document, /:is\(\.xyuno-vertical\)\{max-height:1200px!important;max-inline-size:1200px!important;overflow:auto\}/);
  assert.match(rendered.document, /writing-mode:vertical-lr;height:300px;max-height:1200px!important/);
  assert.equal(classNode(rendered.document, 'xyuno-card').attrs.find((a) => a.name === 'style').value.includes('writing-mode:horizontal-tb!important'), true);
});

test('host palette values are parsed as colors and cannot inject CSS or HTML', () => {
  const good = renderPresentation({ presentation: { version: 2 }, colors: { ink: 'hsl(10 30% 40%)', accent: '#f12345' }, typography: 'serif' });
  assert.match(good.document, /--ink:hsl\(10 30% 40%\)/);
  assert.match(good.document, /--accent:#f12345/);
  assert.match(good.document, /Noto Serif CJK SC/);
  const hostile = renderPresentation({ colors: { ink: 'red;}body{background:url(https://bad.test)}', accent: '</style><script>alert(1)</script>' } });
  assert.doesNotMatch(hostile.document, /https:\/\/bad\.test|<script>/);
});

test('default values preserve zero, false and empty strings without inventing missing state', () => {
  assert.deepEqual(presentationInitialValues(variables), { location: '城门', hp: 10, alive: false, empty: '' });
  assert.deepEqual(presentationInitialValues({ zero: { type: 'integer', default: 0 } }), { zero: 0 });
  assert.deepEqual(presentationInitialValues(null), {});
  assert.deepEqual(presentationInitialValues({ bad: { default: { toString: 'x' } } }), {});
  const inherited = Object.create({ secret: { default: 'private' } });
  assert.deepEqual(presentationInitialValues(inherited), {});
});

test('safe HTML, inline CSS, scoped styles and static media queries remain usable', () => {
  const source = {
    before: '<section class="scene" data-card><h2>{{char}}</h2><p style="color: #72529b; padding: 8px">{{location}}</p></section>',
    after: '<details open><summary>状态</summary><table><tr><th scope="row">生命</th><td>{{hp}}</td></tr></table></details>',
    showcase: '<ol start="2"><li>经历</li></ol>',
    css: '.xyuno-card{--tone:#eee;background:var(--tone)}.scene{display:grid;gap:12px;background:linear-gradient(90deg,#fff,#eee)}.scene:hover{transform:translateY(-2px);transition:transform .2s ease}@media(max-width:600px){.scene{grid-template-columns:repeat(2,minmax(0,1fr))}}',
  };
  const inspected = inspectPresentation(source, variables);
  assert.equal(inspected.valid, true, JSON.stringify(inspected.diagnostics));
  assert.match(inspected.presentation.css, /\.xyuno-card \.scene\{/);
  assert.match(inspected.presentation.css, /@media \(max-width:600px\)/);
  assert.match(inspected.presentation.after, /<tbody>/);
  assert.deepEqual(inspectPresentation(inspected.presentation, variables), inspected);
  assert.match(source.before, /padding: 8px/); // Inspection does not mutate drafts.
});

test('M2 mixed status markup survives inspection, storage and both frame renderers', () => {
  const fragment = '<details class="cen-data-card"><summary>状态</summary>' +
    '<section><message class="author" who="凌虚">对白</message><custom-wrap>保留文字</custom-wrap>' +
    '<think label="推理">想法</think><charname>凌虚</charname>' +
    '<svg viewBox="0 0 8 8"><path d="M0 0L8 8" stroke="currentColor"></path></svg></section></details>';
  for (const runtime of [undefined, 'isolated']) for (const field of ['before', 'after']) {
    const input = { version: 2, ...(runtime && {runtime}), [field]: fragment };
    const saved = inspectPresentation(input);
    assert.ok(saved.valid, JSON.stringify(saved.diagnostics));
    const html = renderPresentation({presentation: saved.presentation}).document;
    assert.equal(classNode(html, 'cen-data-card').tagName, 'details');
    const bubble = classNode(html, 'xyuno-message-bubble');
    assert.ok(bubble.attrs.some(a => a.name === 'class' && a.value.split(' ').includes('author')));
    assert.ok(bubble.attrs.some(a => a.name === 'data-who' && a.value === '凌虚'));
    assert.equal(classNode(html, 'xyuno-message-charname').tagName, 'span');
    assert.equal(classNode(html, 'xyuno-think').childNodes[0].tagName, 'summary');
    assert.match(saved.presentation[field], /保留文字/);
    assert.doesNotMatch(saved.presentation[field], /<custom-wrap/);
    assert.ok(elements(html).some(n => n.tagName === 'path' && n.namespaceURI === 'http://www.w3.org/2000/svg'));
    assert.equal(inspectPresentation(saved.presentation).presentation[field], saved.presentation[field]);
  }
  assert.equal(inspectPresentation({ version: 2, showcase: fragment }).valid, false);
});

test('render orders showcase, scene, escaped prose and state in one scriptless document', () => {
  const result = renderPresentation({
    presentation: { showcase: '<p>人物卡</p>', before: '<p>{{char}}来到{{location}}</p>', after: '<p>{{hp}} / {{alive}} / {{empty}}</p>' },
    variables, character: '档案员', text: '旁白 **重点**\n继续。\n\n“这是对白。”',
  });
  assert.equal(result.valid, true);
  assert.deepEqual(result.diagnostics, []);
  const order = ['xyuno-showcase', 'xyuno-scene-bar', 'xyuno-prose', 'xyuno-state-bar'].map((name) => result.document.indexOf(`class="${name}`));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.equal(textContent(classNode(result.document, 'xyuno-scene-bar')), '档案员来到城门');
  assert.equal(textContent(classNode(result.document, 'xyuno-state-bar')), '10 / false / ');
  assert.match(result.document, /<strong>重点<\/strong>/);
  assert.match(result.document, /<p class="xyuno-dialogue">/);
  const csp = elements(result.document).find((node) => node.tagName === 'meta' && node.attrs.some((attr) => attr.name === 'http-equiv'));
  const policy = csp.attrs.find((attr) => attr.name === 'content').value;
  for (const directive of ["default-src 'none'", "script-src 'none'", "style-src 'unsafe-inline'", "form-action 'none'", "base-uri 'none'", "connect-src 'none'", "font-src 'none'"])
    assert.ok(policy.includes(directive));
  assert.equal(elements(result.document).some((node) => node.tagName === 'script'), false);
});

test('model text and variable values cannot create markup or recursively expand templates', () => {
  const payload = '</p><img src=https://example.invalid/x onerror=alert(1)><script>alert(1)</script>&"\'{{hp}}';
  const result = renderPresentation({
    presentation: { before: '<div>{{location}}</div>', after: '<strong>{{char}}</strong>' },
    variables, values: { location: payload }, character: payload, text: `**${payload}**\n\n${payload}`,
  });
  assert.equal(result.valid, true);
  assert.equal(textContent(classNode(result.document, 'xyuno-scene-bar')), payload);
  assert.equal(textContent(classNode(result.document, 'xyuno-state-bar')), payload);
  assert.ok(textContent(classNode(result.document, 'xyuno-prose')).includes(payload));
  assert.equal(elements(result.document).some((node) => ['script', 'img'].includes(node.tagName)), false);
});

test('placeholders are declared plain text keys with explicit missing-value diagnostics', () => {
  error(inspectPresentation({ before: '<p>{{unknown}}</p>' }, variables), 'template_unknown_variable');
  error(inspectPresentation({ before: '<p>{{constructor}}</p>' }, variables), 'template_unknown_variable');
  for (const value of ['{{hp + 1}}', '{{window.location}}', '{{hp', 'hp}}', '{{{hp}}}'])
    error(inspectPresentation({ before: `<p>${value}</p>` }, variables), 'template_syntax');
  for (const value of ['<p class="{{hp}}">值</p>', '<p title="&#123;&#123;hp&#125;&#125;">值</p>', '<p style="width:{{hp}}px">值</p>'])
    error(inspectPresentation({ before: value }, variables), 'template_attribute');
  error(inspectPresentation({ css: '.x{color:{{hp}}}' }, variables), 'template_css');
  const result = renderPresentation({ presentation: { after: '<p>{{hp}} {{later}} {{char}}</p>' }, variables, values: {} });
  assert.equal(result.valid, true);
  assert.equal(textContent(classNode(result.document, 'xyuno-state-bar')), '— — —');
  assert.equal(result.diagnostics.filter((item) => item.code === 'template_missing_value').length, 3);
});

test('forbidden HTML is rejected even when browsers silently discard source tags', () => {
  const payloads = [
    '<script>alert(1)</script>', '<ScRiPt src="https://example.invalid/x"></ScRiPt>',
    '<iframe srcdoc="<script>alert(1)</script>"></iframe>', '<object data="https://example.invalid/x"></object>',
    '<embed src="https://example.invalid/x">', '<form action="https://example.invalid/x"><input></form>',
    '<link rel="stylesheet" href="https://example.invalid/x">', '<meta http-equiv="refresh" content="0;url=https://example.invalid">',
    '<base href="https://example.invalid">', '<img src="http://example.invalid/x">', '<img src="javascript:alert(1)">', '<img src="data:image/svg+xml,<svg>">',
    '<audio src="https://example.invalid/x"></audio>', '<video poster="https://example.invalid/x"></video>',
    '<svg><a xlink:href="javascript:alert(1)">x</a></svg>', '<math><mtext><img src=x onerror=alert(1)></mtext></math>',
    '<template shadowrootmode="open"><script>alert(1)</script></template>',
    '<html><head></head><body>x</body></html>', '<!doctype html><p>x</p>',
    '<table><script>alert(1)</script><tr><td>text</td></tr></table>',
  ];
  for (const payload of payloads) {
    const result = renderPresentation({ presentation: { before: payload + '<p>保留安全正文</p>' } });
    assert.equal(result.valid, false, payload);
    assert.ok(result.diagnostics.some((item) => item.level === 'error'), payload);
    assert.ok(textContent(classNode(result.document, 'xyuno-scene-bar')).includes('保留安全正文'), payload);
    assert.equal(elements(result.document).some((node) => ['script', 'iframe', 'object', 'embed', 'form', 'input', 'img', 'link', 'audio', 'video', 'svg', 'math', 'template', 'base'].includes(node.tagName)), false, payload);
  }
});

test('events, navigation, resource attributes and duplicate attributes never survive', () => {
  for (const html of [
    '<div ONCLICK="alert(1)" onpointerenter="alert(1)">safe</div>',
    '<a href="javascript:alert(1)" target="_top" ping="https://example.invalid/x">safe</a>',
    '<a href="https://example.invalid/x" download>safe</a>',
    '<a href="&#106;avascript:alert(1)">safe</a>',
    '<div src="x" background="x" contenteditable autofocus>safe</div>',
    '<div title="safe" title="{{unknown}}">safe</div>',
  ]) {
    const result = renderPresentation({ presentation: { before: html } });
    assert.equal(result.valid, false, html);
    for (const node of elements(result.document)) {
      assert.equal(node.attrs.some((attr) => /^(?:on|href$|src$|ping$|target$|autofocus$|contenteditable$)/.test(attr.name)), false);
    }
  }
});

test('CSS resource loads, executable syntax and parser recovery are rejected with diagnostics', () => {
  for (const css of [
    '@import "https://example.invalid/x";', '@import url(https://example.invalid/x);',
    '@font-face{font-family:x;src:url(https://example.invalid/x)}',
    '.x{background:url(https://example.invalid/x)}', '.x{background:url(data:image/svg+xml,x)}',
    '.x{background-image:image-set("https://example.invalid/x" 1x)}',
    '.x{cursor:url(https://example.invalid/x),pointer}', '.x{list-style-image:url(x)}',
    '.x{behavior:url(x)}', '.x{-moz-binding:url(x)}', '.x{width:expression(alert(1))}',
    '.x{content:attr(data-secret)}', '.x{background:u\\72l(https://example.invalid/x)}',
    '.x{--bad:url(https://example.invalid/x);background:var(--bad)}',
    '.x{--bad:image-set("https://example.invalid/x" 1x);background:var(--bad)}',
    '.x{color:paint(secret)}', '.x{color:red;broken???}', '.x{color:var(--tone);& .child{color:red}}',
  ]) {
    const result = inspectPresentation({ css });
    assert.equal(result.valid, false, css);
    assert.ok(result.diagnostics.some((item) => item.level === 'error'), css);
    assert.doesNotMatch(result.presentation.css, /https:|url\(|expression\(|image-set\(|paint\(/i, css);
  }
});

test('CSS is scoped and cannot target document roots, hosts or root siblings', () => {
  for (const css of [
    'html{color:red}', 'body{color:red}', ':root{color:red}', ':host{color:red}',
    ':host-context(body){color:red}', '::slotted(div){color:red}', '*{color:red}',
    '.xyuno-card + div{color:red}', '[data-card-root]~section{color:red}',
    ':is(.scene,body){color:red}', 'svg|a{color:red}', '.x:has(body){color:red}',
  ]) {
    const result = inspectPresentation({ css });
    assert.equal(result.valid, false, css);
    assert.equal(result.presentation.css, '', css);
  }
  const safe = inspectPresentation({ css: '.xyuno-card{padding:12px}.xyuno-card *{box-sizing:border-box}.scene + .state{color:red}.xyuno-card .scene + .state{color:blue}' });
  assert.equal(safe.valid, true, JSON.stringify(safe.diagnostics));
  assert.match(safe.presentation.css, /\.xyuno-card \.scene\+\.state/);
});

test('animations, unsafe positions, huge values and indirect transition durations are bounded', () => {
  for (const css of [
    '@keyframes spin{to{transform:rotate(360deg)}}', '.x{animation:spin 1s infinite}',
    '.x{position:fixed}', '.x{--p:fixed;position:var(--p)}', '.x{z-index:99999}',
    '.x{z-index:var(--z)}', '.x{height:999999999px}', '.x{height:1e999px}',
    '.x{transition:all 4s}', '.x{transition-delay:6000ms}', '.x{transition-duration:var(--speed)}',
    '.x{transition:all calc(2s * 100)}', '@supports(display:grid){.x{color:red}}',
    '@media(unknown-feature:1){.x{color:red}}',
  ]) assert.equal(inspectPresentation({ css }).valid, false, css);
  const safe = inspectPresentation({ css: '.x{position:absolute;z-index:5;transition:opacity 200ms ease}' });
  assert.equal(safe.valid, true, JSON.stringify(safe.diagnostics));
});

test('auto-height iframe styles cannot create viewport-height resize feedback loops', () => {
  for (const unit of ['vh', 'svh', 'lvh', 'dvh', 'vmin', 'vmax', 'vi', 'vb', 'svi', 'lvb', 'cqh', 'cqw', 'cqmin', 'cqmax']) {
    for (const css of [`.xyuno-card{height:calc(100${unit} + 100px)}`, `.x{--height:100${unit};height:var(--height)}`])
      error(inspectPresentation({ css }), 'css_viewport_height');
  }
  for (const condition of ['height:600px', 'min-height:400px', 'max-height:800px', 'orientation:portrait', 'aspect-ratio:1/1'])
    error(inspectPresentation({ css: `@media(${condition}){.x{height:600px}}` }), 'css_media');
  error(inspectPresentation({ css: '@media(max-width:100vh){.x{height:600px}}' }), 'css_viewport_height');
  for (const css of ['.x{writing-mode:sideways-lr}', '.x{--mode:vertical-rl;writing-mode:var(--mode)}'])
    error(inspectPresentation({ css }), 'css_writing_mode');
  assert.equal(inspectPresentation({ css: '.x{width:min(80vw,600px);height:20rem}@media(max-width:600px){.x{height:auto}}' }).valid, true);
  const result = renderPresentation({ presentation: { css: '.xyuno-card{position:absolute!important;inset:0;display:block!important}' } });
  const root = classNode(result.document, 'xyuno-card');
  assert.equal(root.attrs.find((attr) => attr.name === 'style').value, 'position:relative!important;display:flow-root!important;writing-mode:horizontal-tb!important');
});

test('CSS strings cannot break out of style elements or quoted style attributes', () => {
  const presentation = {
    before: '<div style="content: &quot;&lt;/div&gt;&lt;script&gt;alert(1)&lt;/script&gt;&quot;">safe</div>',
    css: '.xyuno-prose::before{content:"</style><script>alert(1)</script>"}',
  };
  const result = renderPresentation({ presentation });
  assert.equal(result.valid, true, JSON.stringify(result.diagnostics));
  assert.equal(elements(result.document).filter((node) => node.tagName === 'style').length, 2, 'baseline and author sheets stay separate; escaped markup creates no extra sheet');
  assert.equal(elements(result.document).some((node) => node.tagName === 'script'), false);
  assert.equal(inspectPresentation(inspectPresentation(presentation).presentation).valid, true);
});

test('switches control their own display parts and all author styling', () => {
  const result = renderPresentation({
    presentation: { showcase: '<p>showcase</p>', before: '<p>scene</p>', after: '<p style="color:#abcdef">state</p>', css: '.xyuno-state-bar{color:#abcdef}' },
    showcase: false, before: false, styles: false, text: '正文',
  });
  assert.equal(result.valid, true);
  assert.equal(classNode(result.document, 'xyuno-showcase'), undefined);
  assert.equal(classNode(result.document, 'xyuno-scene-bar'), undefined);
  assert.equal(textContent(classNode(result.document, 'xyuno-state-bar')), 'state');
  assert.doesNotMatch(result.document, /#abcdef/);
  assert.equal(elements(result.document).filter((node) => node.attrs.some((attr) => attr.name === 'style')).length, 1); // Trusted root guard only.
  assert.equal(classNode(renderPresentation({ presentation: { after: '<p>state</p>' }, after: false }).document, 'xyuno-state-bar'), undefined);
  // Hiding a section does not make invalid source eligible for saving.
  error(renderPresentation({ presentation: { before: '<script>x</script>' }, before: false }), 'html_tag');
});

test('dark theme stays readable and preference font size is finite and bounded', () => {
  assert.match(renderPresentation({ theme: 'dark', fontSize: 100 }).document, /color-scheme:dark/);
  assert.match(renderPresentation({ dark: true, fontSize: 100 }).document, /font-size:24px/);
  assert.match(renderPresentation({ fontSize: -1 }).document, /font-size:12px/);
  assert.match(renderPresentation({ fontSize: NaN }).document, /font-size:16px/);
  assert.match(renderPresentation({ theme: 'light', dark: true }).document, /color-scheme:light/);
});

test('UTF-16 field and total budgets reject oversize drafts without changing the source', () => {
  assert.equal(inspectPresentation({ before: 'x'.repeat(12000) }).valid, true);
  error(inspectPresentation({ before: 'x'.repeat(12001) }), 'presentation_field_limit');
  error(inspectPresentation({ before: '🙂'.repeat(6001) }), 'presentation_field_limit');
  const cssAtLimit = '/*' + 'x'.repeat(15996) + '*/';
  assert.equal(cssAtLimit.length, 16000);
  assert.equal(inspectPresentation({ css: cssAtLimit }).valid, true);
  error(inspectPresentation({ css: cssAtLimit + ' ' }), 'presentation_field_limit');
  const source = { before: 'x'.repeat(12000), after: 'y'.repeat(12000), showcase: 'z'.repeat(12000), css: '/*' + 'a'.repeat(3996) + '*/' };
  assert.equal(inspectPresentation(source).valid, true);
  source.css += ' ';
  error(inspectPresentation(source), 'presentation_total_limit');
  assert.equal(source.showcase.length, 12000);
  assert.equal(source.css.length, 4001);
});

test('deep trees are bounded and sanitized previews keep valid neighboring content', () => {
  error(inspectPresentation({ before: '<div>'.repeat(60) + 'deep' + '</div>'.repeat(60) }), 'html_depth');
  const result = inspectPresentation({ before: '<p>safe</p><script>x</script><span>also safe</span>', css: '.scene{color:red;background:url(x)}' });
  assert.equal(result.valid, false);
  assert.equal(result.presentation.before, '<p>safe</p><span>also safe</span>');
  assert.equal(result.presentation.css, '.xyuno-card .scene{color:red}');
});

test('escaping and scoping cannot produce a valid result that exceeds persistence budgets', () => {
  error(inspectPresentation({ before: '<p>' + '&'.repeat(3000) + '</p>' }), 'presentation_normalized_field_limit');
  error(inspectPresentation({ css: '.x{color:red}'.repeat(1000) }), 'presentation_normalized_field_limit');
  error(inspectPresentation({ before: '&'.repeat(2200), after: '&'.repeat(2200), showcase: '&'.repeat(2200), css: '.x{color:red}'.repeat(300) }), 'presentation_normalized_total_limit');
  for (const source of [
    { before: '<p>' + '&'.repeat(1000) + '</p>' },
    { css: '.x{color:red}'.repeat(200) },
    { before: '<p style="content:\'&quot;\'">safe</p>' },
  ]) {
    const first = inspectPresentation(source);
    assert.equal(first.valid, true, JSON.stringify(first.diagnostics));
    assert.deepEqual(inspectPresentation(first.presentation), first);
  }
});
