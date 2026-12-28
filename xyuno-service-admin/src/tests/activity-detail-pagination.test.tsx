import '../../../xyuno-business-admin/src/tests/ui-controls'
// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ActivityDetail } from "../features/inspection";
import { AdminClient } from "../api/client";
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
const client = new AdminClient("/platform-api", "fixture");
client.request = request;
vi.mock("../api/session", () => ({
  useSession: () => ({ platform: client, control: client, bootstrap: { principal: { role: "superadmin" } } }),
}));
// 用户 2026-12-28 决定（PG1）：审计详情 GET /api/access/detail 每页统一为 10 条，翻页 offset 以 10 递增。
it("pages access detail records ten at a time", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  document.body.append(host);
  request.mockResolvedValue({ kind: "account", item: { id: "owner" }, offset: 0, has_more: true, items: Array.from({ length: 10 }, (_, i) => ({ id: `access:${i}`, actor_id: "root" })) });
  await act(async () => { root.render(<ActivityDetail kind="account" id="owner" onClose={() => {}} />); });
  const offsets = () => request.mock.calls.map(([path]) => new URL(path, "http://fixture").searchParams.get("offset"));
  expect(document.body.textContent).toContain("每页固定 10 条");
  expect(offsets()).toEqual(["0"]);
  const next = Array.from(document.querySelectorAll("button")).find(button => button.textContent === "下一页")!;
  await act(async () => { next.click(); });
  expect(offsets()).toEqual(["0", "10"]);
  await act(async () => root.unmount());
  host.remove();
});
