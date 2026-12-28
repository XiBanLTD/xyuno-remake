import '../../../xyuno-business-admin/src/tests/ui-controls'
/// <reference lib="es2023.array" />
// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { AdminClient } from "@/api/client";
import { canAccessModule, modules } from "@/app/modules";
import { Manager } from "@/features/communication/page";
import { ServiceConnections } from "../../../xyuno-backend/services/service-admin-server/src/business/service-connections";
import { validateCatalog } from "../../../xyuno-backend/services/service-admin-server/src/business/connection-profiles";
import type {
  Connection,
  SavedRequest,
  ConnectionRepository,
} from "../../../xyuno-backend/services/service-admin-server/src/ports/service-connections";

import type { ConnectionAsset } from "../../../xyuno-backend/services/service-admin-server/src/ports/connection-onboarding";
import { ConnectionClients } from "../../../xyuno-backend/services/service-admin-server/src/business/connection-clients";
import { ConnectionOnboarding } from "../../../xyuno-backend/services/service-admin-server/src/business/connection-onboarding";

let react: Root;
let host: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  react = createRoot(host);
  sessionStorage.clear();
});
afterEach(async () => {
  await act(async () => react.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
function click(text: string) {
  const button = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === text,
  );
  expect(button).toBeDefined();
  return act(async () => button!.click());
}
it("limits communication routes to live superadmin sessions", () => {
  const module = modules.find((m) => m.id === "service-connections")!;
  expect(canAccessModule(module, false, "superadmin")).toBe(true);
  expect(canAccessModule(module, true, "superadmin")).toBe(false);
  expect(canAccessModule(module, false, "dealer")).toBe(false);
});

it("recovers an actor-scoped Client configuration request after a lost response without creating it again", async () => {
  const connections = new Map<string, Connection>(), requests = new Map<string, SavedRequest>(), assets = new Map<string, ConnectionAsset>();
  const repository: ConnectionRepository = {
    list:async()=>[...connections.values()],
    transaction:fn=>fn({
      online:async()=>[], agent:async()=>undefined, environment:async id=>[...connections.values()].filter(connection=>connection.environment===id),
      denied:async()=>{}, heartbeat:async()=>{}, authorized:async()=>true, authorizations:async()=>[], saveAuthorization:async()=>undefined,
      get:async id=>connections.get(id),save:async connection=>{connections.set(connection.id,connection);},
      assets:async kind=>[...assets.values()].filter(asset=>!kind||asset.kind===kind),
      assetPage:async(kind,cursor,limit)=>{
        const sorted=[...assets.values()].filter(asset=>asset.kind===kind).sort((a,b)=>b.created_at.localeCompare(a.created_at)||b.id.localeCompare(a.id));
        const start=cursor===null?0:sorted.findIndex(asset=>asset.id===cursor)+1;
        return sorted.slice(start,start+limit);
      },
      asset:async id=>assets.get(id),saveAsset:async asset=>{assets.set(asset.id,asset);},
      request:async(...scope)=>requests.get(JSON.stringify(scope)),
      record:async(actor,environment,kind,key,value)=>{requests.set(JSON.stringify([actor,environment,kind,key]),value);},
      completeRequest:async(actor,environment,kind,key,value)=>{requests.set(JSON.stringify([actor,environment,kind,key]),value);},
    }),
  };
  const service = new ServiceConnections(validateCatalog({nodes:[],profiles:[]}),repository);
  const onboarding = new ConnectionOnboarding(repository,{
    capabilities:()=>({diagnostics:true,certificate_issuing:false,certificate_import:true,allow_loopback:false}),validateTarget:target=>target,
    diagnose:async()=>{throw new Error('not invoked');},certificate:async()=>{throw new Error('not invoked');},
  });
  const facade = new ConnectionClients(repository,service,onboarding,onboarding);
  const fetcher=vi.fn(async(input:string,options:RequestInit)=>{
    const url=new URL(input,'https://admin.example');
    if(url.pathname.endsWith('/capabilities'))return Response.json(onboarding.capabilities());
    const path=url.pathname.replace('/platform-api/service-connections/clients','').split('/').filter(Boolean);
    const key=new Headers(options.headers).get('Idempotency-Key');
    if(options.method==='POST') {await facade.write('admin',path,JSON.parse(String(options.body)),key);throw new TypeError('response lost');}
    return Response.json(await facade.read('admin',path,url.searchParams,key));
  });
  vi.stubGlobal('fetch',fetcher); const client=new AdminClient('/platform-api','test-managed-session');
  await act(async()=>react.render(<Manager actor="admin" client={client}/>)); await click('添加服务'); await click('下一步');
  const input=[...document.querySelectorAll('[role="dialog"] label')].find(label=>label.firstElementChild?.textContent==='IP 地址')!.querySelector('input')!;
  await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'192.168.10.25');input.dispatchEvent(new Event('input',{bubbles:true}));});
  await click('保存并下一步'); expect(assets.size).toBe(1); expect(sessionStorage.getItem('client-onboarding:request:admin')).not.toBeNull();
  expect(document.querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')!.disabled).toBe(true);
  await act(async()=>react.unmount());react=createRoot(host); await act(async()=>react.render(<Manager actor="admin" client={client}/>));
  expect(document.body.textContent).toContain('核实原请求');await click('查询原请求');
  expect(sessionStorage.getItem('client-onboarding:request:admin')).toBeNull();expect(document.querySelector('[role="dialog"]')?.textContent).toContain('192.168.10.25');
  expect(fetcher.mock.calls.filter(([,options])=>options.method==='POST')).toHaveLength(1); expect(assets.size).toBe(1);
});
