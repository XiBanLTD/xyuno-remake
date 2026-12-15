// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useCommand } from '@/live/domains/workflows/shared';
import { adminTargets, defaultAdminTarget, selectAdminTarget } from '@/live/infra/target';
import { isLegacyAllowedRequest } from '@/live/compat/v0/legacy-routes';
vi.mock('@/live/auth/session', () => ({useAdmin: () => ({token:'original-token'})}));
let root: Root, host: HTMLDivElement;
let command: ReturnType<typeof useCommand>;
const received = vi.fn();
function Harness() { command = useCommand(received, 'creator'); return null; }
beforeEach(async () => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT:true});
  vi.useFakeTimers(); received.mockReset();
  selectAdminTarget({...adminTargets[0], configured:true});
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Harness/>));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); selectAdminTarget(defaultAdminTarget); vi.useRealTimers(); vi.unstubAllGlobals(); });
const body = {revision:4, conclusion:'approved', reason:''};
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

test.each(['lost', 'unknown', 'executing'])('v0 %s recovers only the original receipt with three bounded lookups', async mode => {
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith('/decide')) { if (mode === 'lost') throw Error('lost'); return Response.json({state:mode}); }
    return Response.json({id:'o1', source:'creator', state:'unknown', lookup_matched:true});
  });
  vi.stubGlobal('fetch', fetcher);
  await act(async () => command.submit('product/work-orders/o1/decide',body));
  const initial = fetcher.mock.calls[0] as unknown as [string,RequestInit];
  await advance(1999); expect(fetcher).toHaveBeenCalledTimes(1);
  await advance(1); await advance(3000); await advance(5000); await advance(60000);
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(command.error).toContain("自动核实已结束");
  for (const [url, init] of fetcher.mock.calls.slice(1) as unknown as [string,RequestInit][]) {
    expect(url).toBe('/business-targets/v0/product/work-orders/o1/receipt');
    expect(init.headers).toEqual(initial[1].headers);
    expect(JSON.parse(String(init.body))).toEqual({lookup_only:true,source:'creator',operation:'decide',original_body:body});
  }
});

test('external completion or mismatched source is never accepted as this request completion', async () => {
  let result = {id:'o1',source:'creator',state:'completed'};
  vi.stubGlobal('fetch',vi.fn(async (url: string) => Response.json(url.endsWith('/decide') ? {state:'unknown'} : result)));
  await act(async () => command.submit('product/work-orders/o1/decide',body)); received.mockClear();
  await advance(2000); expect(received).not.toHaveBeenCalled();
  result = {...result,source:'report',lookup_matched:true} as typeof result;
  await advance(3000); expect(received).not.toHaveBeenCalled();
  result = {...result,source:'creator',lookup_matched:true} as typeof result;
  await advance(5000); expect(received).toHaveBeenCalledOnce();
});

test('manual lookup and automatic query do not overlap; target switch cancels remaining work', async () => {
  let resolve!: (value:Response) => void;
  const fetcher = vi.fn((url:string) => url.endsWith('/decide') ? Promise.resolve(Response.json({state:'unknown'})) : new Promise<Response>(done => {resolve=done;}));
  vi.stubGlobal('fetch',fetcher);
  await act(async () => command.submit('product/work-orders/o1/decide',body));
  await act(async () => command.lookup?.());
  await advance(5000); expect(fetcher).toHaveBeenCalledTimes(2);
  await act(async () => selectAdminTarget(defaultAdminTarget));
  const lookupInit = (fetcher.mock.calls[1] as unknown as [string,RequestInit])[1];
  expect(lookupInit.signal?.aborted).toBe(true);
  await act(async () => resolve(Response.json({id:'o1',source:'creator',lookup_matched:true,state:'completed'})));
  expect(received).toHaveBeenCalledTimes(1);
  await advance(60000); expect(fetcher).toHaveBeenCalledTimes(2);
});

test('unmount cancels scheduled queries and receipt whitelist stays exact', async () => {
  const fetcher=vi.fn(async()=>Response.json({state:'unknown'})); vi.stubGlobal('fetch',fetcher);
  await act(async()=>command.submit('product/work-orders/o1/decide',body));
  await act(async()=>root.render(null)); await advance(60000); expect(fetcher).toHaveBeenCalledTimes(1);
  expect(isLegacyAllowedRequest('POST','product/work-orders/o1/receipt')).toBe(true);
  expect(isLegacyAllowedRequest('GET','product/work-orders/o1/receipt')).toBe(false);
  expect(isLegacyAllowedRequest('POST','product/work-orders/o1/receipt?x=1')).toBe(false);
});
