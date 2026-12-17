// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { FilterBar } from '@/live/shared/lists/filter-bar';

test('FilterBar leaves application to its caller and preserves form submission', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  const submit = vi.fn((event: React.FormEvent<HTMLFormElement>) => event.preventDefault());
  await act(async () => root.render(<FilterBar onSubmit={submit}><input defaultValue="草稿" /><button>应用筛选</button></FilterBar>));
  expect(submit).not.toHaveBeenCalled();
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(submit).toHaveBeenCalledTimes(1);
  expect(host.querySelector('input')!.value).toBe('草稿');
  await act(async () => root.render(<FilterBar><button type="button">即时筛选</button></FilterBar>));
  expect(host.querySelector('form')).toBeNull();
  expect(host.firstElementChild?.classList.contains('flex-wrap')).toBe(true);
  await act(async () => root.unmount());
});
