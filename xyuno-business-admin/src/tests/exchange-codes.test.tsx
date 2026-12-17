// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { downloadGeneratedCodes, emptyFilters, exportCodes, generationSpec, revokeSpec } from "@/live/domains/exchange-codes/model";
import * as api from "@/live/infra/api";
import { defaultAdminTarget } from "@/live/infra/target";
import { ActionDialog } from "@/live/shared/action-dialog";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", webcrypto);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function button(label: string) {
  const element = [...document.querySelectorAll("button")].find(item => item.textContent === label);
  expect(element, label).toBeDefined();
  return element!;
}

test("批量生成以整数积分单位提交并交付带编号的本次明文", async () => {
  const result = { batch_id: "batch-1", items: [{id: "cdk-1", code: "private-1"}, {id: "cdk-2", code: "private-2"}] };
  const fetched = vi.fn<typeof fetch>().mockResolvedValue(Response.json(result));
  vi.stubGlobal("fetch", fetched);
  const saved = vi.fn();
  await act(async () => root.render(<ActionDialog spec={generationSpec(true)} onClose={vi.fn()} onSaved={saved} />));
  const input = [...document.querySelectorAll("label")].find(label => label.textContent === "生成数量（1–100）")!.querySelector("input")!;
  expect(input.value).toBe("10");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "2");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("提交").click());
  const [path, request] = fetched.mock.calls[0];
  expect(path).toBe("/admin/v1/product/cdk");
  expect(request).toMatchObject({ method: "POST", headers: { "Idempotency-Key": expect.any(String) } });
  expect(JSON.parse(String(request?.body))).toEqual({ amount: 100000000, max_uses: 1, quantity: 2 });
  expect(saved).toHaveBeenCalledWith(result);
  const download = vi.spyOn(api, "download").mockImplementation(() => {});
  downloadGeneratedCodes(result.items);
  expect(download).toHaveBeenCalledWith("本次生成兑换码.csv",
    '\uFEFF"兑换码标识","兑换码"\r\n"cdk-1","private-1"\r\n"cdk-2","private-2"\r\n', "text/csv;charset=utf-8");
});

test("作废请求结果未知时保护关闭并重试原作废请求", async () => {
  const fetched = vi.fn<typeof fetch>()
    .mockRejectedValueOnce(new Error("connection reset"))
    .mockResolvedValueOnce(Response.json({ id: "cdk-1", status: "revoked" }));
  vi.stubGlobal("fetch", fetched);
  const close = vi.fn();
  const saved = vi.fn();
  await act(async () => root.render(<ActionDialog spec={revokeSpec({ id: "cdk-1" })} onClose={close} onSaved={saved} />));
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("已领取的积分保留");
  await act(async () => button("确认作废").click());
  expect(button("取消").disabled).toBe(true);
  await act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(close).not.toHaveBeenCalled();
  await act(async () => button("重试原请求").click());
  expect(fetched).toHaveBeenCalledTimes(2);
  const [path, request] = fetched.mock.calls[0];
  expect(path).toBe("/admin/v1/product/cdk/cdk-1/revoke");
  expect(request).toMatchObject({ method: "POST", body: "{}", headers: { "Idempotency-Key": expect.any(String) } });
  expect(fetched.mock.calls[1][0]).toBe(path);
  expect(fetched.mock.calls[1][1]?.body).toBe(request?.body);
  expect(fetched.mock.calls[1][1]?.headers).toEqual(request?.headers);
  expect(saved).toHaveBeenCalledWith({ id: "cdk-1", status: "revoked" });
});

test("CSV 导出按已应用批次和日期读取所有分页且仅输出记录字段", async () => {
  const fetched = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({
      items: [{ id: "first", code: "plaintext", code_hash: "hash-digest", created_by: " =formula" }],
      next_cursor: "another-page",
    }))
    .mockResolvedValueOnce(Response.json({ items: [{ id: "second" }], next_cursor: null }));
  vi.stubGlobal("fetch", fetched);
  const download = vi.spyOn(api, "download").mockImplementation(() => {});
  await exportCodes("test-token", defaultAdminTarget,
    { ...emptyFilters, status: "active", batch_id: " batch-1 ", created_to: "2026-12-17" }, new AbortController().signal);
  expect(fetched).toHaveBeenCalledTimes(2);
  const urls = fetched.mock.calls.map(([path]) => new URL(String(path), "http://localhost"));
  for (const url of urls) {
    expect(url.pathname).toBe("/admin/v1/product/cdk/export");
    expect(url.searchParams.get("batch_id")).toBe("batch-1");
    expect(url.searchParams.get("status")).toBe("active");
    expect(url.searchParams.get("created_to")).toBe("2026-12-17T16:00:00.000Z");
  }
  expect(urls[0].searchParams.has("cursor")).toBe(false);
  expect(urls[1].searchParams.get("cursor")).toBe("another-page");
  expect(download).toHaveBeenCalledOnce();
  const [filename, csv, mime] = download.mock.calls[0];
  expect(filename).toBe("兑换码记录.csv");
  expect(mime).toBe("text/csv;charset=utf-8");
  expect(csv).toContain('"first"');
  expect(csv).toContain('"second"');
  expect(csv).toContain("\"' =formula\"");
  expect(csv).not.toMatch(/plaintext|hash-digest/);
});
