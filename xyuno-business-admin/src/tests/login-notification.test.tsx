// @vitest-environment jsdom
import './ui-controls';
import { act } from 'react';
import { type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

const mounted = vi.hoisted(() => ({ root: null as Root | null }));
vi.mock('react-dom/client', async importOriginal => {
  const actual = await importOriginal<typeof import('react-dom/client')>();
  return { ...actual, createRoot: (...args: Parameters<typeof actual.createRoot>) => {
    mounted.root = actual.createRoot(...args);
    return mounted.root;
  } };
});
vi.mock('../app/router', () => ({router:{history:{location:{pathname:'/'},replace:vi.fn()}}}));
vi.mock('@tanstack/react-router', () => ({RouterProvider:()=><p>已登录内容</p>}));
let host: HTMLDivElement;
afterEach(async () => {
  await act(async () => { toast.dismiss(); });
  await act(async () => mounted.root?.unmount());
  host?.remove();vi.unstubAllGlobals();
});

it('renders SMS feedback and failed login as real notifications on the guest login page', async () => {
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  window.matchMedia=vi.fn().mockImplementation(()=>({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()}));
  const storage=new Map<string,string>();
  vi.stubGlobal('localStorage',{getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>storage.set(key,value),removeItem:(key:string)=>storage.delete(key)});
  const fetcher=vi.fn(async (url:string) => {
    if(url==='/api/v1/admin-auth/me')return Response.json({session_token:null});
    if(url==='/api/v1/admin-auth/config')return Response.json({methods:{sms:true}});
    if(url==='/api/v1/admin-auth/sms/challenges')return Response.json({challenge_id:'controlled-challenge',retry_after:60});
    if(url==='/api/v1/admin-auth/login/token')return Response.json({}, {status:401});
    throw new Error('Unexpected controlled request');
  });
  vi.stubGlobal('fetch',fetcher);
  host=document.createElement('div');host.id='root';document.body.append(host);
  await act(async () => { await import('../main'); });
  expect(host.textContent).not.toContain('已登录内容');
  const click=async (label:string) => {
    const button=[...document.querySelectorAll('button')].find(item=>item.textContent?.trim()===label)!;
    expect(button).toBeDefined();await act(async () => button.click());
  };
  await click('手机号验证码');
  expect(document.querySelector('#sms-help')).toBeNull();
  const phone=document.querySelector<HTMLInputElement>('#login-phone')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(phone,'13800000000');
    phone.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await click('获取验证码');
  await act(async () => { await new Promise(resolve=>setTimeout(resolve,50)); });
  const notification=document.querySelector('[data-sonner-toast]');
  expect(notification).not.toBeNull();
  expect(notification!.textContent).toContain('验证码发送提醒');
  expect(notification!.textContent).toContain('仅已绑定并验证的管理员手机号会收到验证码；未绑定请先用密码或 Token 登录后绑定。');
  expect(document.querySelectorAll('[data-sonner-toaster]')).toHaveLength(1);
  expect(fetcher.mock.calls.filter(([url])=>url==='/api/v1/admin-auth/sms/challenges')).toHaveLength(1);
  await act(async () => { toast.dismiss(); });
  await click('Token 登录');
  const secret=document.querySelector<HTMLInputElement>('#login-secret')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(secret,'invalid-token');
    secret.dispatchEvent(new Event('input',{bubbles:true}));
  });
  for(let attempt=0;attempt<2;attempt++) {
    await act(async () => document.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
    await act(async () => { await new Promise(resolve=>setTimeout(resolve,50)); });
    const failure=document.querySelector('[data-sonner-toast][data-type="error"]');
    expect(failure?.textContent).toContain('凭据无效或已过期。');
    expect(document.querySelector('form')!.textContent).not.toContain('凭据无效或已过期。');
    expect(document.querySelector<HTMLButtonElement>('button[aria-live="polite"]')!.disabled).toBe(false);
  }
  expect(fetcher.mock.calls.filter(([url])=>url==='/api/v1/admin-auth/login/token')).toHaveLength(2);
});
