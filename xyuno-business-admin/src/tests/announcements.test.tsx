// @vitest-environment jsdom
import "./ui-controls";
import { toast } from "sonner";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, test, expect, vi } from "vitest";
import { announcementSpec, canDeleteAnnouncement } from "@/live/domains/content/announcements";
import { supportsReplay } from "@/live/shared/operations/forms";
import { AnnouncementsPage } from "@/live/domains/content/announcements-page";
const state = vi.hoisted(() => ({ profile: { role: "superadmin", tenant_id: "" } }));
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "t", profile: state.profile }) }));
const searchStore = vi.hoisted(() => ({ value: {} as Record<string, string>, listeners: new Set<() => void>() }));
vi.mock("@tanstack/react-router", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useRouter: () => undefined,
    useSearch: () => useSyncExternalStore(listener => { searchStore.listeners.add(listener); return () => { searchStore.listeners.delete(listener); }; }, () => searchStore.value),
    useNavigate: () => (options: { search: (previous: Record<string, string>) => Record<string, string> }) => {
      searchStore.value = Object.fromEntries(Object.entries(options.search(searchStore.value)).filter(([, value]) => value !== undefined));
      searchStore.listeners.forEach(listener => listener());
    },
  };
});
vi.mock("sonner", () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));
const item = { id: "a1", tenant_id: "tenant-a", title: "新标题", content: "新正文<script>文本</script>", expires_at: null, revision: 4, status: "published", draft_changed: true,
  published: { title: "线上标题", content: "线上正文", expires_at: null } };
let host: HTMLDivElement, root: Root;
let writes: RequestInit[];
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  state.profile = { role: "superadmin", tenant_id: "" }; writes = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (init.method !== "GET") { writes.push(init); return Response.json(item); }
    return Response.json(url.includes("/announcements/a1") ? item : { items: [item], total: 1, page: 1, page_size: 20, can_write: true, tenant_id: null });
  }));
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const render = () => act(async () => { searchStore.value = {}; root.render(<AnnouncementsPage />); });
const click = async (text: string) => act(async () => {
  const node = [...document.querySelectorAll("button")].find(button => button.textContent === text);
  if (!node) throw new Error("找不到按钮：" + text);
  node.click();
});
const fill = (name: string, value: string) => act(async () => {
  const input = [...document.querySelectorAll("label")].find(label => label.textContent?.includes(name))?.querySelector("input,textarea") as HTMLInputElement;
  Object.getOwnPropertyDescriptor(input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
test("draft update preserves instant precision, revision and immutable tenant, all writes can replay", () => {
  const original = { ...item, expires_at: "2026-12-15T01:02:33.123Z" };
  const spec = announcementSpec("edit", original);
  expect(spec.body({ ...spec.initial, title: " 修改 " })).toEqual({ revision: 4, title: "修改", content: item.content, expires_at: original.expires_at });
  expect(spec.fields.some(field => field.key === "tenant_id")).toBe(false);
  for (const action of ["create", "edit", "publish", "offline", "delete"] as const) {
    const form = announcementSpec(action, action === "create" ? {} : item);
    expect(supportsReplay(form.method, form.path)).toBe(true);
  }
  expect(canDeleteAnnouncement({ status: "draft", published: null })).toBe(true);
  expect(canDeleteAnnouncement({ status: "offline", published: item.published })).toBe(false);
});
test("preview uses plain text, offline confirms actual published snapshot and target tenant", async () => {
  await render();
  const toolbar = host.querySelector('[aria-label="筛选与操作"]')!;
  const create = [...toolbar.querySelectorAll("button")].find(button => button.textContent === "新建公告")!;
  const refresh = toolbar.querySelector('[aria-label="刷新"]')!;
  expect(create.compareDocumentPosition(refresh) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(host.querySelector("header")?.textContent ?? "").not.toContain("新建公告");
  await click("详情与操作");
  expect(document.querySelector('[aria-label="当前草稿预览"]')?.textContent).toContain("<script>文本</script>");
  expect(document.querySelector("script")).toBeNull();
  await click("下线");
  const preview = document.querySelector('[aria-label="即将下线的线上版本"]');
  expect(preview?.textContent).toContain("线上正文"); expect(preview?.textContent).not.toContain("新正文");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("tenant-a");
  await click("提交"); await click("确认执行");
  expect(writes[0].body).toBe(JSON.stringify({ revision: 4 }));
});
test("superadmin must choose target tenant; unchanged or restored fields close directly, changed fields confirm", async () => {
  await render(); await click("新建公告");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("目标租户 ID");
  await fill("公告标题", "草稿"); await click("取消");
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("有未保存的修改");
  await click("继续编辑");
  expect(([...document.querySelectorAll("label")].find(label => label.textContent === "公告标题")?.querySelector("input") as HTMLInputElement).value).toBe("草稿");
  await fill("公告标题", ""); await click("取消");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await click("新建公告");
  expect(([...document.querySelectorAll("label")].find(label => label.textContent === "公告标题")?.querySelector("input") as HTMLInputElement).value).toBe("");
  // Date-time fields use the shared picker instead of the browser's native control.
  expect(document.querySelector('[role="dialog"] input[type="datetime-local"]')).toBeNull();
  expect(document.querySelector('[role="dialog"] button[aria-label="截止时间：未选择"]')).not.toBeNull();
  await fill("目标租户 ID", "tenant-z"); await fill("公告标题", "新公告"); await fill("公告正文", "内容");
  await act(async () => document.querySelector("form#live-action")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(JSON.parse(String(writes[0].body))).toEqual({ tenant_id: "tenant-z", title: "新公告", content: "内容", expires_at: null });
});
test("uncertain write locks close, retries exact body and idempotency key", async () => {
  let attempts = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (init.method === "GET") return Response.json(url.includes("/announcements/a1") ? item : { items: [item], total: 1, can_write: true, tenant_id: "tenant-a" });
    writes.push(init); if (++attempts === 1) throw new Error("network"); return Response.json(item);
  }));
  await render(); await click("详情与操作"); await click("编辑草稿"); await fill("公告标题", "修改标题");
  await act(async () => document.querySelector("form#live-action")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect([...document.querySelectorAll("button")].find(button => button.textContent === "取消")?.disabled).toBe(true);
  await click("重试原请求");
  expect(writes).toHaveLength(2); expect(writes[1].body).toBe(writes[0].body); expect(writes[1].headers).toEqual(writes[0].headers);
});
test("published unchanged records cannot publish twice or delete", async () => {
  const unchanged = { ...item, draft_changed: false };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.includes("/announcements/a1") ? unchanged : { items: [unchanged], total: 1, can_write: true, tenant_id: null })));
  await render(); await click("详情与操作");
  expect([...document.querySelectorAll("button")].find(button => button.textContent === "发布更新")?.disabled).toBe(true);
  expect([...document.querySelectorAll("button")].some(button => button.textContent === "删除草稿")).toBe(false);
});
test("revision conflict keeps input and blocks resubmission until refresh", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (init.method !== "GET") { writes.push(init); return Response.json({ error: { code: "revision_conflict", message: "公告版本发生变化" } }, { status: 409 }); }
    return Response.json(url.includes("/announcements/a1") ? item : { items: [item], total: 1, can_write: true, tenant_id: null });
  }));
  await render(); await click("详情与操作"); await click("编辑草稿"); await fill("公告标题", "保留输入");
  await act(async () => document.querySelector("form#live-action")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("记录状态发生冲突");
  expect([...document.querySelectorAll("button")].find(button => button.textContent === "保存修改")?.disabled).toBe(true);
  expect(([...document.querySelectorAll("label")].find(label => label.textContent === "公告标题")?.querySelector("input") as HTMLInputElement).value).toBe("保留输入");
  expect(writes).toHaveLength(1);
});
test("permission failure is explicit and does not expose write actions", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { code: "permission_denied", message: "没有公告管理权限" } }, { status: 403 })));
  await render();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(toast.error).toHaveBeenCalledWith("没有公告管理权限",expect.anything());
  expect([...host.querySelectorAll("button")].find(button => button.textContent === "新建公告")?.disabled).toBe(true);
  expect(host.querySelector("tbody")).toBeNull();
});


