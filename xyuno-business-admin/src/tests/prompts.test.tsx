// @vitest-environment jsdom
import { chooseSelect } from './ui-controls';
import { act, useState } from 'react';
import { toast } from 'sonner';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PromptRecordsPage } from '../live/domains/prompts/records';
import { PromptsPage } from '../live/domains/prompts/page';
import { searchStore, setSearch } from './router-search-store';
vi.mock('@tanstack/react-router', () => import('./router-search-store'));
import { PublishedPromptDialog } from '../live/domains/prompts/list-actions';
import { ContentEditor, PromptPreview } from '../live/domains/prompts/content-editor';
import { ApiError } from '../live/infra/api';
import { moveSection, sectionChanges, samePromptData, type PromptContent } from '../live/domains/prompts/editor-model';
const { request, mode } = vi.hoisted(() => ({ request: vi.fn(), mode: { preview: false, role: 'superadmin', actorId: 'root', tenantId: null as string | null, permissions: [] as string[], capabilities: [] as string[] } }));
vi.mock('../live/auth/session', () => ({ useAdmin: () => ({ token: 'business-session', profile: { id: mode.actorId, role: mode.role, tenant_id: mode.tenantId, permissions: mode.permissions, capabilities: mode.capabilities } }) }));
vi.mock('./fixtures/demo/mode', () => ({ get demoMode() { return mode.preview; } }));
vi.mock('../live/infra/api', async importOriginal => ({ ...await importOriginal<typeof import('../live/infra/api')>(), adminRequest: (token: string, path: string, method: string, body: unknown, operationKey?: string) => request(path, body, { token, method, operationKey }) }));
const section = { id: 'stable-a', title: '角色', body: '你好。', enabled: true, includeTitle: true, headingLevel: 2 };
const content = { sections: [section], variables: [], configText: '{}' };
const prompt = { id: 'p1', name: '测试方案', purpose: '', tags: [], visibility: 'private', owner_id: null, archived: false, revision: 1, updated_at: '2026-11-26T00:00:00Z', latest_version: null, editable: true, content };
let root: Root, host: HTMLElement;
beforeEach(() => { setSearch({}); (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true; host = document.createElement('div'); document.body.append(host); root = createRoot(host); mode.preview = false; mode.role = 'superadmin'; mode.actorId = 'root'; mode.tenantId = null; mode.permissions = []; mode.capabilities = []; sessionStorage.clear(); request.mockReset(); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
async function more() { const trigger = [...host.querySelectorAll('button')].find(b => b.textContent === '更多')!; await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))); }
async function click(text: string) {
 let target = [...document.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find(b => b.textContent === text || b.getAttribute('aria-label') === text);
 if (!target && ['方案信息', '归档方案', '恢复方案', '复制为我的方案'].includes(text)) { await more(); target = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(b => b.textContent === text || b.getAttribute('aria-label') === text); }
 expect(target).toBeDefined();
 await act(async () => { if (target!.getAttribute('role') === 'tab') target!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); else target!.click(); });
}
function setInput(element: HTMLInputElement | HTMLTextAreaElement, value: string) { const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); }
async function open() { await act(async () => root.render(<PromptsPage />)); await click('编辑'); }
function serve() { request.mockImplementation(async (path: string) => { if (path.startsWith('product/prompts?')) return { items: [prompt], total: 1 }; if (path === 'product/prompts/p1') return prompt; if (path.endsWith('/versions')||path==='product/prompts/tags') return { items: [] }; throw new Error('未预期请求 ' + path); }); }
it('moves sections without changing stable IDs or content and reports meaningful differences', () => { const before = { ...content, sections: [section, { ...section, id: 'stable-b', title: '任务' }] }; const after = moveSection(before, 'stable-b', 0); expect(after.sections.map(s => s.id)).toEqual(['stable-b', 'stable-a']); expect(after.sections[1]).toEqual(section); expect(sectionChanges(before, after)).toContain('段落顺序：角色'); });
it('旧演示偏好不阻止真实方案查询', async () => { mode.preview = true; serve(); await act(async () => root.render(<PromptsPage />)); expect(request).toHaveBeenCalled(); expect(host.textContent).not.toContain('演示模式'); });
it('方案筛选与页码来自地址，搜索停顿后写入地址并回到第一页', async () => {
 serve(); setSearch({ ownership: 'own', status: 'archived', tags: JSON.stringify(['客服']), page: '2' });
 await act(async () => root.render(<PromptsPage />));
 const listPath = () => new URLSearchParams(String(request.mock.calls.map(([path]) => path).filter((path: string) => path.startsWith('product/prompts?')).at(-1)).split('?')[1]);
 expect(Object.fromEntries(listPath())).toMatchObject({ ownership: 'own', status: 'archived', tags: JSON.stringify(['客服']), page: '2' });
 const input = host.querySelector<HTMLInputElement>('input[aria-label="搜索提示词方案"]')!;
 await act(async () => setInput(input, ' 审核 '));
 expect(searchStore.value.q).toBeUndefined();
 await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
 expect(searchStore.value).toEqual({ ownership: 'own', status: 'archived', tags: JSON.stringify(['客服']), q: '审核' });
 expect(listPath().get('page')).toBe('1');
});
it('preserves edits on revision conflict and does not automatically save over server changes', async () => {
 serve(); await open();
 const body = host.querySelector<HTMLTextAreaElement>('textarea')!; await act(async () => setInput(body, '本地修改'));
 request.mockImplementation(async (path: string) => { if (path.endsWith('/save')) throw new ApiError('修订冲突', 409, 'revision_conflict', {}, true); if (path === 'product/prompts/p1') return { ...prompt, revision: 2, content: { ...content, sections: [{ ...section, body: '服务器修改' }] } }; throw new Error(path); });
 await click('保存草稿'); expect(host.textContent).toContain('当前输入保留'); expect(body.value).toBe('本地修改'); expect(host.textContent).not.toContain('上次写入结果未确认'); expect(request.mock.calls.filter(([path]) => path.endsWith('/save'))).toHaveLength(1);
});
it('uses one operation ID after an uncertain publish and resolves it by querying that operation', async () => {
 serve(); await open(); let operation = '';
 request.mockImplementation(async (path: string, data?: { operation_id: string }) => { if (path.endsWith('/publish')) { operation = data!.operation_id; throw new ApiError('结果未知', 0, 'network_error', {}, true); } if (path.endsWith('/operations/' + operation)) return { operation_id: operation, status: 'succeeded', version: 1 }; if (path.endsWith('/versions')||path==='product/prompts/tags') return { items: [] }; if (path === 'product/prompts/p1') return { ...prompt, latest_version: 1 }; throw new Error(path); });
 await click('保存新版本'); await click('确认保存新版本'); expect(operation).toBeTruthy(); const publishCall = request.mock.calls.find(([path]) => path.endsWith('/publish'))!; expect(publishCall[2]).toEqual({ token: 'business-session', method: 'POST', operationKey: operation }); expect(host.textContent).toContain(operation); expect([...host.querySelectorAll('button')].find(b => b.textContent === '返回列表')?.disabled).toBe(true);
 await click('核实该次发布'); expect(host.textContent).toContain('已核实：库内版本 v1 已发布'); expect(request.mock.calls.filter(([path]) => path.endsWith('/publish'))).toHaveLength(1);
});
it('keeps escaped HTML as preview source and never inserts HTML nodes', async () => {
 request.mockImplementation(async (path: string) => path.startsWith('product/prompts?') ? { items: [prompt], total: 1 } : { ...prompt, content: { ...content, sections: [{ ...section, body: '<img src=x onerror="alert(1)"> & 文本' }] } }); await open(); await click('完整预览'); const preview = host.querySelector('pre[aria-label="提示词源码预览"]')!; expect(preview.textContent).toContain('<img'); expect(preview.querySelector('img')).toBeNull();
});

