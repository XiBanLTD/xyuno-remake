// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { invalidateReadSnapshots, useRevalidatingRead } from '@xinyuzhou/admin-ui';

function setup() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  invalidateReadSnapshots();
  const host = document.createElement('div'), root = createRoot(host);
  return { host, root, render: (element: React.ReactNode) => act(async () => root.render(element)),
    close: async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); } };
}

test('自定义列表重访重验、完整条件隔离、临时失败保留、权限失败清除、写后失效', async () => {
  const {host, render, close} = setup();
  const request = vi.fn<() => Promise<string[]>>();
  function List({id, version=0}: {id:string;version?:number}) {
    const read = useRevalidatingRead(id, request, [version]);
    return <div>{JSON.stringify(read.data)}{read.error?.message}</div>;
  }
  try {
    request.mockResolvedValueOnce(['A']); await render(<List id="alice/target-a?page=1"/>);
    await render(null);
    let reject!: (error: Error) => void;
    request.mockReturnValueOnce(new Promise((_, no) => { reject = no; }));
    await render(<List id="alice/target-a?page=1"/>);
    expect(host.textContent).toBe('["A"]'); expect(request).toHaveBeenCalledTimes(2);
    await act(async () => reject(Object.assign(new Error('暂不可用'), {status:503})));
    expect(host.textContent).toBe('["A"]暂不可用');
    let deny!: (error: Error) => void;
    request.mockReturnValueOnce(new Promise((_, no) => { deny = no; }));
    await render(<List id="alice/target-a?page=1" version={1}/>);
    await act(async () => deny(Object.assign(new Error('无权限'), {status:403})));
    expect(host.textContent).toBe('无权限');
    request.mockReturnValue(new Promise(() => {}));
    await render(<List id="alice/target-a?page=2"/>); expect(host.textContent).toBe('');
    await render(<List id="bob/target-b?page=1"/>); expect(host.textContent).toBe('');
    request.mockResolvedValueOnce(['B']); await render(<List id="write-list"/>); await render(null);
    invalidateReadSnapshots(); request.mockReturnValue(new Promise(() => {}));
    await render(<List id="write-list"/>); expect(host.textContent).toBe('');
  } finally { await close(); }
});
