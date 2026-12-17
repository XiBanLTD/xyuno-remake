// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { CopyableText } from './copyable-text';
import { toast } from 'sonner';
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
test('copies complete value, reports success and failure, and omits empty copy actions', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const host = document.createElement('div'), root = createRoot(host);
  const value = 'account_' + 'a'.repeat(200);
  await act(async () => root.render(<CopyableText value={value} label="账号 ID" />));
  await act(async () => host.querySelector('button')!.click());
  expect(writeText).toHaveBeenCalledWith(value);
  expect(toast.success).toHaveBeenCalledWith('已复制账号 ID');
  writeText.mockRejectedValueOnce(new Error('denied'));
  await act(async () => host.querySelector('button')!.click());
  expect(toast.error).toHaveBeenCalledWith('复制失败，请手动复制');
  expect(host.querySelector('button')!.disabled).toBe(false);
  await act(async () => root.render(<CopyableText value=" " label="账号 ID" />));
  expect(host.textContent).toBe('—');
  expect(host.querySelector('button')).toBeNull();
  await act(async () => root.unmount());
});

test('blocks repeated clicks until the clipboard operation settles', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let finish!: () => void;
  const writeText = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const host = document.createElement('div'), root = createRoot(host);
  await act(async () => root.render(<CopyableText value=" account-id " label="账号 ID" />));
  await act(async () => { host.querySelector('button')!.click(); host.querySelector('button')!.click(); });
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(writeText).toHaveBeenCalledWith(' account-id ');
  expect(host.querySelector('button')!.disabled).toBe(true);
  await act(async () => finish());
  expect(host.querySelector('button')!.disabled).toBe(false);
  await act(async () => root.unmount());
});
