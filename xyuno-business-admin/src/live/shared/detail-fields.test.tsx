// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { DetailField, DetailFields } from './detail-fields';

it('preserves definition semantics, missing values, zero and original text', () => {
  const host = document.createElement('div');
  const values = [null, undefined, '', '  \n ', 0, '-', ' 原文\n  第二行 '];
  host.innerHTML = renderToStaticMarkup(<DetailFields className="mt-3">{values.map((value, index) => <DetailField key={index} label={`字段${index}`}>{value}</DetailField>)}</DetailFields>);
  expect(host.querySelector('dl')?.className).toContain('mt-3');
  expect(Array.from(host.querySelectorAll('dl > div > dd'), node => node.textContent)).toEqual(['—', '—', '—', '—', '0', '-', ' 原文\n  第二行 ']);
  expect(host.querySelectorAll('dl > div > dt')).toHaveLength(values.length);
});

it('preserves rich labels and interactive values without formatting their contents', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  const click = vi.fn();
  await act(async () => root.render(<DetailFields><DetailField label={<span>用户编号</span>}><button type="button" onClick={click}>复制</button><span data-slot="badge">处理中</span></DetailField></DetailFields>));
  expect(host.querySelector('dt > span')?.textContent).toBe('用户编号');
  expect(host.querySelector('dd [data-slot=badge]')?.textContent).toBe('处理中');
  await act(async () => host.querySelector('button')!.click());
  expect(click).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});
