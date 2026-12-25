// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { PromptBodyEditor } from '../live/domains/prompts/body-editor';
import { PromptVersionDiff } from '../live/domains/prompts/version-diff';
import { promptLineDiff, type PromptContent, type PromptVariable } from '../live/domains/prompts/editor-model';
let root: Root, host: HTMLElement;
beforeEach(() => { (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true; host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const variables: PromptVariable[] = ['name', 'nickname'].map((name, index) => ({ id: String(index), name, label: index ? '昵称' : '姓名', group: '', description: '', type: 'text', source: 'admin', required: false }));
function Editor({ initial = '', readOnly = false }) { const [value, setValue] = useState(initial); return <PromptBodyEditor label="正文" value={value} onChange={setValue} variables={variables} readOnly={readOnly} onFocus={() => {}} />; }
function inputValue(input: HTMLTextAreaElement, value: string, caret = value.length) { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value); input.setSelectionRange(caret, caret); input.dispatchEvent(new Event('input', { bubbles: true })); }
async function key(input: HTMLTextAreaElement, key: string, options = {}) { await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }))); }
it('highlights declared and unknown variables as escaped text while retaining textarea content', async () => {
 await act(async () => root.render(<Editor initial="你好 {{name}} {{missing}} <img src=x>" />));
 expect(host.querySelector('textarea')!.value).toBe('你好 {{name}} {{missing}} <img src=x>');
 expect(host.querySelector('.prompt-variable-known')!.textContent).toBe('{{name}}');
 expect(host.querySelector('.prompt-variable-unknown')!.textContent).toBe('{{missing}}');
 expect(host.querySelector('img')).toBeNull();
});
it('filters at the caret, cycles candidates, accepts Tab and completes existing tokens without duplicate braces', async () => {
 await act(async () => root.render(<Editor />)); const input = host.querySelector('textarea')!;
 await act(async () => inputValue(input, '前 {{n 后', 5));
 expect(host.querySelectorAll('[role="option"]')).toHaveLength(2);
 await key(input, 'ArrowUp'); expect(host.querySelector('[aria-selected="true"]')!.textContent).toContain('nickname');
 await key(input, 'Tab'); expect(input.value).toBe('前 {{nickname}} 后'); expect(host.querySelector('[role="listbox"]')).toBeNull();
 // accept() 在 requestAnimationFrame 中恢复光标并关闭补全；回调按注册顺序执行，等到新注册的帧即保证它已跑完，否则负载下会落在下一步输入之后把菜单关掉。
 await act(async () => { await new Promise(resolve => requestAnimationFrame(() => resolve(undefined))); });
 await act(async () => inputValue(input, '{{na}} 后', 4));
 await key(input, 'Enter'); expect(input.value).toBe('{{name}} 后');
});
it('dismisses completion with Escape, preserves plain Enter and does not accept while composing', async () => {
 await act(async () => root.render(<Editor />)); const input = host.querySelector('textarea')!;
 await act(async () => inputValue(input, '{{'));
 await key(input, 'Escape');
 await act(async () => input.dispatchEvent(new Event('select', { bubbles: true })));
 expect(host.querySelector('[role="listbox"]')).toBeNull();
 await act(async () => input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
 await act(async () => inputValue(input, '{{n'));
 await key(input, 'Enter', { isComposing: true }); expect(input.value).toBe('{{n'); expect(host.querySelector('[role="listbox"]')).toBeNull();
 await act(async () => input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
 expect(host.querySelector('[role="listbox"]')).not.toBeNull();
});
it('synchronizes highlight scrolling and never offers completion in read-only content', async () => {
 await act(async () => root.render(<Editor readOnly initial="{{name}}" />)); const input = host.querySelector('textarea')!;
 await act(async () => { input.focus(); input.setSelectionRange(3, 3); input.dispatchEvent(new Event('select', { bubbles: true })); input.scrollTop = 80; input.scrollLeft = 12; input.dispatchEvent(new Event('scroll', { bubbles: true })); });
 expect(input.readOnly).toBe(true); expect(host.querySelector('[role="listbox"]')).toBeNull();
 expect(host.querySelector('.prompt-body-highlight')!.scrollTop).toBe(80); expect(host.querySelector('.prompt-body-highlight')!.scrollLeft).toBe(12);
});
it('aligns unchanged lines and reports additions, deletions, replacements and trailing empty lines', () => {
 expect(promptLineDiff('甲\n乙\n丙', '甲\n新增\n乙\n修改')).toEqual([
  { before: '甲', after: '甲', beforeLine: 1, afterLine: 1, kind: 'same' },
  { before: undefined, after: '新增', beforeLine: undefined, afterLine: 2, kind: 'added' },
  { before: '乙', after: '乙', beforeLine: 2, afterLine: 3, kind: 'same' },
  { before: '丙', after: '修改', beforeLine: 3, afterLine: 4, kind: 'changed' },
 ]);
 expect(promptLineDiff('甲\n删除\n乙', '甲\n乙')[1].kind).toBe('removed');
 expect(promptLineDiff('甲', '甲\n')[1]).toMatchObject({ after: '', kind: 'added' });
 expect(promptLineDiff('重复\n重复', '重复\n重复').every(line => line.kind === 'same')).toBe(true);
});
it('matches moved sections by ID, separates configuration and shows version names and section settings', async () => {
 const section = { id: 'a', title: '角色', body: '不变正文', enabled: true, includeTitle: true, headingLevel: 2 };
 const before: PromptContent = { sections: [section, { ...section, id: 'b', title: '任务' }], variables, configText: '{}' };
 const after = { ...before, sections: [before.sections[1], { ...section, enabled: false }], configText: '{"mode":1}' };
 await act(async () => root.render(<PromptVersionDiff before={before} after={after} beforeLabel="v1" afterLabel="当前草稿" />));
 expect(host.textContent).toContain('v1 → 当前草稿'); expect(host.textContent).toContain('顺序 1 → 2'); expect(host.textContent).toContain('停用');
 expect(host.querySelectorAll('.prompt-diff-lines')).toHaveLength(0); expect(host.textContent).toContain('变量定义与配套配置'); expect(host.textContent).toContain('配套 JSON 配置');
});
it('labels wholly new and deleted sections accurately', async () => {
 const section = { id: 'a', title: '原段落', body: '旧正文', enabled: true, includeTitle: true, headingLevel: 2 };
 const before: PromptContent = { sections: [section], variables: [], configText: '{}' };
 await act(async () => root.render(<PromptVersionDiff before={before} after={{ ...before, sections: [{ ...section, id: 'b', title: '新段落', body: '新正文' }] }} beforeLabel="v1" afterLabel="v2" />));
 expect(host.querySelector('.prompt-diff-added')?.textContent).toContain('新增'); expect(host.querySelector('.prompt-diff-removed')?.textContent).toContain('删除'); expect(host.querySelector('.prompt-diff-changed')).toBeNull();
});

it('uses readable paragraph and variable field labels while retaining raw paths in collapsed details', async () => {
 const { promptFieldLabel } = await import('../live/domains/prompts/field-labels');
 const config: PromptContent = { sections:[{id:'s-id',title:'角色设定',body:'',enabled:true,includeTitle:true,headingLevel:2}],variables:[{...variables[0],id:'d16a1bb7-1111-4444-8888-120000000000'}],configText:'{}' };
 expect(promptFieldLabel('sections.0.body:4',config)).toBe('第 1 段「角色设定」 · 正文（第 5 个字符）');
 expect(promptFieldLabel('variables.0.required',config)).toBe('变量「name」 · 必填');
 expect(promptFieldLabel('variables.'+config.variables[0].id+'.description',config)).toBe('变量「name」 · 说明');
 expect(promptFieldLabel('values.admin.name',config)).toBe('变量值 · 管理员配置 · name');
 expect(promptFieldLabel('future.internal.path',config)).toBe('其他字段');
 const after = { ...config, variables:[{...config.variables[0],description:'新的说明'}] };
 await act(async () => root.render(<PromptVersionDiff before={config} after={after} beforeLabel="旧版本" afterLabel="当前草稿" />));
 expect([...host.querySelectorAll('h5')].map(element => element.textContent)).toContain('变量「name」 · 说明');
 expect([...host.querySelectorAll('h5')].some(element => element.textContent?.includes(config.variables[0].id))).toBe(false);
 const rawPath = [...host.querySelectorAll('code')].find(element => element.textContent === 'variables.'+config.variables[0].id+'.description');
 expect(rawPath?.closest('details')?.open).toBe(false);
});
