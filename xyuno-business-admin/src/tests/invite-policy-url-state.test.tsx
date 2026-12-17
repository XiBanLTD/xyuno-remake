// @vitest-environment jsdom
import './ui-controls';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { InvitePolicyPage } from '../live/domains/invitations/invite-policy-page';
import { setSearch } from './router-search-store';
vi.mock('@tanstack/react-router', () => import('./router-search-store'));
vi.mock('../live/auth/session', () => ({ useAdmin: () => ({ token: 'operator', profile: { id: 'admin', role: 'superadmin' } }) }));

test('邀请规则列表从地址读取状态筛选、排序与游标', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const urls: URL[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    urls.push(new URL(input, 'http://localhost'));
    return Response.json({ items: [{ tenant_id: 't1', enabled: true, bind_reward: '1', conversation_reward: '0' }], managed_tenant: '' });
  }));
  setSearch({ enabled: 'true', sort: 'bind_reward:desc', cursor: 'c2' });
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<InvitePolicyPage tenant="" />));
    const request = urls.find(url => url.pathname.endsWith('/invite-policy/records'))!.searchParams;
    expect(Object.fromEntries(request)).toMatchObject({ enabled: 'true', sort: 'bind_reward:desc', cursor: 'c2' });
    expect(host.querySelector('th[aria-sort="descending"]')?.textContent).toContain('绑定奖励');
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