it('restores an unresolved publish operation after remount and blocks a new publish identity', async () => {
 sessionStorage.setItem('business-prompt-publish:root:null:p1', JSON.stringify({ operation_id: 'original-operation', revision: 1, note: '保留' }));
 serve(); await open(); expect(host.textContent).toContain('original-operation');
 expect([...host.querySelectorAll('button')].find(b => b.textContent === '保存新版本')?.disabled).toBe(true);
 expect([...host.querySelectorAll('button')].find(b => b.textContent === '同编号重试')?.disabled).toBe(true);
 expect(request.mock.calls.some(([path]) => path.endsWith('/publish'))).toBe(false);
});
it('protects pending colored tag inputs and clears dirty state when edited back or discarded', async () => {
 serve(); await open(); await click('方案信息');
 const dialog = document.querySelector('[role="dialog"]')!;
 const name=dialog.querySelector<HTMLInputElement>('[aria-label="标签内容"]')!;
 await act(async () => setInput(name, '待添加标签'));
 await click('取消'); expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('有未保存的修改');
 await click('继续编辑'); expect(name.value).toBe('待添加标签');
 await act(async () => setInput(name, ''));
 await click('取消'); expect(document.querySelector('[role="alertdialog"]')).toBeNull(); expect(document.querySelector('[role="dialog"]')).toBeNull();
 await click('方案信息');
 await act(async () => setInput(document.querySelector<HTMLInputElement>('[aria-label="标签内容"]')!, '恢复输入'));
 await click('取消'); await click('放弃修改'); expect(document.querySelector('[role="dialog"]')).toBeNull();
 expect([...host.querySelectorAll('button')].find(b=>b.textContent==='保存草稿')?.disabled).toBe(true);
});

it('adds multiple colored tags, edits and deletes chips and includes a pending tag in the metadata submission', async () => {
 serve(); await open(); await click('方案信息');
 const input=()=>document.querySelector<HTMLInputElement>('[aria-label="标签内容"]')!;
 const color=()=>document.querySelector<HTMLInputElement>('[aria-label="标签颜色 HEX"]')!;
 await act(async () => {setInput(input(),'运营');setInput(color(),'#112233');});
 await act(async () => input().dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})));
 expect(document.querySelector('[aria-label="编辑标签 运营"]')).toBeTruthy();
 await act(async () => {setInput(input(),'上线');setInput(color(),'#FFFF00');});
 await click('添加标签');
 await click('编辑标签 运营'); await act(async () => {setInput(input(),'业务');setInput(color(),'#FF0000');});await click('更新标签');
 await click('删除标签 上线');
 await act(async () => {setInput(input(),'待提交');setInput(color(),'#00aa00');});
 await click('应用到当前草稿');
 request.mockResolvedValueOnce({...prompt,revision:2,tags:['业务','待提交'],tag_colors:{业务:'#FF0000',待提交:'#00AA00'}});
 await click('保存草稿');
 expect(request.mock.calls.find(([path])=>path.endsWith('/save'))?.[1]).toMatchObject({tags:['业务','待提交'],tag_colors:{业务:'#FF0000',待提交:'#00AA00'}});
});

it('offers restore after archiving makes the prompt read only', async () => {
 serve(); await open(); request.mockResolvedValueOnce({ ...prompt, archived: true, editable: false, revision: 2 });
 await click('归档方案'); await click('确认归档'); expect(host.textContent).toContain('方案已归档');
 await more(); expect([...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent === '恢复方案')?.getAttribute('aria-disabled')).not.toBe('true');
});

it('uses the business tenant rather than actor ID for an administrator restoring an archived scheme', async () => {
 mode.role = 'admin'; mode.actorId = 'operator-7'; mode.tenantId = 'tenant-a'; mode.permissions = ['product.prompt.manage'];
 const archived = { ...prompt, owner_id: 'tenant-a', archived: true, editable: false };
 request.mockImplementation(async (path: string) => path.startsWith('product/prompts?') ? { items: [archived], total: 1 } : archived);
 await act(async () => root.render(<PromptsPage />)); await click('查看方案');
 expect(host.textContent).toContain('租户：tenant-a');
 await more(); expect([...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent === '恢复方案')?.getAttribute('aria-disabled')).not.toBe('true');
});

it.each(['admin', 'dealer'])('does not request schemes for a %s without a valid tenant', async role => {
 mode.role = role; mode.actorId = ''; mode.permissions = ['product.prompt.manage'];
 await act(async () => root.render(<PromptsPage />));
 expect(request).not.toHaveBeenCalled(); expect(host.textContent).toContain('当前身份无权管理提示词方案');
 expect([...host.querySelectorAll('button')].find(b => b.textContent === '创建方案')?.disabled).toBe(true);
});
it('does not request schemes for a tenant admin without the prompt grant', async () => {
 mode.role = 'admin'; mode.tenantId = 'tenant-a'; mode.permissions = ['other.manage'];
 await act(async () => root.render(<PromptsPage />)); expect(request).not.toHaveBeenCalled(); expect(host.textContent).toContain('当前身份无权管理提示词方案');
});
it('allows the prompt grant from capabilities for a tenant admin', async () => {
 mode.role = 'admin'; mode.tenantId = 'tenant-a'; mode.capabilities = ['product.prompt.manage']; serve();
 await act(async () => root.render(<PromptsPage />)); expect(request).toHaveBeenCalled(); expect(host.textContent).toContain('测试方案');
});

it('uses a dealer actor ID when the session profile has no explicit tenant ID', async () => {
 mode.role = 'dealer'; mode.actorId = 'dealer-a'; serve();
 await act(async () => root.render(<PromptsPage />)); expect(request).toHaveBeenCalled(); expect(host.textContent).toContain('测试方案');
});

it('compares JSON data independently of object key order while preserving actual changes', () => {
 const variable = { id: 'v1', name: 'name', label: '助手名称', group: '', description: '', type: 'text' as const, source: 'admin' as const, required: false, defaultValue: '小芯 & <助手>' };
 const before = { ...content, variables: [variable] };
 const reordered = { configText: '{}', variables: [Object.fromEntries(Object.entries(variable).reverse())], sections: before.sections };
 expect(samePromptData(before, reordered)).toBe(true);
 expect(sectionChanges(before, reordered as typeof before)).toEqual([]);
 expect(samePromptData({ optional: undefined }, {})).toBe(true);
 expect(samePromptData({ tags: ['甲', '乙'] }, { tags: ['乙', '甲'] })).toBe(false);
 expect(samePromptData(before, { ...before, variables: [{ ...variable, defaultValue: '小芯' }] })).toBe(false);
});

