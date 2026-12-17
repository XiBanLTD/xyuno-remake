// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ListEmpty, ListLoading, ListReadState } from './list-layout';
vi.mock('./request-notification', () => ({
  RequestNotification: ({ message, onRetry }: { message?: string; onRetry?: () => void }) =>
    message && onRetry ? <button type="button" onClick={onRetry}>通知重试</button> : null,
}));
it('delays loading and preserves retry and retained content semantics', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const host = document.createElement('div');
  const root = createRoot(host);
  const retry = vi.fn();
  await act(async () => root.render(<ListLoading />));
  expect(host.textContent).toBe('');
  await act(async () => vi.advanceTimersByTime(250));
  expect(host.querySelector('[role=status]')?.textContent).toBe('加载中');
  await act(async () => root.render(<ListReadState loading={false} error="private detail" retained={false} retry={retry} label="工单" />));
  expect(host.textContent).toBe('未能加载工单重试');
  expect(host.querySelectorAll('button')).toHaveLength(1);
  expect(host.querySelector('[role=alert]')).toBeNull();
  expect(host.querySelector('button')?.type).toBe('button');
  await act(async () => host.querySelector('button')!.click());
  expect(retry).toHaveBeenCalledOnce();
  await act(async () => root.render(<ListReadState loading={false} error="detail" retained retry={retry} label="工单" />));
  expect(host.textContent).toBe('通知重试');
  expect(host.querySelectorAll('button')).toHaveLength(1);
  await act(async () => root.render(<ListEmpty title="空" description="说明" action={<button>操作</button>} icon={<span>插图</span>} compact error />));
  expect(host.querySelector('[role=alert]')?.textContent).toBe('空说明');
  expect(host.textContent).toContain('插图');
  await act(async () => root.unmount());
  vi.useRealTimers();
});
it('announces retained refresh only after delay and clears failure on recovery', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const host = document.createElement('div');
  const root = createRoot(host);
  const retry = vi.fn();
  await act(async () => root.render(<ListReadState loading retained retry={retry} label="工单" />));
  await act(async () => vi.advanceTimersByTime(249));
  expect(host.textContent).toBe('');
  await act(async () => vi.advanceTimersByTime(1));
  expect(host.querySelector('[role=status]')?.className).toBe('sr-only');
  expect(host.textContent).toBe('正在刷新工单');
  await act(async () => root.render(<ListReadState loading={false} retained={false} error="失败" retry={retry} label="工单" />));
  expect(host.textContent).toContain('未能加载工单');
  await act(async () => root.render(<ListReadState loading retained={false} error="失败" retry={retry} label="工单" />));
  expect(host.textContent).toBe('');
  await act(async () => vi.advanceTimersByTime(250));
  expect(host.textContent).toBe('正在加载工单');
  await act(async () => root.render(<ListReadState loading={false} retained retry={retry} label="工单" />));
  expect(host.textContent).toBe('');
  await act(async () => root.unmount());
  vi.useRealTimers();
});
