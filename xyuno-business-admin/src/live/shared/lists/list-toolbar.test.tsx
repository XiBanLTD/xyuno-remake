// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ListToolbar } from './list-toolbar';

it('preserves slots, embedded appearance and non-submit refresh semantics', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const refresh = vi.fn();
  const submit = vi.fn();
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => root.render(<form onSubmit={event => { event.preventDefault(); submit(); }}><ListToolbar refresh={refresh} actions={<span>动作</span>} columnEditor={<span>列编辑</span>} below={<p>下方</p>}><input aria-label="搜索" /></ListToolbar></form>));
  const button = host.querySelector('button')!;
  expect(button.type).toBe('button');
  await act(async () => button.click());
  expect(refresh).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
  expect(host.querySelector('section')?.textContent).toBe('动作刷新列编辑下方');
  await act(async () => root.render(<ListToolbar refresh={refresh} embedded loading />));
  expect(host.querySelector('button')?.disabled).toBe(true);
  expect(host.querySelector('button')?.getAttribute('aria-busy')).toBe('true');
  expect(host.querySelector('section')?.className).toBe('min-w-0');
  await act(async () => root.unmount());
  expect(renderToStaticMarkup(<ListToolbar refresh={refresh} />)).toContain('筛选与操作');
});