it('does not become dirty after publishing a JSONB-reordered variable snapshot', async () => {
 const variable = { id: 'v1', name: 'name', label: '助手名称', group: '', description: '', type: 'text' as const, source: 'admin' as const, required: false, defaultValue: '小芯 & <助手>' };
 const source = { ...content, sections: [{ ...section, title: '角色设定', body: '你是 {{name}}。请给出清晰建议。' }], variables: [variable] };
 const reordered = { ...source, variables: [Object.fromEntries(Object.entries(variable).reverse())] };
 let published = false;
 const version = { version: 1, published_at: prompt.updated_at, note: '首次发布', checksum: 'test', renderer_version: 'prompt-v1', content: reordered };
 request.mockImplementation(async (path: string) => {
   if (path.startsWith('product/prompts?')) return { items: [{ ...prompt, content: source }], total: 1 };
   if (path.endsWith('/publish')) { published = true; return { status: 'succeeded', version: 1 }; }
   if (path.endsWith('/versions')) return { items: [version] };
   return { ...prompt, latest_version: published ? 1 : null, content: published ? reordered : source };
 });
 await open(); expect(host.textContent).toContain('平台方案 · 发布范围：私有');
 await click('保存新版本'); await click('确认保存新版本');
 await click('编辑当前草稿'); expect(host.textContent).toContain('草稿已保存'); expect(host.textContent).not.toContain('有未保存修改');
 expect([...host.querySelectorAll('button')].find(b => b.textContent === '保存草稿')?.disabled).toBe(true);
 await click('编辑当前草稿'); expect(host.textContent).not.toContain('有未保存修改'); await click('版本历史'); await click('v1 · ' + [...host.querySelectorAll('button')].find(b => b.textContent?.startsWith('v1 · '))!.textContent!.slice(5));
 await click('版本差异'); expect(host.textContent).toContain('内容相同。'); expect(host.textContent).not.toContain('变量定义有变化');
});

it('clears dirty state when a field is edited back to the saved value', async () => {
 serve(); await open(); const body = host.querySelector<HTMLTextAreaElement>('textarea')!;
 await act(async () => setInput(body, '临时修改'));
 expect(host.textContent).toContain('有未保存修改');
 await act(async () => setInput(body, section.body));
 expect(host.textContent).not.toContain('有未保存修改');
 expect([...host.querySelectorAll('button')].find(b => b.textContent === '保存草稿')?.disabled).toBe(true);
 await click('返回列表'); expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

it('downloads the selected published template through its UTF-8 Blob and filename', async () => {
 const text = '## 角色\n\n你好，小芯 & <助手>。';
 const filename = 'prompt-p1-v1-template.md';
 const version = { version: 1, published_at: prompt.updated_at, note: '下载验收', checksum: 'test', renderer_version: 'prompt-v1', content };
 request.mockImplementation(async (path: string) => {
   if (path.startsWith('product/prompts?')) return { items: [prompt], total: 1 };
   if (path.endsWith('/versions')) return { items: [version] };
   if (path.endsWith('/versions/1/render')) return { text, filename, content_type: 'text/markdown; charset=utf-8', issues: [] };
   return prompt;
 });
 const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
 const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
 let artifact: Blob | undefined, clicked: { download: string; href: string } | undefined;
 const revoke = vi.fn();
 Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: (blob: Blob) => { artifact = blob; return 'blob:prompt-test'; } });
 Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revoke });
 const anchor = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked = { download: this.download, href: this.href }; });
 try {
   await open(); await click('版本历史');
   await click([...host.querySelectorAll('button')].find(b => b.textContent?.startsWith('v1 · '))!.textContent!);
   await click('下载模板文件');
   expect(request.mock.calls.find(([path]) => path.endsWith('/versions/1/render'))?.[1]).toEqual({ format: 'markdown', mode: 'template' });
   expect(clicked).toEqual({ download: filename, href: 'blob:prompt-test' });
   expect(artifact?.type).toBe('text/markdown; charset=utf-8');
   const reader = new FileReader();
   const blobText = await new Promise(resolve => { reader.onload = () => resolve(reader.result); reader.readAsText(artifact!); });
   expect(blobText).toBe(text);
   await new Promise(resolve => setTimeout(resolve, 1100));
   expect(revoke).toHaveBeenCalledWith('blob:prompt-test');
 } finally {
   anchor.mockRestore();
   if (createDescriptor) Object.defineProperty(URL, 'createObjectURL', createDescriptor); else Reflect.deleteProperty(URL, 'createObjectURL');
   if (revokeDescriptor) Object.defineProperty(URL, 'revokeObjectURL', revokeDescriptor); else Reflect.deleteProperty(URL, 'revokeObjectURL');
 }
});

