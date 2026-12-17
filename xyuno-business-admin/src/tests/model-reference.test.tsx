// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { ModelReference } from '@/live/domains/billing/model-reference';
vi.mock('@tanstack/react-router', () => ({ Link: ({ params, search, children }: { params: { module: string }; search: Record<string, string>; children: ReactNode }) => <a href={'/' + params.module + '?' + new URLSearchParams(search)}>{children}</a> }));
test.each(['查看模型接入', '查看当前模型售价'])('model reference preserves %s and exact selection', label => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<ModelReference id="provider/model:1">{label}</ModelReference>);
  const link = host.querySelector('a')!;
  const url = new URL(link.href, 'http://localhost');
  expect(url.pathname).toBe('/system-models');
  expect(Object.fromEntries(url.searchParams)).toEqual({ view: 'access', model: 'provider/model:1' });
  expect(link.textContent).toBe(label);
});
test.each(['', '  '])('missing model has no destination', id => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<ModelReference id={id}>查看模型接入</ModelReference>);
  expect(host.querySelector('a')).toBeNull();
  expect(host.textContent).toBe('—');
});

test('账单重入模型保留日期和归属，排除旧对象、价格及空值', () => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<ModelReference id="m2" search={{date_from:'2026-12-01',date_to:'2026-12-15',tenant_id:'t1',user_id:'u1',usage_id:'old',cursor:'old',pricing_ref:'price:m1:3',price_revision:'3',model:'m1',channel:'',user_name:undefined}}>查看当前模型售价</ModelReference>);
  const url = new URL(host.querySelector('a')!.href, 'http://localhost');
  expect(Object.fromEntries(url.searchParams)).toEqual({date_from:'2026-12-01',date_to:'2026-12-15',tenant_id:'t1',user_id:'u1',view:'access',model:'m2'});
});
