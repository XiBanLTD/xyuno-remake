// @vitest-environment jsdom
import { StrictMode, act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { toast, type Action } from 'sonner';
import { RequestNotification } from '@/live/shared/lists/request-notification';
vi.mock('sonner',()=>({toast:{error:vi.fn(),warning:vi.fn(),dismiss:vi.fn()}}));

test('同次失败重渲染和StrictMode只通知一次，重试失败再次通知且卸载只清理自身通知',async()=>{
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
  const retry=vi.fn();
  const render=(message?:string)=>root.render(<StrictMode><RequestNotification message={message} onRetry={retry}/></StrictMode>);
  try {
    await act(async()=>render('读取失败'));
    await act(async()=>render('读取失败'));
    expect(toast.error).toHaveBeenCalledOnce();
    expect(host.textContent).toBe('');
    const options=vi.mocked(toast.error).mock.calls[0][1]!;
    (options.action as Action).onClick({} as never);expect(retry).toHaveBeenCalledOnce();
    await act(async()=>render());
    await act(async()=>render('读取失败'));
    expect(toast.error).toHaveBeenCalledTimes(2);
    expect(vi.mocked(toast.error).mock.calls[1][1]?.id).toBe(options.id);
    await act(async()=>root.unmount());
    expect(toast.dismiss).toHaveBeenLastCalledWith(options.id);
  }finally{host.remove();}
});
