import { afterEach, expect, test, vi } from "vitest";
import { AdminClient } from "../api/client";

afterEach(() => vi.unstubAllGlobals());
test("列表快照按客户端会话隔离，重访仍请求，写操作与权限失败失效", async () => {
  const fetch = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ items: [{ id: "A" }] }), { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  const a = new AdminClient("/platform-api", "a"), b = new AdminClient("/platform-api", "b");
  const signal = new AbortController().signal;
  const path = "/admin-users?page=1";
  await a.readList(path, signal);
  expect(a.listSnapshot(path)).toEqual({ items: [{ id: "A" }] });
  expect(a.listSnapshot("/admin-users?page=2")).toBeUndefined();
  expect(b.listSnapshot(path)).toBeUndefined();
  await a.readList(path, signal);
  expect(fetch).toHaveBeenCalledTimes(2);
  await a.request("/admin-users/A", { disabled: true });
  expect(a.listSnapshot(path)).toBeUndefined();
  await a.readList(path, signal);
  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ message: "无权访问" }), { status: 403 }));
  await expect(a.readList(path, signal)).rejects.toThrow("无权访问");
  expect(a.listSnapshot(path)).toBeUndefined();
});
