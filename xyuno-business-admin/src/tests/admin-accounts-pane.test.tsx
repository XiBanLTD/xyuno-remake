// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AdminAccountsPane } from "@/live/domains/accounts/admin-accounts-pane";

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, PointerEvent: MouseEvent });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
function button(label: string, scope: ParentNode = document) {
  const b = [...scope.querySelectorAll("button")].find(item => item.textContent === label);
  expect(b, label).toBeDefined();
  return b!;
}
const click = (b: HTMLButtonElement) => act(async () => b.click());
const enter = (input: HTMLInputElement, text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", {bubbles: true}));
});
const fields = () => [...document.querySelectorAll<HTMLInputElement>("#create-managed-admin input")];
const submit = () => act(async () => {
  document.querySelector("form#create-managed-admin")!.dispatchEvent(new Event("submit", {bubbles:true,cancelable:true}));
});
test("scope limits creation and the list includes the concrete management range", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({items:[{id:"a", name:"运营", role:"dealer"}], can_create:false})));
  await act(async () => root.render(<AdminAccountsPane token="ams-test" />));
  expect(host.textContent).toContain("所属租户");
  expect(host.textContent).not.toContain("创建账号");
});
test("uncertain creation checks the original ID, holds the form and never auto-submits", async () => {
  let id = "", created = 0;
  const fetcher = vi.fn(async (url:string, init: RequestInit) => {
    if (init.method === "POST") {
      created++;
      id = JSON.parse(String(init.body)).request_id.replaceAll("-", "");
      throw new TypeError("connection lost");
    }
    if (url === "/api/admin-users/dealer_" + id) return Response.json({id:"dealer_" + id});
    return Response.json({items:[],can_create:true});
  });
  vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<AdminAccountsPane token="ams-test" />));
  await click(button("创建账号", host));
  const [name, login, password] = fields();
  await enter(name, "测试管理员"); await enter(login, "test.login"); await enter(password, "test-password-only");
  await click(button("取消"));
  expect(document.body.textContent).toContain("有未保存的修改");
  await click(button("继续编辑"));
  await submit();
  expect(created).toBe(1);
  expect(button("取消").disabled).toBe(true);
  await click(button("核实创建结果"));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(created).toBe(1);
});
test("stale verification asks for the signed-in administrator’s credential before creating", async () => {
  let submits = 0;
  let reauthorized = false;
  const fetcher = vi.fn(async (url:string, init: RequestInit) => {
    if (url.endsWith("/reauth")) {
      reauthorized = JSON.parse(String(init.body)).password === "my-admin-secret";
      return Response.json({ok:reauthorized});
    }
    if (url.endsWith("/me")) return Response.json({login_method:"password"});
    if (init.method === "POST") {
      submits++;
      return reauthorized ? Response.json({id:"dealer_123"}) : Response.json({error:{message:"请重新认证后再操作。"}}, {status:403});
    }
    return Response.json({items:[],can_create:true});
  });
  vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<AdminAccountsPane token="ams-test" />));
  await click(button("创建账号", host));
  const [name, login, password] = fields();
  await enter(name,"业务"); await enter(login,"staff"); await enter(password,"staff-password");
  await submit();
  expect(document.body.textContent).toContain("你的管理员密码");
  await enter(fields()[3],"my-admin-secret");
  await submit();
  expect(reauthorized).toBe(true);
  expect(submits).toBe(2);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
