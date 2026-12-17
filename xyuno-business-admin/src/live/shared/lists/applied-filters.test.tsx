// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { AppliedFilters } from './applied-filters';

it('shows zero, removes individual filters and retains keyboard focus through the last removal', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  function Example() {
    const [values, setValues] = useState(['0', 'long-id-'.repeat(30)]);
    return <><button id="fallback">筛选</button><AppliedFilters items={values.map(value => ({ key: value, label: '租户', value, onRemove: () => setValues(old => old.filter(item => item !== value)) }))} onClear={() => setValues([])} focusOnEmpty={() => document.getElementById("fallback")?.focus()} /></>;
  }
  await act(async () => root.render(<Example />));
  expect(host.textContent).toContain('租户：0');
  expect(host.textContent).toContain('清空筛选');
  const first = host.querySelector<HTMLButtonElement>('[aria-label^="移除"]')!;
  expect(first.getAttribute('aria-label')).toBe('移除筛选：租户：0');
  await act(async () => first.click());
  expect(document.activeElement).toBe(host.querySelector<HTMLButtonElement>('[aria-label^="移除"]'));
  expect(host.textContent).not.toContain('清空筛选');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label^="移除"]')!.click());
  expect(host.querySelector('[role=group]')).toBeNull();
  expect(document.activeElement).toBe(host.querySelector("#fallback"));
  await act(async () => root.unmount());
  host.remove();
});

it('waits for removed keys across intermediate renders and never focuses clear', async () => {
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  let values = ['a', 'b', 'c', 'd'];
  const render = () => root.render(<><input /><button id="empty">筛选</button><AppliedFilters items={values.map(key => ({key, label: '条件', value: key, onRemove: () => render()}))} onClear={() => render()} focusOnEmpty={() => host.querySelector<HTMLButtonElement>('#empty')!.focus()} /></>);
  await act(async () => render());
  let buttons = host.querySelectorAll<HTMLButtonElement>('[data-applied-filter-remove]');
  buttons[3].focus();
  await act(async () => buttons[3].click());
  expect(document.activeElement).toBe(buttons[3]);
  values = ['a', 'b'];
  await act(async () => render());
  expect(document.activeElement).toBe(host.querySelectorAll('[data-applied-filter-remove]')[1]);
  const clear = [...host.querySelectorAll('button')].find(button => button.textContent === '清空筛选')!;
  clear.focus();
  await act(async () => clear.click());
  values = [];
  await act(async () => render());
  expect(document.activeElement).toBe(host.querySelector('#empty'));
  values = ['a', 'b'];
  await act(async () => render());
  buttons = host.querySelectorAll<HTMLButtonElement>('[data-applied-filter-remove]');
  buttons[0].focus();
  await act(async () => buttons[0].click());
  host.querySelector('input')!.focus();
  values = ['b'];
  await act(async () => render());
  expect(document.activeElement).toBe(host.querySelector('input'));
  buttons = host.querySelectorAll<HTMLButtonElement>('[data-applied-filter-remove]');
  buttons[0].focus();
  await act(async () => buttons[0].click());
  values = [];
  await act(async () => render());
  expect(document.activeElement).toBe(host.querySelector('#empty'));
  await act(async () => root.unmount()); host.remove();
});
