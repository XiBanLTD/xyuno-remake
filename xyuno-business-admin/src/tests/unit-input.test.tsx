// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test } from 'vitest';
import { UnitInput } from '@/components/ui/unit-input';

test('单位与说明一起朗读，输入属性原样传给输入框', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () => root.render(<><p id="hint">250–10000 的整数</p><UnitInput unit="毫秒" id="t" type="number" min={250} aria-describedby="hint" defaultValue="300" /></>));
  const input = host.querySelector<HTMLInputElement>('#t')!;
  const ids = input.getAttribute('aria-describedby')!.split(' ');
  expect(ids[0]).toBe('hint');
  expect(document.getElementById(ids[1])?.textContent).toBe('毫秒');
  expect(input.min).toBe('250');
  expect(input.value).toBe('300');
  act(() => root.unmount());
  host.remove();
});
