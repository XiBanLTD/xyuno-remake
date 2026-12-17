// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ListLoading, ListState } from './list-state';
it('preserves service state slots, alert and delayed visible loading label', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => root.render(<ListState title="失败" text="说明" error compact illustration={<div>插图</div>} action={<button>重试</button>} />));
  expect(host.querySelector('[role=alert]')?.textContent).toBe('失败说明');
  expect(host.textContent).toBe('插图失败说明重试');
  expect(host.firstElementChild?.className).toContain('min-h-36');
  await act(async () => root.render(<ListLoading label="正在加载节点" />));
  await act(async () => vi.advanceTimersByTime(249));
  expect(host.textContent).toBe('');
  await act(async () => vi.advanceTimersByTime(1));
  expect(host.querySelector('[role=status]')?.textContent).toBe('正在加载节点');
  expect(host.querySelectorAll('[aria-hidden=true]')).toHaveLength(5);
  await act(async () => root.unmount());
  vi.useRealTimers();
});
