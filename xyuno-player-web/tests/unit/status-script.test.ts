// 状态栏脚本：保存时移除，渲染时不执行（与 V4 一致），其余状态栏内容不变。
import { describe, expect, test } from 'bun:test';
// @ts-expect-error 前端 contracts 副本是无类型声明的 .mjs
import { inspectPresentation, renderPresentation } from '../../packages/contracts/runtime/role-presentation.mjs';
const sandbox = (fields: Record<string, string>) => ({ version: 2, runtime: 'isolated', ...fields });
const BEFORE = '<div class="scene-bar"><span class="who">雨夜</span><script>document.title="before-script"</script><b>第三幕</b></div>';
const AFTER = '<section class="hud"><script>window.__after = 1</script><p class="hp">体力 {{hp}}</p></section>';
const variables = { hp: { label: '体力', type: 'number', default: 80, mutable: true } };
const scripts = (html: string) => [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(match => match[1]);
describe('状态栏脚本', () => {
  test('保存后脚本被移除，其余内容与展示字段不变', () => {
    const result = inspectPresentation(sandbox({ before: BEFORE, after: AFTER, showcase: '<div id="show"></div>' }), variables);
    expect(result.valid).toBe(true);
    expect(result.presentation.before).toBe('<div class="scene-bar"><span class="who">雨夜</span><b>第三幕</b></div>');
    expect(result.presentation.after).toBe('<section class="hud"><p class="hp">体力 {{hp}}</p></section>');
    expect(result.presentation.showcase).toBe('<div id="show"></div>');
    expect(result.diagnostics.filter((item: { code: string }) => item.code === 'status_script_removed').map((item: { path: string }) => item.path).sort())
      .toEqual(['presentation.after', 'presentation.before']);
  });
  test('渲染不执行状态栏脚本，已存内容同样适用，showcase 脚本不受影响', () => {
    const presentation = sandbox({ before: BEFORE, after: AFTER, showcase: '<script>window.__show = 1</script><div id="show"></div>' });
    const { document } = renderPresentation({ presentation, variables, nonce: 'n0nce', character: '陆时', text: '正文' });
    expect(scripts(document).filter(body => /before-script|__after/.test(body))).toEqual([]);
    expect(document).toContain('雨夜');
    expect(document).toContain('体力 80');
    expect(scripts(document).some(body => body.includes('window.__show'))).toBe(true);
  });
});
