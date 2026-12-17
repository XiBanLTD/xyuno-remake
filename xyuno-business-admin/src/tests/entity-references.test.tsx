// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { UserReference } from '@/live/domains/accounts/user-reference';
import { WorkOrderReference } from '@/live/domains/workflows/work-order-reference';
import { AuditReference } from '@/live/security-audit-reference';
vi.mock('@tanstack/react-router', () => ({ Link: ({ search, children, className }: { search: Record<string, string>; children: ReactNode; className?: string }) => <a href={'/?' + new URLSearchParams(search)} className={className}>{children}</a> }));
test('user permission controls navigation and preserves tenant, plain historical and missing values', () => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<UserReference id="account" tenantId="tenant" canOpen />);
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/?record=account&tenant_id=tenant');
  host.innerHTML = renderToStaticMarkup(<UserReference id="account" tenantId="tenant" canOpen={false} />);
  expect(host.querySelector('a')).toBeNull();
  expect(host.textContent).toBe('account');
  host.innerHTML = renderToStaticMarkup(<UserReference id="" canOpen />);
  expect(host.querySelector('a')).toBeNull();
  expect(host.textContent).toBe('无关联用户');
});
test('work order and audit destinations retain exact scope and omit links without IDs', () => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<WorkOrderReference id="order" queue="mine" className="original">待办</WorkOrderReference>);
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/?queue=mine&record=order');
  expect(host.querySelector('a')?.className).toBe('original hover:bg-muted/50 focus-visible:outline-primary');
  host.innerHTML = renderToStaticMarkup(<AuditReference id="audit" tab="card">查看记录</AuditReference>);
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/?tab=card&record_id=audit');
  host.innerHTML = renderToStaticMarkup(<><WorkOrderReference id="">历史工单</WorkOrderReference><AuditReference id="" tab="conversation">历史审计</AuditReference></>);
  expect(host.querySelector('a')).toBeNull();
  expect(host.textContent).toBe('历史工单历史审计');
});
test('missing whole-card references retain block layout without navigation or click decoration', () => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<WorkOrderReference id="" className="grid gap-2"><div>工单标题</div><p>原始摘要</p></WorkOrderReference>);
  expect(host.firstElementChild?.tagName).toBe('DIV');
  expect(host.firstElementChild?.className).toBe('grid gap-2');
  expect(host.querySelector('span > div')).toBeNull();
  expect(host.querySelector('a,button,[tabindex],[onclick]')).toBeNull();
  host.innerHTML = renderToStaticMarkup(<AuditReference id="" tab="card" fallbackClassName="grid gap-2"><div>检测信息</div><p>原始摘要</p></AuditReference>);
  expect(host.firstElementChild?.tagName).toBe('DIV');
  expect(host.firstElementChild?.className).toBe('grid gap-2');
  expect(host.querySelector('a')).toBeNull();
  expect(host.textContent).not.toContain('查看记录');
});

test.each(['', '   '])('blank references never create navigation: %j', id => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<><UserReference id={id} tenantId="tenant" canOpen /><WorkOrderReference id={id}>历史工单</WorkOrderReference><AuditReference id={id} tab="conversation">历史审计</AuditReference></>);
  expect(host.querySelector('a,button,[tabindex]')).toBeNull();
  expect(host.textContent).toBe('无关联用户历史工单历史审计');
});
test('conversation audit and unscoped work order preserve their distinct selectors', () => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<><AuditReference id="audit/中文?1" tab="conversation">审计</AuditReference><WorkOrderReference id="order/中文?1">工单</WorkOrderReference></>);
  const links = host.querySelectorAll('a');
  expect(Object.fromEntries(new URL(links[0].href).searchParams)).toEqual({ tab: 'conversation', record_id: 'audit/中文?1' });
  expect(Object.fromEntries(new URL(links[1].href).searchParams)).toEqual({ record: 'order/中文?1' });
});
