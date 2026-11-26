import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePrompt, validatePromptStructure, renderPrompt, diffPrompt, type PromptContent, type PromptVariable } from '@xinyuzhou/contracts/prompt-config';

const variable = (extra: Partial<PromptVariable> = {}): PromptVariable => ({ id: 'v1', name: 'task', label: '任务', group: '', description: '', type: 'text', source: 'user_input', required: true, ...extra });
const content = (extra: Partial<PromptContent> = {}): PromptContent => ({ sections: [{ id: 's1', title: '任务', body: '请处理 {{task}}', enabled: true, includeTitle: true, headingLevel: 2 }], variables: [variable()], configText: '{}', ...extra });
const errors = (value: ReturnType<typeof renderPrompt>) => value.issues.filter(item => item.severity === 'error');

test('incomplete semantic drafts have issues while their structure remains savable', () => {
  const draft = content({ variables: [], configText: '{broken' });
  assert.deepEqual(validatePromptStructure(draft), []);
  assert.ok(validatePrompt(draft).some(item => item.path === 'configText'));
  assert.ok(validatePrompt(draft).some(item => item.message.includes('未声明')));
  assert.ok(validatePromptStructure({ ...draft, surprise: true }).length);
});

test('all sections including disabled bodies validate references, names and defaults', () => {
  const draft = content();
  draft.sections.push({ ...draft.sections[0]!, id: 's2', enabled: false, body: '{{unknown}}' });
  draft.variables.push(variable({ id: 'v2', type: 'number', defaultValue: '0' }));
  assert.ok(validatePrompt(draft).some(item => item.path.startsWith('sections.1.body')));
  assert.ok(validatePrompt(draft).some(item => item.message.includes('重复')));
  assert.ok(validatePrompt(draft).some(item => item.path === 'variables.1.defaultValue'));
});

test('source isolation, explicit invalid values and required empty values do not fall back', () => {
  const draft = content({ variables: [variable({ source: 'admin', defaultValue: '默认' })] });
  assert.ok(errors(renderPrompt(draft, { format: 'xml', mode: 'filled', values: { user_input: { task: '覆盖' } } })).length);
  assert.ok(errors(renderPrompt(draft, { format: 'xml', mode: 'filled', values: { admin: { task: 1 } } })).length);
  assert.ok(errors(renderPrompt(draft, { format: 'xml', mode: 'filled', values: { admin: { task: '' } } })).length);
  assert.equal(errors(renderPrompt(draft, { format: 'xml', mode: 'filled' })).length, 0);
});

test('zero and false count as values; empty required list and missing values fail', () => {
  for (const [type, value] of [['number', 0], ['boolean', false]] as const) {
    const result = renderPrompt(content({ variables: [variable({ type })] }), { format: 'markdown', mode: 'filled', values: { user_input: { task: value } } });
    assert.deepEqual(errors(result), []);
    assert.ok(result.text.includes(String(value)));
  }
  assert.ok(errors(renderPrompt(content({ variables: [variable({ type: 'text_list' })] }), { format: 'xml', mode: 'filled', values: { user_input: { task: [] } } })).length);
  assert.ok(errors(renderPrompt(content(), { format: 'xml', mode: 'filled' })).length);
  assert.equal(errors(renderPrompt(content(), { format: 'xml', mode: 'template' })).length, 0);
  assert.equal(errors(renderPrompt(content(), { format: 'xml', mode: 'template', values: { admin: { obsolete: '与模板无关的示例' } } })).length, 0);
});

test('single replacement preserves nested placeholders and escapes XML exactly once', () => {
  const result = renderPrompt(content(), { format: 'xml', mode: 'filled', values: { user_input: { task: '<section title="x">& {{task}}</section>' } } });
  assert.deepEqual(errors(result), []);
  assert.ok(result.text.includes('&lt;section title=&quot;x&quot;&gt;&amp; {{task}}&lt;/section&gt;'));
  assert.equal((result.text.match(/<section /g) ?? []).length, 1);
  assert.ok(!result.text.includes('&amp;lt;'));
});

test('same order and enablement in both formats; Markdown variables cannot create markup', () => {
  const draft = content();
  draft.sections.push({ ...draft.sections[0]!, id: 's2', title: '第二段', body: '第二正文', includeTitle: false });
  draft.sections.push({ ...draft.sections[0]!, id: 's3', body: '隐藏正文', enabled: false });
  const options = { mode: 'filled' as const, values: { user_input: { task: '<script>x</script>\n# 标题 &copy;' } } };
  const md = renderPrompt(draft, { ...options, format: 'markdown' }).text;
  const xml = renderPrompt(draft, { ...options, format: 'xml' }).text;
  assert.ok(md.indexOf('请处理') < md.indexOf('第二正文'));
  assert.ok(xml.indexOf('请处理') < xml.indexOf('第二正文'));
  assert.ok(!md.includes('<script>') && !md.includes('\n# 标题'));
  assert.ok(!md.includes('隐藏正文') && !xml.includes('隐藏正文'));
  assert.ok(xml.includes('<section id="s2">'));
  assert.ok(!md.includes('第二段'));
});

test('XML forbids illegal codepoints but supports Unicode supplementary characters', () => {
  const emoji = renderPrompt(content(), { format: 'xml', mode: 'filled', values: { user_input: { task: '你好😀' } } });
  assert.deepEqual(errors(emoji), []);
  const invalid = renderPrompt(content(), { format: 'xml', mode: 'filled', values: { user_input: { task: '\u0000' } } });
  assert.ok(errors(invalid).length);
});

test('list joining and optional missing values use fixed text rules and enforce limits', () => {
  const draft = content({ variables: [variable({ type: 'text_list', maxLength: 3, maxItems: 2 })] });
  const result = renderPrompt(draft, { format: 'xml', mode: 'filled', values: { user_input: { task: ['a', 'b'] } } });
  assert.deepEqual(errors(result), []);
  assert.ok(result.text.includes('请处理 a\nb'));
  assert.ok(errors(renderPrompt(draft, { format: 'xml', mode: 'filled', values: { user_input: { task: ['long'] } } })).length);
  assert.ok(errors(renderPrompt(draft, { format: 'xml', mode: 'filled', values: { user_input: { task: ['a', 'b', 'c'] } } })).length);
  const optional = renderPrompt(content({ variables: [variable({ required: false })] }), { format: 'xml', mode: 'filled' });
  assert.deepEqual(errors(optional), []);
  assert.ok(optional.text.includes('<content>请处理 </content>'));
});

test('XML metadata retains quotes, whitespace and special characters as attributes', () => {
  const draft = content();
  draft.sections[0]!.title = '标题 "&<\n\t';
  const result = renderPrompt(draft, { format: 'xml', mode: 'template' });
  assert.deepEqual(errors(result), []);
  assert.ok(result.text.includes('title="标题 &quot;&amp;&lt;&#10;&#9;"'));
});

test('stable ID diff captures order, body, enablement, variables and JSON', () => {
  const before = content(), after = structuredClone(before);
  after.sections[0]!.enabled = false;
  after.sections[0]!.body = '新正文';
  after.variables[0]!.name = 'new_name';
  after.configText = '{"temperature":0}';
  const paths = diffPrompt(before, after).map(item => item.path);
  assert.ok(paths.includes('sections.s1.body'));
  assert.ok(paths.includes('sections.s1.enabled'));
  assert.ok(paths.includes('variables.v1.name'));
  assert.ok(paths.includes('configText'));
  assert.ok(!paths.includes('sections.order'));
});
