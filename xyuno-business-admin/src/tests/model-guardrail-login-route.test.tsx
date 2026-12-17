// @vitest-environment jsdom
import './ui-controls';
import {act,type ReactNode} from 'react';
import type {Root} from 'react-dom/client';
import {expect,test,vi} from 'vitest';

const state=vi.hoisted(()=>({root:null as Root|null,authenticated:undefined as undefined|(()=>void)}));
vi.mock('react-dom/client',async original=>{
 const actual=await original<typeof import('react-dom/client')>();
 return {...actual,createRoot:(...args:Parameters<typeof actual.createRoot>)=>state.root=actual.createRoot(...args)};
});
vi.mock('../live/auth/session',()=>({AdminSession:({onAuthenticated}:{onAuthenticated:()=>void;children:ReactNode})=>{
 state.authenticated=onAuthenticated;return <p>合成登录边界</p>;
}}));

// Exercise the actual main login callback with the real router query parser.
test('模型防护深链应在登录成功后保留完整路由和筛选',async()=>{
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 window.matchMedia=vi.fn().mockImplementation(()=>({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()}));
 const host=document.createElement('div');host.id='root';document.body.append(host);
 const {router}=await import('../app/router');
 const search={view:'access',model:'synthetic-model',feature:'guardrail',channel:'qwen',date_from:'2026-12-01'};
 try {
  await router.navigate({to:'/$module',params:{module:'system-models'},search});
  expect(router.state.matches.at(-1)?.search).toMatchObject(search);
  await act(async()=>{await import('../main');});
  expect(state.authenticated).toBeTypeOf('function');
  await act(async()=>state.authenticated!());
  await router.load();
  expect(router.history.location.pathname).toBe('/system-models');
  expect(router.state.matches.at(-1)?.search).toMatchObject(search);
  await router.navigate({to:'/$module',params:{module:'system-models'},search:{...search,feature:undefined}});
  const {createMemoryHistory,createRouter}=await import('@tanstack/react-router');
  const reloaded=createRouter({routeTree:router.routeTree,history:createMemoryHistory({initialEntries:[router.history.location.href]})});
  await reloaded.load();
  expect(reloaded.state.matches.at(-1)?.search).toMatchObject({model:search.model,view:'access',channel:'qwen'});
  expect(reloaded.state.matches.at(-1)?.search.feature).toBeUndefined();
  await router.navigate({to:'/$module',params:{module:'billing'},search:{model:search.model}});
  await act(async()=>state.authenticated!());await router.load();
  expect(router.history.location.pathname).toBe('/');
  const target=await import('../live/infra/target');const previous=target.getActiveTarget();
  try {
   target.selectAdminTarget(target.adminTargets.find(item=>item.version==='v0')!);
   await router.navigate({to:'/$module',params:{module:'system-models'},search});
   await act(async()=>state.authenticated!());await router.load();
   expect(router.history.location.pathname).toBe('/');
  } finally {target.selectAdminTarget(previous);}
  await router.navigate({to:'/$module',params:{module:'service-connections'},search:{}});
  await act(async()=>state.authenticated!());await router.load();
  expect(router.history.location.pathname).toBe('/service-connections');
 } finally {await act(async()=>state.root?.unmount());host.remove();}
});

import {preserveLoginDestination} from '@/app/login-destination';
test('登录目的地仅保留v1精确模型入口及既有服务连接',()=>{
 expect(preserveLoginDestination('v1','/system-models',{view:'access',model:'vendor/model:public-id',feature:'guardrail'})).toBe(true);
 expect(preserveLoginDestination('v1','/system-models',{view:'access',model:'m'})).toBe(true);
 for(const search of [{view:'access',model:' '},{view:'usage',model:'m'},{view:'access',model:['m']}]) expect(preserveLoginDestination('v1','/system-models',search)).toBe(false);
 expect(preserveLoginDestination('v0','/system-models',{view:'access',model:'m'})).toBe(false);
 expect(preserveLoginDestination('v1','https://external.example/system-models',{view:'access',model:'m'})).toBe(false);
 expect(preserveLoginDestination('v0','/service-connections',{})).toBe(true);
});
