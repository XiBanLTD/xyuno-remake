// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { ListPagination } from '@xinyuzhou/admin-ui';
import { chooseSelect } from './ui-controls';

test('游标列表只提供已知页与下一页，不伪造总数；条数和游标切页分别交还业务层', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host), next = vi.fn(), jump = vi.fn(), size = vi.fn();
  const props = {page:2,pageSize:10,count:10,hasPrevious:true,hasNext:true,lastVisitedPage:2,
    onPrevious:vi.fn(),onNext:next,onPageChange:jump,onPageSizeChange:size};
  try {
    await act(async () => root.render(<ListPagination {...props} />));
    expect(host.textContent).toContain('本页 10 条');
    expect(host.textContent).not.toContain('共 10 条');
    const page = host.querySelector('[aria-label="选择页码"]')!;
    await chooseSelect(page, '3'); expect(next).toHaveBeenCalledTimes(1); expect(jump).not.toHaveBeenCalled();
    await chooseSelect(page, '1'); expect(jump).toHaveBeenCalledWith(1);
    await chooseSelect(host.querySelector('[role="combobox"]')!, '20'); expect(size).toHaveBeenCalledWith(20);
    await act(async () => root.render(<ListPagination {...props} loading />));
    expect([...host.querySelectorAll('button')].every(button => button.disabled)).toBe(true);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test('固定条数详情沿用统一布局，禁用条数控件，并保留未知总数', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<ListPagination page={1} pageSize={50} count={50} hasPrevious={false} hasNext
      summary="每页固定 50 条" lastAvailable={20001} onPageChange={vi.fn()} onPrevious={vi.fn()} onNext={vi.fn()} />));
    expect(host.textContent).toContain('本页 50 条'); expect(host.textContent).toContain('每页固定 50 条');
    expect(host.querySelector<HTMLButtonElement>('[role="combobox"]')!.disabled).toBe(true);
    expect(host.querySelector('[aria-label="选择页码"]')).not.toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