test("announcement tables default to 10 rows and preserve page size selection", async () => {
  const { chooseSelect } = await import("./ui-controls");
  const requests: URLSearchParams[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const query = new URL(url, "http://localhost").searchParams;
    if (url.includes("/announcements/summary")) return Response.json({ counts: { all: 45, draft: 3, published: 40, offline: 1, expired: 1 }, as_of: "2026-12-17T00:00:00Z" });
    requests.push(query);
    return Response.json({ items: [item], total: 45, page: Number(query.get("page")), page_size: Number(query.get("page_size")), can_write: true });
  }));
  await render();
  expect(requests.at(-1)?.get("page_size")).toBe("10");
  expect(host.querySelector('[aria-label="状态"]')?.textContent).toContain("全部状态 · 45");
  const pagination = host.querySelector('[aria-label="分页"]')!;
  await act(async () => [...pagination.querySelectorAll("button")].find(button => button.textContent === "下一页")!.click());
  expect(requests.at(-1)?.get("page")).toBe("2");
  await chooseSelect(host.querySelector('[aria-label="分页"] [role="combobox"]')!, "20");
  expect(requests.at(-1)?.get("page_size")).toBe("20");
  expect(requests.at(-1)?.get("page")).toBe("1");
});
test("定时发布按当前修订提交，校验 5 分钟与截止时间", () => {
  const row = { id: "a1", revision: 4, expires_at: new Date(Date.now() + 2 * 3600000).toISOString(), published: null };
  const spec = announcementSpec("schedule", row);
  expect(spec.path).toBe("product/announcements/a1/schedule");
  expect(spec.method).toBe("POST");
  const local = (offset: number) => { const d = new Date(Date.now() + offset); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  const soon = spec.body({ publish_at: local(60000) });
  expect(() => spec.validate!(soon)).toThrow("至少 5 分钟");
  const late = spec.body({ publish_at: local(3 * 3600000) });
  expect(() => spec.validate!(late)).toThrow("早于截止时间");
  const ok = spec.body({ publish_at: local(3600000) });
  expect(ok.revision).toBe(4);
  expect(() => spec.validate!(ok)).not.toThrow();
  expect(announcementSpec("unschedule", row).path).toBe("product/announcements/a1/unschedule");
});
