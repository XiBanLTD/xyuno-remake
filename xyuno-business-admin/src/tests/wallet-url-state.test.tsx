// @vitest-environment jsdom
import './ui-controls';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { BillingWalletPage } from '../live/domains/billing/billing-wallet';
import { searchStore, setSearch } from './router-search-store';
vi.mock('@tanstack/react-router', () => import('./router-search-store'));
vi.mock('../live/auth/session', () => ({ useAdmin: () => ({ token: 'operator', profile: { id: 'admin' } }) }));

test('两张钱包表各自从地址读取排序、筛选与游标，切换账号时一并清除', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const urls: URL[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    urls.push(new URL(input, 'http://localhost'));
    return Response.json({ account: { id: 'target', tenant_id: 'tenant' }, wallet: {}, executions: { items: [], next_cursor: 'n2' }, ledger: { items: [] } });
  }));
  setSearch({ view: 'wallet', account_id: 'target', exec_sort: 'charged:desc', execution_channel: 'qwen', exec_cursor: 'c1', ledger_kinds: 'grant' });
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<BillingWalletPage />));
    const executions = urls.find(url => url.searchParams.has('execution_cursor'))!.searchParams;
    expect(executions.get('execution_cursor')).toBe('c1');
    expect(executions.get('execution_channel')).toBe('qwen');
    expect(executions.get('execution_sort')).toBe('charged:desc');
    expect(executions.has('ledger_kinds')).toBe(false);
    const ledger = urls.find(url => url.searchParams.get('ledger_kinds') === 'grant')!.searchParams;
    expect(ledger.has('execution_channel')).toBe(false);
    expect(ledger.has('cursor')).toBe(false);
    const input = host.querySelector<HTMLInputElement>('input[placeholder="输入账号 ID"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'other');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { input.form!.requestSubmit(); });
    expect(searchStore.value).toEqual({ view: 'wallet', account_id: 'other' });
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