it('edits paragraphs in the canvas with ordering controls on each card and properties on the right', async () => {
 serve(); await open();
 expect(host.querySelector('[aria-label="段落列表"]')).toBeNull();
 const canvas = host.querySelector('[aria-label="段落编辑与创建"]')!;
 const properties = host.querySelector('[aria-label="段落属性"]')!;
 expect(canvas.querySelector('textarea')).toBeTruthy(); expect(properties.querySelector('textarea')).toBeNull();
 await click('添加段落'); expect(canvas.querySelectorAll('ol > li')).toHaveLength(2);
 await act(async () => setInput(properties.querySelector<HTMLInputElement>('input')!, '任务'));
 await act(async () => setInput(canvas.querySelector<HTMLTextAreaElement>('[aria-label="段落正文 任务"]')!, '执行任务'));
 await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="上移 任务"]')!.click());
 expect(canvas.querySelectorAll('ol > li')[0].textContent).toContain('1. 任务');
 expect(canvas.querySelectorAll('ol > li pre')).toHaveLength(0);
 await act(async () => canvas.querySelector<HTMLButtonElement>('[data-slot="collapsible-trigger"]')!.click());
 const preview = canvas.querySelector<HTMLElement>('[aria-label="提示词源码预览"]')!;
 expect(canvas.querySelectorAll('[aria-label="提示词源码预览"]')).toHaveLength(1);
 expect(preview.textContent).toContain('执行任务'); expect(preview.textContent).toContain(section.body);
 expect(preview.textContent!.indexOf('任务')).toBeLessThan(preview.textContent!.indexOf('角色'));
 await act(async () => properties.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
 expect(preview.textContent).not.toContain('执行任务'); expect(preview.textContent).toContain(section.body);
 await click('隐藏版本');
 expect(host.querySelector('[aria-label="版本导航"]')).toBeNull();
 expect([...host.querySelectorAll('button')].find(b => b.textContent === '显示版本')?.getAttribute('aria-expanded')).toBe('false');
 expect(host.querySelector('.prompt-workspace-collapsed')).toBeTruthy();
 expect(canvas.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('执行任务');
 expect(host.textContent).toContain('有未保存修改');
 await click('显示版本');
 expect(host.querySelector('[aria-label="版本导航"]')).toBeTruthy();
 expect([...host.querySelectorAll('button')].find(b => b.textContent === '隐藏版本')?.getAttribute('aria-expanded')).toBe('true');
 expect(host.querySelector('.prompt-workspace-collapsed')).toBeNull();
 expect(properties.querySelector<HTMLInputElement>('input')!.value).toBe('任务');
 expect(canvas.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('执行任务');
 await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="编辑段落 角色"]')!.click());
 expect(properties.querySelector<HTMLInputElement>('input')!.value).toBe('角色');
 expect(canvas.querySelector<HTMLTextAreaElement>('[aria-label="段落正文 角色"]')!.value).toBe(section.body);
});

it('saves changed draft before freezing the returned revision with a commit note', async () => {
 serve(); await open(); await act(async () => setInput(host.querySelector<HTMLTextAreaElement>('textarea')!, '修改后的提示词'));
 let changed = prompt.content, savedRevision = 1;
 const version = { version: 1, published_at: prompt.updated_at, note: '明确回答边界', checksum: 'test', renderer_version: 'prompt-v1', content: changed };
 request.mockImplementation(async (path: string, data?: Record<string, unknown>) => {
   if (path.endsWith('/versions')) return { items: savedRevision === 1 ? [] : [{ ...version, content: changed }] };
   if (path.endsWith('/save')) { changed = data!.content as typeof content; savedRevision = 2; return { ...prompt, revision: savedRevision, content: changed }; }
   if (path.endsWith('/publish')) return { status: 'succeeded', version: 1 };
   if (path === 'product/prompts/p1') return { ...prompt, revision: savedRevision, latest_version: 1, content: changed };
   throw new Error(path);
 });
 await click('保存新版本'); expect(document.querySelector('[role="dialog"]')!.textContent).toContain('变更预览');
 await act(async () => setInput(document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!, '明确回答边界'));
 await click('确认保存新版本');
 const writes = request.mock.calls.filter(([path]) => path.endsWith('/save') || path.endsWith('/publish'));
 expect(writes.map(([path]) => path.split('/').at(-1))).toEqual(['save', 'publish']);
 expect(writes[1][1]).toMatchObject({ revision: 2, note: '明确回答边界' });
 expect(host.textContent).toContain('新版本 v1 已保存'); expect(host.querySelector('[aria-label="段落编辑与创建"]')).toBeNull(); expect(host.textContent).toContain('修改后的提示词');
});

it('keeps all versions visible and disabled until the changed draft is saved before switching or copying a version', async () => {
 const oldContent = { ...content, sections: [{ ...section, body: '旧版内容' }] };
 const version = { version: 1, published_at: prompt.updated_at, note: '首版', checksum: 'test', renderer_version: 'prompt-v1', content: oldContent };
 let draft = content, revision = 1;
 request.mockImplementation(async (path: string, data?: Record<string, unknown>) => {
   if (path.startsWith('product/prompts?')) return { items: [{ ...prompt, latest_version: 1 }], total: 1 };
   if (path.endsWith('/versions')) return { items: [version] };
   if (path.endsWith('/save')) { draft = data!.content as typeof content; revision = 2; return { ...prompt, revision, latest_version: 1, content: draft }; }
   if (path.endsWith('/restore-version')) return { ...prompt, revision: 3, latest_version: 1, content: oldContent };
   return { ...prompt, revision, latest_version: 1, content: draft };
 });
 await act(async()=>root.render(<PromptsPage/>)); await click('测试方案'); expect(host.querySelector('[aria-label="段落编辑与创建"]')).toBeNull(); expect(host.textContent).toContain('旧版内容');
 expect(host.querySelector('[aria-label="搜索版本"]')).toBeNull();
 await click('编辑当前草稿');
 const body = host.querySelector<HTMLTextAreaElement>('[aria-label="段落编辑与创建"] textarea')!;
 expect(body.rows).toBe(3);
 await act(async () => setInput(body, '尚未保存的正文'));
 const historyButton = [...host.querySelectorAll<HTMLButtonElement>('.prompt-version-list button')][0];
 expect(historyButton.disabled).toBe(true); expect(host.textContent).toContain('保存草稿后可切换版本');
 expect([...host.querySelectorAll('button')].find(b => b.textContent === '新版本')?.disabled).toBe(true);
 expect([...host.querySelectorAll('button')].find(b => b.textContent === '版本历史')?.disabled).toBe(true);
 await act(async () => historyButton.click()); expect(body.value).toBe('尚未保存的正文');
 expect(host.querySelector<HTMLButtonElement>('[aria-label="编辑当前草稿"]')!.disabled).toBe(false);
 await click('保存草稿'); expect(historyButton.disabled).toBe(false);
 expect(host.textContent).not.toContain('保存草稿后可切换版本');
 await act(async () => historyButton.click()); expect(host.querySelector('[aria-label="段落编辑与创建"]')).toBeNull(); expect(host.textContent).toContain('旧版内容');
 expect(request.mock.calls.some(([path]) => path.endsWith('/restore-version'))).toBe(false);
 await click('基于此版本创建新版本'); await click('取消'); expect(request.mock.calls.some(([path]) => path.endsWith('/restore-version'))).toBe(false);
 await click('基于此版本创建新版本'); await click('确认并编辑');
 expect(request.mock.calls.find(([path]) => path.endsWith('/restore-version'))?.[1]).toEqual({ revision: 2, version: 1 });
 expect(host.querySelector<HTMLTextAreaElement>('[aria-label="段落编辑与创建"] textarea')!.value).toBe('旧版内容'); expect(version.content).toEqual(oldContent);
});


it('loads persistent export summaries and fetches exact file contents only in read-only details', async () => {
 const record = { id:'record-1', kind:'export', actor_id:'root', actor_name:'操作管理员', created_at:prompt.updated_at, source_ip:'127.0.0.1', ip_source:'socket', prompt_id:'p1', prompt_name:'测试方案', version:1, format:'xml', mode:'filled', filename:'prompt-p1-v1-filled.xml', content_type:'application/xml; charset=utf-8', checksum:'abc', status:'generated', error:null, target_server:null };
 request.mockImplementation(async (path:string) => path.startsWith('product/prompts/records?')?{items:[record],total:1}:{...record,content:'<prompt>实际文件内容 &amp; 原样留档</prompt>'});
 await act(async () => root.render(<PromptRecordsPage kind="export" />));
 expect(host.textContent).toContain('操作管理员'); expect(host.textContent).toContain('已生成'); expect(host.textContent).not.toContain('实际文件内容');
 await click('查看详情');
 expect(document.querySelector('[aria-label="记录文件内容"]')!.textContent).toBe('<prompt>实际文件内容 &amp; 原样留档</prompt>');
 expect(document.querySelector('[role="dialog"]')!.textContent).toContain('直连对端');
 expect(request.mock.calls.every(([, , options])=>options.method==='GET')).toBe(true);
});

it('queries the persistent send log without manufacturing sends and explains receiving semantics', async () => {
 request.mockResolvedValue({items:[],total:0});
 await act(async () => root.render(<PromptRecordsPage kind="send" />));
 expect(host.textContent).toContain('保留原出站发送流程的历史结果'); expect(host.textContent).toContain('暂无发送记录');
 expect(request.mock.calls[0][0]).toContain('records?kind=send');
 expect(request.mock.calls.every(([, , options])=>options.method==='GET')).toBe(true);
});

it('does not query file record contents for an administrator without prompt permission', async () => {
 mode.role='admin';mode.tenantId='tenant-a';
 await act(async () => root.render(<PromptRecordsPage kind="export" />));
 expect(request).not.toHaveBeenCalled();expect(host.textContent).toContain('无权查看提示词记录');
});

it('offers tags from the server facet and submits multiple OR tag filters with clear and remove controls',async()=>{
 request.mockImplementation(async(path:string)=>{
   if(path.startsWith('product/prompts?'))return {items:[{...prompt,tags:['当前页']}],total:1,tag_options:['当前页','其他页标签','QA,中文']};
   throw new Error(path);
 });
 await act(async()=>root.render(<PromptsPage/>));
 await click('筛选标签');
 expect(document.querySelector('[aria-label="筛选标签 其他页标签"]')).toBeTruthy();
 await click('筛选标签 其他页标签');await click('筛选标签 QA,中文');
 const last=request.mock.calls.at(-1)![0] as string;
 expect(JSON.parse(new URLSearchParams(last.split('?')[1]).get('tags')!)).toEqual(['其他页标签','QA,中文']);
 expect(host.querySelector('[aria-label="移除筛选标签 其他页标签"]')).toBeTruthy();
 await click('移除筛选标签 其他页标签');
 expect(JSON.parse(new URLSearchParams((request.mock.calls.at(-1)![0] as string).split('?')[1]).get('tags')!)).toEqual(['QA,中文']);
 await click('清空标签');expect(new URLSearchParams((request.mock.calls.at(-1)![0] as string).split('?')[1]).has('tags')).toBe(false);
});

it('reuses multiple catalog tags with their colors in a new prompt without retyping',async()=>{
 serve();
 request.mockImplementation(async(path:string)=>path==='product/prompts/tags'?{items:[{name:'已存在甲',color:'#112233'},{name:'已存在乙',color:'#445566'}]}:{items:[],total:0});
 await act(async()=>root.render(<PromptsPage/>));await click('创建方案');
 await click('选择已有标签');await click('选择已有标签 已存在甲');await click('选择已有标签 已存在乙');
 await act(async()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
 expect(document.querySelector('[aria-label="已添加标签"]')?.textContent).toContain('已存在甲');
 const dialog=document.querySelector('[role="dialog"]')!;await act(async()=>setInput(dialog.querySelector<HTMLInputElement>('input')!,'复用标签方案'));
 request.mockRejectedValueOnce(new ApiError('停止在测试边界',400,'test',{},false));
 await act(async()=>[...dialog.querySelectorAll('button')].find(b=>b.textContent==='创建方案')!.click());
 expect(request.mock.calls.find(([path,body])=>path==='product/prompts'&&body)?.[1]).toMatchObject({tags:['已存在甲','已存在乙'],tag_colors:{已存在甲:'#112233',已存在乙:'#445566'}});
});

it('offers shared column settings and guards unpublished and public read-only list actions',async()=>{
 const publicPrompt={...prompt,id:'public-prompt',name:'公开方案',owner_id:null,editable:false,latest_version:1};
 mode.role='dealer';mode.tenantId='tenant-a';
 request.mockResolvedValue({items:[{...prompt,owner_id:'tenant-a'},publicPrompt],total:2});
 await act(async()=>root.render(<PromptsPage/>));
 expect(host.querySelector('[aria-label="编辑列"]')).toBeTruthy();
 const rows=[...host.querySelectorAll('tbody tr')];
 const draftRow=rows.find(row=>row.textContent?.includes('测试方案'))!;
 expect([...draftRow.querySelectorAll('button')].find(b=>b.textContent==='导出')?.disabled).toBe(true);
 const publicRow=rows.find(row=>row.textContent?.includes('公开方案'))!;
 expect([...publicRow.querySelectorAll('button')].find(b=>b.textContent==='导出')?.disabled).toBe(false);
 expect([...publicRow.querySelectorAll('button')].find(b=>b.textContent==='第三方读取')?.disabled).toBe(true);
 expect([...publicRow.querySelectorAll('button')].find(b=>b.textContent==='删除')?.disabled).toBe(true);
});

it('opens a published list export and confirms recoverable deletion through the archive API',async()=>{
 request.mockImplementation(async(path:string,body?:Record<string,unknown>)=>{
  if(path.startsWith('product/prompts?'))return {items:[{...prompt,latest_version:1}],total:1};
  if(path.endsWith('/versions/1'))return {content:{...content,variables:[{id:'sample',name:'sample',label:'示例',group:'',description:'',type:'text',source:'admin',required:false}]}};
  if(path.endsWith('/archive'))return {...prompt,archived:true,revision:2};
  throw new Error(path);
 });
 await act(async()=>root.render(<PromptsPage/>));await click('导出');
 expect(document.querySelector('[role="dialog"]')?.textContent).toContain('导出「测试方案」v1');
 expect(document.querySelector('[role="dialog"]')?.textContent).toContain('下载模板文件');
 expect(document.querySelector('textarea')).toBeNull();
 await chooseSelect(document.querySelector('[aria-label="导出方式"]')!, 'filled');
 await act(async()=>setInput(document.querySelector<HTMLTextAreaElement>('[aria-label="导出变量 sample"]')!,'临时内容'));
 await click('取消');expect(document.querySelector('[role="alertdialog"]')).toBeTruthy();
 await click('继续设置');expect(document.querySelector<HTMLTextAreaElement>('[aria-label="导出变量 sample"]')!.value).toBe('临时内容');
 await chooseSelect(document.querySelector('[aria-label="导出方式"]')!, 'template');await click('取消');expect(document.querySelector('[role="alertdialog"]')).toBeNull();await click('删除');
 expect(document.querySelector('[role="dialog"]')?.textContent).toContain('保留历史版本和操作记录');
 await click('确认删除');expect(request.mock.calls.find(([path])=>path.endsWith('/archive'))?.[1]).toEqual({revision:1});
});


it('locks a list deletion with an unknown result and verifies without repeating the archive request',async()=>{
 let archived=false;
 request.mockImplementation(async(path:string)=>{
  if(path.startsWith('product/prompts?'))return {items:[prompt],total:1};
  if(path.endsWith('/archive'))throw new ApiError('结果未知',0,'network_error',{},true);
  if(path==='product/prompts/p1')return {...prompt,archived};
  throw new Error(path);
 });
 await act(async()=>root.render(<PromptsPage/>));await click('删除');await click('确认删除');
 expect(document.querySelector('[role="dialog"]')?.textContent).toContain('核实操作结果');
 expect([...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button=>button.textContent==='确认删除')?.disabled).toBe(true);
 archived=true;await click('核实操作结果');expect(document.querySelector('[role="dialog"]')).toBeNull();
 expect(request.mock.calls.filter(([path])=>path.endsWith('/archive'))).toHaveLength(1);
});


it('carries an unmatched catalog search into a new pending tag without retyping or saving',async()=>{
 request.mockImplementation(async(path:string)=>path==='product/prompts/tags'?{items:[]}:{items:[],total:0});
 await act(async()=>root.render(<PromptsPage/>));await click('创建方案');await click('选择已有标签');
 await act(async()=>setInput(document.querySelector<HTMLInputElement>('[aria-label="搜索已有标签"]')!,'待创建的新标签'));
 await click('新增「待创建的新标签」');
 expect(document.querySelector('[aria-label="搜索已有标签"]')).toBeNull();
 expect(document.querySelector<HTMLInputElement>('[aria-label="标签内容"]')!.value).toBe('待创建的新标签');
 expect(document.querySelector('[aria-label="已添加标签"]')).toBeNull();
 expect(request.mock.calls.every(([, , options])=>options.method==='GET')).toBe(true);
 await click('取消');expect(document.querySelector('[role="alertdialog"]')).toBeTruthy();await click('继续编辑');
 expect(document.querySelector<HTMLInputElement>('[aria-label="标签内容"]')!.value).toBe('待创建的新标签');
});

it('shows empty draft content validation once in Chinese on both editor tabs', async () => {
 const empty = { sections: [], variables: [], configText: '{}' };
 await act(async () => root.render(<ContentEditor content={empty} onChange={() => {}} readOnly={false} values={{}} onValues={() => {}} />));
 const check = () => {
  expect(host.textContent?.match(/至少需要一个启用段落。/g)).toHaveLength(1);
  expect(host.textContent).toContain('校验问题（1）');
  expect(host.textContent).toContain('提示词段落：至少需要一个启用段落。');
  expect(host.textContent).not.toContain('sections：');
  expect(host.querySelector('[aria-label="预览校验"]')).toBeNull();
 };
 check(); await click('完整预览'); check();
});

it('retains preview-specific value errors alongside content validation', async () => {
 const invalid = { ...content, sections: [], variables: [{ id: 'v1', name: 'name', label: '姓名', group: '', description: '', type: 'text' as const, source: 'admin' as const, required: true }] };
 await act(async () => root.render(<ContentEditor content={invalid} onChange={() => {}} readOnly={false} values={{}} onValues={() => {}} />));
 await click('完整预览');
 await chooseSelect(host.querySelector('[aria-label="预览模式"]')!, 'filled');
 expect(host.textContent?.match(/至少需要一个启用段落。/g)).toHaveLength(1);
 expect(host.querySelector('[aria-label="预览校验"]')?.textContent).toContain('缺少必填值：姓名。');
});

it('keeps standalone preview content errors visible and actions blocked', async () => {
 await act(async () => root.render(<PromptPreview content={{ sections: [], variables: [], configText: '{}' }} values={{}} onValues={() => {}} download={() => {}} readAccess={() => {}} />));
 expect(host.querySelector('[aria-label="预览校验"]')?.textContent).toContain('提示词段落：至少需要一个启用段落。');
 expect([...host.querySelectorAll('button')].find(button => button.textContent === '下载模板文件')?.disabled).toBe(true);
 expect([...host.querySelectorAll('button')].find(button => button.textContent === '第三方读取说明')?.disabled).toBe(false);
});

const sharedVariable = { id: 'v-name', name: 'name', label: '姓名', group: '', description: '称呼用户', type: 'text' as const, source: 'user_profile' as const, required: true };
const twoSections: PromptContent = { ...content, variables: [sharedVariable], sections: [section, { ...section, id: 'stable-b', title: '任务', body: '帮助 {{name}}，{{name}}' }] };
function InteractiveEditor({ readOnly = false }: { readOnly?: boolean }) {
 const [value, setValue] = useState(twoSections);
 return <ContentEditor content={value} onChange={setValue} readOnly={readOnly} values={{}} onValues={() => {}} />;
}
it('selects directly editable blocks and synchronizes the active properties and shared references', async () => {
 await act(async () => root.render(<InteractiveEditor />));
 expect(host.querySelectorAll('.prompt-document textarea')).toHaveLength(2);
 const taskBody = host.querySelector<HTMLTextAreaElement>('[aria-label="段落正文 任务"]')!;
 await act(async () => taskBody.focus());
 const properties = host.querySelector('[aria-label="段落属性"]')!;
 expect(properties.querySelector<HTMLInputElement>('input')!.value).toBe('任务');
 expect(properties.textContent).toContain('当前段落引用（1）');
 expect(properties.textContent).toContain('姓名 · 用户资料 · 文本 · 必填');
 expect(properties.textContent).toContain('称呼用户');
 await act(async () => setInput(taskBody, '直接修改 {{missing}}'));
 expect(host.querySelector<HTMLTextAreaElement>('[aria-label="段落正文 角色"]')!.value).toBe(section.body);
 expect(properties.textContent).toContain('未声明的变量');
 await chooseSelect(properties.querySelector('[aria-label="插入已声明变量"]')!, 'name');
 expect(taskBody.value).toContain('{{name}}');
 expect(properties.textContent).toContain('当前段落引用（2）');
 await click('管理共享变量定义');
 expect(host.querySelector('input[value="称呼用户"]')).toBeTruthy();
 expect(host.querySelectorAll('input[value="name"]')).toHaveLength(1);
});

it('inserts between blocks, appends, duplicates and deletes without hiding neighboring text', async () => {
 await act(async () => root.render(<InteractiveEditor />));
 await click('在第 1 段后插入段落');
 const blocks = () => [...host.querySelectorAll('.prompt-document ol > li')];
 expect(blocks()).toHaveLength(3);
 expect(blocks()[1].textContent).toContain('2. 新段落');
 expect(host.querySelectorAll('.prompt-document textarea')).toHaveLength(3);
 await click('复制段落'); expect(blocks()).toHaveLength(4);
 expect(host.querySelector<HTMLInputElement>('[aria-label="段落属性"] input')!.value).toBe('新段落 副本');
 await click('删除段落'); expect(blocks()).toHaveLength(3);
 await click('添加段落'); expect(blocks()).toHaveLength(4);
 expect(blocks()[3].textContent).toContain('4. 新段落');
});

it('only starts reordering from the drag handle and preserves selected section identity after a drop', async () => {
 await act(async () => root.render(<InteractiveEditor />));
 const blocks = () => [...host.querySelectorAll<HTMLElement>('.prompt-document ol > li')];
 expect(blocks().every(block => !block.draggable)).toBe(true);
 expect([...host.querySelectorAll<HTMLButtonElement>('.prompt-drag-handle')].every(handle => handle.draggable)).toBe(true);
 const transfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
 const dragEvent = (type: string) => { const event = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(event, 'dataTransfer', { value: transfer }); return event; };
 await act(async () => { host.querySelector('textarea')!.dispatchEvent(dragEvent('dragstart')); });
 await act(async () => { blocks()[1].dispatchEvent(dragEvent('drop')); });
 expect(blocks()[0].textContent).toContain('1. 角色');
 await act(async () => host.querySelector('[aria-label="拖动排序 角色"]')!.dispatchEvent(dragEvent('dragstart')));
 await act(async () => blocks()[1].dispatchEvent(dragEvent('drop')));
 expect(transfer.setData).toHaveBeenCalledWith('text/plain', 'stable-a');
 expect(blocks()[0].textContent).toContain('1. 任务');
 expect(blocks()[1].querySelector('textarea')!.value).toBe(section.body);
 expect(blocks()[1].classList.contains('prompt-section-selected')).toBe(true);
 expect(host.querySelector<HTMLInputElement>('[aria-label="段落属性"] input')!.value).toBe('角色');
 await click('上移 角色'); expect(blocks()[0].textContent).toContain('1. 角色');
});

it('collapses preview without losing draft text and keeps a read-only document immutable', async () => {
 await act(async () => root.render(<InteractiveEditor readOnly />));
 expect(host.querySelector('[aria-label="提示词源码预览"]')).toBeNull();
 const trigger = host.querySelector<HTMLButtonElement>('[data-slot="collapsible-trigger"]')!;
 await act(async () => trigger.click());
 expect(host.querySelector('[aria-label="提示词源码预览"]')?.textContent).toContain(section.body);
 await act(async () => trigger.click());
 expect(host.querySelector('[aria-label="提示词源码预览"]')).toBeNull();
 expect([...host.querySelectorAll<HTMLTextAreaElement>('.prompt-document textarea')].every(body => body.readOnly)).toBe(true);
 expect([...host.querySelectorAll<HTMLButtonElement>('.prompt-drag-handle')].every(handle => handle.disabled && !handle.draggable)).toBe(true);
 expect([...host.querySelectorAll('button')].find(button => button.textContent === '添加段落')?.disabled).toBe(true);
 expect(host.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe(section.body);
});

it('saves inline edits and block order with the original revision and restores them when reopened', async () => {
 let server = { ...prompt, content: twoSections };
 request.mockImplementation(async (path: string, data?: { content: typeof twoSections; revision: number }) => {
  if (path.startsWith('product/prompts?')) return { items: [server], total: 1 };
  if (path === 'product/prompts/p1') return server;
  if (path.endsWith('/save')) { server = { ...server, content: data!.content, revision: data!.revision + 1 }; return server; }
  if (path.endsWith('/versions') || path === 'product/prompts/tags') return { items: [] };
  throw new Error(path);
 });
 await open();
 await act(async () => setInput(host.querySelector<HTMLTextAreaElement>('[aria-label="段落正文 任务"]')!, '已保存的任务 {{name}}'));
 await click('上移 任务'); await click('保存草稿');
 const saved = request.mock.calls.find(([path]) => path.endsWith('/save'))![1];
 expect(saved.revision).toBe(1);
 expect(saved.content.sections.map((section: { id: string }) => section.id)).toEqual(['stable-b', 'stable-a']);
 expect(saved.content.sections[0].body).toBe('已保存的任务 {{name}}');
 await click('返回列表'); await click('编辑');
 expect(host.querySelector('.prompt-document ol > li')?.textContent).toContain('1. 任务');
 expect(host.querySelector<HTMLTextAreaElement>('[aria-label="段落正文 任务"]')!.value).toBe('已保存的任务 {{name}}');
 expect(host.textContent).toContain('草稿已保存');
});

const exportContent = { ...content, sections: [{ ...section, body: '你好 {{name}}' }], variables: [{ ...sharedVariable, source: 'admin' as const }] };
function setupExport(onClose = vi.fn()) {
 const client = { request: request as never };
 return { onClose, client, element: <PublishedPromptDialog client={client} id="p1" name="测试方案" version={1} action="export" actor="root" onClose={onClose} /> };
}
it('keeps template export free of fill inputs and ignores hidden values while retaining them for filled export', async () => {
 request.mockResolvedValue({ content: exportContent });
 const { element, onClose } = setupExport();
 await act(async () => root.render(element));
 const dialog = () => document.querySelector('[role="dialog"]')!;
 expect(dialog().textContent).toContain('不会修改方案草稿或已发布版本');
 expect(dialog().querySelector('textarea')).toBeNull();
 expect(dialog().querySelector('[contenteditable="true"]')).toBeNull();
 expect(dialog().querySelector('[aria-label="提示词源码预览"]')?.tagName).toBe('PRE');
 await chooseSelect(dialog().querySelector('[aria-label="导出方式"]')!, 'filled');
 expect(dialog().textContent).toContain('本次导出变量值');
 await act(async () => setInput(dialog().querySelector<HTMLTextAreaElement>('[aria-label="导出变量 name"]')!, '小明'));
 await chooseSelect(dialog().querySelector('[aria-label="导出方式"]')!, 'template');
 expect(dialog().querySelector('textarea')).toBeNull();
 await chooseSelect(dialog().querySelector('[aria-label="导出方式"]')!, 'filled');
 expect(dialog().querySelector<HTMLTextAreaElement>('[aria-label="导出变量 name"]')!.value).toBe('小明');
 await click('取消');
 expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('放弃本次导出设置？');
 expect(document.querySelector('[role="alertdialog"]')?.textContent).not.toContain('继续编辑');
 await click('继续设置');
 expect(dialog().querySelector<HTMLTextAreaElement>('[aria-label="导出变量 name"]')!.value).toBe('小明');
 await chooseSelect(dialog().querySelector('[aria-label="导出方式"]')!, 'template');
 await click('取消'); expect(onClose).toHaveBeenCalledOnce();
 expect(document.querySelector('[role="alertdialog"]')).toBeNull();
 expect(request.mock.calls.every(([path]) => path.endsWith('/versions/1'))).toBe(true);
});

it('protects a pending export, submits only the active export parameters and resets the download baseline', async () => {
 let resolveRender!: (result: object) => void;
 request.mockImplementation((path: string) => path.endsWith('/render') ? new Promise(resolve => { resolveRender = resolve; }) : Promise.resolve({ content: exportContent }));
 const { element, onClose } = setupExport();
 const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
 const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
 Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:export-test') });
 Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
 const anchor = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
 try {
  await act(async () => root.render(element));
  const dialog = () => document.querySelector('[role="dialog"]')!;
  await chooseSelect(dialog().querySelector('[aria-label="导出方式"]')!, 'filled');
  await act(async () => setInput(dialog().querySelector<HTMLTextAreaElement>('[aria-label="导出变量 name"]')!, '小明'));
  await click('下载填值文件');
  expect(request.mock.calls.at(-1)?.[1]).toEqual({ format: 'markdown', mode: 'filled', values: { admin: { name: '小明' } } });
  expect([...dialog().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '取消')?.disabled).toBe(true);
  await act(async () => dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => resolveRender({ text: '你好 小明', issues: [], filename: 'prompt.md', content_type: 'text/markdown' }));
  await click('取消'); expect(onClose).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  onClose.mockClear();
  await chooseSelect(dialog().querySelector('[aria-label="导出方式"]')!, 'template');
  await click('下载模板文件');
  expect(request.mock.calls.at(-1)?.[1]).toEqual({ format: 'markdown', mode: 'template' });
  await act(async () => resolveRender({ text: '你好 {{name}}', issues: [], filename: 'prompt.md', content_type: 'text/markdown' }));
  await click('取消'); expect(onClose).toHaveBeenCalledOnce();
  await new Promise(resolve => setTimeout(resolve, 1100));
 } finally {
  anchor.mockRestore();
  if (createDescriptor) Object.defineProperty(URL, 'createObjectURL', createDescriptor); else Reflect.deleteProperty(URL, 'createObjectURL');
  if (revokeDescriptor) Object.defineProperty(URL, 'revokeObjectURL', revokeDescriptor); else Reflect.deleteProperty(URL, 'revokeObjectURL');
 }
});

it('uses the export confirmation for Escape, close button and backdrop, then resets settings when reopened', async () => {
 request.mockResolvedValue({ content: exportContent });
 const { element, onClose } = setupExport();
 await act(async () => root.render(element));
 await new Promise(resolve => setTimeout(resolve, 0));
 await chooseSelect(document.querySelector('[aria-label="导出方式"]')!, 'filled');
 await act(async () => setInput(document.querySelector<HTMLTextAreaElement>('[aria-label="导出变量 name"]')!, '临时值'));
 for (const close of [
  () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  () => document.querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')!.click(),
  () => document.querySelector('[data-slot="dialog-overlay"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })),
 ]) {
  await act(async () => { close(); });
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('放弃本次导出设置？');
  await click('继续设置');
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="导出变量 name"]')!.value).toBe('临时值');
 }
 await click('取消'); await click('放弃设置'); expect(onClose).toHaveBeenCalledOnce();
 await act(async () => root.render(<div />));
 await act(async () => root.render(setupExport().element));
 expect(document.querySelector('textarea')).toBeNull();
 await chooseSelect(document.querySelector('[aria-label="导出方式"]')!, 'filled');
 expect(document.querySelector<HTMLTextAreaElement>('[aria-label="导出变量 name"]')!.value).toBe('');
});

it('gives record results consistent semantic badges and preserves unknown results while opening details', async () => {
 const record = { id:'r', kind:'send', actor_id:'root', actor_name:'操作人', created_at:prompt.updated_at, source_ip:null, ip_source:'unknown', prompt_id:'p1', prompt_name:'测试方案', version:1, format:'markdown', mode:'template', filename:'prompt.md', checksum:'abc', error:null, target_server:null };
 const states = ['generated', 'received', 'succeeded', 'pending', 'failed', 'unknown', 'future_state'];
 let resolveDetail!: (result: object) => void;
 request.mockImplementation((path: string) => path.includes('/records?') ? Promise.resolve({ items: states.map(status => ({ ...record, id:status, status })), total: states.length }) : new Promise(resolve => { resolveDetail = resolve; }));
 await act(async () => root.render(<PromptRecordsPage kind="send" />));
 const rows = [...host.querySelectorAll('tbody tr')];
 expect(rows.map(row => row.querySelector('[data-slot="badge"]')?.textContent)).toEqual(['已生成','接收端已确认接收','接收端已确认接收','进行中','失败','结果未知','future_state']);
 expect(rows.map(row => row.querySelector('[data-slot="badge"]')?.className)).toEqual([
  expect.stringContaining('text-success'),expect.stringContaining('text-success'),expect.stringContaining('text-success'),expect.stringContaining('text-info'),expect.stringContaining('text-destructive'),expect.stringContaining('text-warning'),expect.stringContaining('text-muted-foreground'),
 ]);
 await act(async () => rows[4].querySelector('button')!.click());
 expect(host.textContent).toContain('正在读取记录详情…');
 expect([...host.querySelectorAll('tbody button')].every(button => (button as HTMLButtonElement).disabled)).toBe(true);
 await act(async () => resolveDetail({ ...record, status:'failed', error:'发送失败', content:'保留原文件' }));
 const dialog = document.querySelector('[role="dialog"]')!;
 expect(dialog.querySelector('[data-slot="badge"]')?.textContent).toBe('失败');
 expect(dialog.textContent).toContain('发送失败');
 expect(request.mock.calls.every(([, , options]) => options.method === 'GET')).toBe(true);
});

it('shows save progress while preserving revision and close protection until the response arrives', async () => {
 serve(); await open();
 await act(async () => setInput(host.querySelector<HTMLTextAreaElement>('[aria-label="段落正文 角色"]')!, '待保存正文'));
 let resolveSave!: (result: object) => void;
 request.mockImplementation((path: string) => path.endsWith('/save') ? new Promise(resolve => { resolveSave=resolve; }) : Promise.resolve(prompt));
 await click('保存草稿');
 expect(host.textContent).toContain('正在保存草稿…');
 expect([...host.querySelectorAll('button')].find(button => button.textContent === '正在保存…')?.disabled).toBe(true);
 expect([...host.querySelectorAll('button')].find(button => button.textContent === '返回列表')?.disabled).toBe(true);
 expect(request.mock.calls.find(([path]) => path.endsWith('/save'))?.[1]).toMatchObject({ revision:1 });
 await act(async () => resolveSave({ ...prompt, revision:2, content:{...content, sections:[{...section, body:'待保存正文'}]} }));
 expect(host.textContent).not.toContain('正在保存草稿…');
 expect(host.querySelector<HTMLTextAreaElement>('[aria-label="段落正文 角色"]')!.value).toBe('待保存正文');
});

function PreviewStateEditor() {
 const [value, setValue] = useState<PromptContent>({ ...twoSections, variables:[{...sharedVariable,type:'number',source:'admin'}] });
 const [values, setValues] = useState({});
 return <ContentEditor content={value} onChange={setValue} readOnly={false} values={values} onValues={setValues} />;
}
it('associates each tab with its panel and preserves preview format, raw invalid JSON, draft and selected section across tabs', async () => {
 await act(async () => root.render(<PreviewStateEditor />));
 for (const tab of host.querySelectorAll('[role="tab"]')) {
  const panel = document.getElementById(tab.getAttribute('aria-controls')!);
  expect(panel?.getAttribute('role')).toBe('tabpanel');
  expect(panel?.getAttribute('aria-labelledby')).toBe(tab.id);
 }
 await act(async () => host.querySelector<HTMLTextAreaElement>('[aria-label="段落正文 任务"]')!.focus());
 await act(async () => setInput(host.querySelector<HTMLTextAreaElement>('[aria-label="段落正文 任务"]')!, '保留选中和正文'));
 await click('完整预览');
 const panel = () => host.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"]')!;
 await chooseSelect(panel().querySelector('[aria-label="输出格式"]')!, 'xml');
 await chooseSelect(panel().querySelector('[aria-label="预览模式"]')!, 'filled');
 await act(async () => setInput(panel().querySelector<HTMLTextAreaElement>('[aria-label="示例 name"]')!, '1e'));
 expect(panel().textContent).toContain('请输入合法 JSON 值');
 await click('段落编辑');
 expect(host.querySelector('[aria-label="编辑段落 任务"]')?.getAttribute('aria-pressed')).toBe('true');
 expect(host.querySelector<HTMLTextAreaElement>('[aria-label="段落正文 任务"]')!.value).toBe('保留选中和正文');
 await click('完整预览');
 expect(panel().querySelector<HTMLTextAreaElement>('[aria-label="示例 name"]')!.value).toBe('1e');
 expect(panel().querySelector('[aria-label="输出格式"]')?.textContent).toContain('XML');
 expect(panel().querySelector('[aria-label="预览模式"]')?.textContent).toContain('填值结果');
 expect(panel().textContent).toContain('请输入合法 JSON 值');
});

it('notifies once after a confirmed draft save without repeating the success message in the page', async () => {
 const success = vi.spyOn(toast, 'success').mockReturnValue('draft-save-test');
 try {
  serve(); await open();
  await act(async () => setInput(host.querySelector<HTMLTextAreaElement>('[aria-label="段落正文 角色"]')!, '成功保存内容'));
  request.mockResolvedValue({ ...prompt, revision:2, content:{...content, sections:[{...section,body:'成功保存内容'}]} });
  await click('保存草稿');
  expect(success).toHaveBeenCalledExactlyOnceWith('草稿已保存。发布仍需通过完整校验。');
  expect(host.textContent).not.toContain('草稿已保存。发布仍需通过完整校验。');
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="段落正文 角色"]')!.value).toBe('成功保存内容');
 } finally { success.mockRestore(); }
});

it.each([
 ['明确失败', new ApiError('保存被拒绝', 400, 'invalid_input', {}, false), false],
 ['结果未知', new ApiError('结果未知', 0, 'network_error', {}, true), true],
] as const)('does not emit a success notification when draft save has %s', async (_name, failure, unknown) => {
 const success = vi.spyOn(toast, 'success').mockReturnValue('draft-save-test');
 try {
  serve(); await open();
  await act(async () => setInput(host.querySelector<HTMLTextAreaElement>('[aria-label="段落正文 角色"]')!, '保留当前输入'));
  request.mockRejectedValue(failure);
  await click('保存草稿');
  expect(success).not.toHaveBeenCalled();
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="段落正文 角色"]')!.value).toBe('保留当前输入');
  expect(host.textContent).toContain(failure.message);
  expect(host.textContent?.includes('上次写入结果未确认')).toBe(unknown);
 } finally { success.mockRestore(); }
});
