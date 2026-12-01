// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../live/infra/api';
import { useSmsLogin } from '../live/auth/sms-login';
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../live/auth/admin-auth', () => ({ authRequest: request }));
let root: Root, host: HTMLElement, sms: ReturnType<typeof useSmsLogin>;
function Probe() { sms = useSmsLogin(true); return <p>{sms.status}</p>; }
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); request.mockReset(); vi.useRealTimers(); });
it('preserves the same request for uncertain and malformed results, and uses the remaining server cooldown', async () => {
  request.mockResolvedValueOnce({methods:{sms:true}})
    .mockRejectedValueOnce(new ApiError('network',0,'',{},true))
    .mockResolvedValueOnce({retry_after:60})
    .mockResolvedValueOnce({challenge_id:'challenge',retry_after:17});
  await act(async () => root.render(<Probe />));
  await act(async () => sms.changePhone('13800000000'));
  await act(async () => sms.send());
  expect(sms.pending).toBe(true);
  const original=request.mock.calls[1][3];
  await act(async () => sms.send());
  expect(sms.pending).toBe(true);
  await act(async () => sms.send());
  expect(request.mock.calls.slice(2).map(call=>call[3])).toEqual([original,original]);
  expect(sms.seconds).toBe(17);
  expect(sms.pending).toBe(false);
  await act(async () => sms.setCode('000123'));
  expect(sms.credentials).toEqual({challenge_id:'challenge',code:'000123'});
  await act(async () => sms.changePhone('13900000000'));
  expect(sms.credentials).toBeUndefined();
});
it('honors Retry-After and creates a fresh request after a known rejection', async () => {
  vi.useFakeTimers();
  request.mockResolvedValueOnce({methods:{sms:true}})
    .mockRejectedValueOnce(new ApiError('频繁',429,'',{},false,'23'))
    .mockResolvedValueOnce({challenge_id:'next',retry_after:60});
  await act(async () => root.render(<Probe />));
  await act(async () => sms.changePhone('13800000000'));
  await act(async () => sms.send());
  const original=request.mock.calls[1][3].request_id;
  expect(sms.seconds).toBe(23);
  await act(async () => sms.send());expect(request).toHaveBeenCalledTimes(2);
  await act(async () => vi.advanceTimersByTime(23000));
  await act(async () => sms.send());
  expect(request.mock.calls[2][3].request_id).not.toBe(original);
});
it('does not send when SMS login is disabled', async () => {
  request.mockResolvedValue({methods:{sms:false}});
  await act(async () => root.render(<Probe />));
  await act(async () => sms.changePhone('13800000000'));
  await act(async () => sms.send());expect(request).toHaveBeenCalledTimes(1);
  expect(sms.enabled).toBe(false);
});

it('keeps an earlier unknown request after a later rate rejection until its result is confirmed', async () => {
  vi.useFakeTimers();
  request.mockResolvedValueOnce({methods:{sms:true}})
    .mockRejectedValueOnce(new ApiError('network',0,'',{},true))
    .mockRejectedValueOnce(new ApiError('频繁',429,'',{},false,'4'))
    .mockResolvedValueOnce({challenge_id:'original',retry_after:0});
  await act(async () => root.render(<Probe />));
  await act(async () => sms.changePhone('13800000000'));
  await act(async () => sms.send());
  const original=request.mock.calls[1][3];
  await act(async () => sms.send());expect(sms.pending).toBe(true);
  await act(async () => vi.advanceTimersByTime(4000));
  await act(async () => sms.send());
  expect(request.mock.calls.slice(2).map(call=>call[3])).toEqual([original,original]);
  expect(sms.pending).toBe(false);
});
