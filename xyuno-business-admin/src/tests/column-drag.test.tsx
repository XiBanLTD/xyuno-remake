// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { DataTable, useTableColumns, type DataColumn } from '@xinyuzhou/admin-ui';

test('拖动预览包含当前可见整列，整列与目标标记同步，投放后清理且单元格顺序正确', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const columns: DataColumn<string>[] = [
    { id: 'name', header: '名称', cell: r => r },
    { id: 'state', header: '状态', cell: () => '可用' },
    { id: 'actions', fixed: true, header: '操作', cell: () => '查看' },
  ];
  function Fixture() {
    const prefs = useTableColumns('business', 'column-drag-preview', columns);
    return <DataTable columns={prefs.visibleColumns} sizing={prefs.sizing} rows={['甲', '乙', '视区外']}
      rowKey={r => r} rowOffset={0} />;
  }
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const at = this instanceof HTMLTableRowElement ? this.rowIndex : this.closest('tr')?.rowIndex;
    const top = at === undefined ? 0 : at === 3 ? 2000 : at * 40;
    return { x: 0, y: top, top, bottom: at === undefined ? 3000 : top + 40, left: 0, right: 100, width: 100, height: 40 } as DOMRect;
  });
  const transfer = { effectAllowed: '', dropEffect: '', setData: vi.fn(), setDragImage: vi.fn() };
  const drag = (el: Element, name: string) => act(async () => {
    el.dispatchEvent(Object.assign(new Event(name, { bubbles: true, cancelable: true }), { dataTransfer: transfer, clientX: 20, clientY: 20 }));
  });
  try {
    await act(async () => root.render(<Fixture />));
    const heads = host.querySelectorAll('th');
    await drag(heads[1], 'dragstart');
    const preview = document.querySelector('.admin-column-drag-preview')!;
    expect(preview.textContent).toBe('名称甲乙');
    expect(preview.querySelectorAll('tr')).toHaveLength(3);
    expect(transfer.setDragImage).toHaveBeenCalledWith(preview, 20, 20);
    expect(host.querySelectorAll('[data-column-moving]')).toHaveLength(4);
    await drag(host.querySelectorAll('tbody td')[3], 'dragover'); // fixed actions cannot receive a drop
    expect(host.querySelector('[data-column-drop]')).toBeNull();
    const target = host.querySelectorAll('tbody tr')[0].children[2];
    await drag(target, 'dragover');
    expect(host.querySelectorAll('[data-column-drop="after"]')).toHaveLength(4);
    await drag(host.querySelectorAll('tbody td')[3], 'dragover');
    expect(host.querySelector('[data-column-drop]')).toBeNull();
    await drag(target, 'dragover');
    await drag(target, 'drop');
    expect(document.querySelector('.admin-column-drag-preview')).toBeNull();
    expect(host.querySelector('[data-column-moving], [data-column-drop]')).toBeNull();
    expect([...host.querySelectorAll('tbody tr')[0].children].map(td => td.textContent)).toEqual(['1', '可用', '甲', '查看']);
    await drag(host.querySelectorAll('th')[1], 'dragstart');
    await drag(host.querySelectorAll('th')[1], 'dragend');
    expect(document.querySelector('.admin-column-drag-preview')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  }
});
