// @vitest-environment jsdom
import "./ui-controls";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PromptTestDialog } from "../live/domains/prompts/test-dialog";
import { cardTestBody, testFileProblem } from "../live/domains/prompts/test-forms";
import { ApiError } from "../live/infra/api";
const state = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../live/auth/session", () => ({ useAdmin: () => ({ token: "operator", profile: { id: "root", role: "superadmin" }, target: { version: "v1" } }) }));
vi.mock("../live/infra/api", async () => ({ ...await vi.importActual("../live/infra/api"), adminRequest: state.request }));
let root: Root, host: HTMLDivElement;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); state.request.mockReset(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const card = { name: "陆时", content: { identity: "钟表匠", opening: "雨夜，店门被推开。" }, report: { warnings: [{ detail: "忽略了展示样式" }], dropped: [{ detail: "外链图片" }], validation: { valid: true } } };
const render = { text: "你是测试模板。", issues: [] as { severity: string; message: string }[] };
const client = { request: vi.fn(async () => render) };
const dialog = () => document.querySelector("[role=dialog]")!;
const button = (label: string) => { const found = [...document.querySelectorAll("button")].find(item => item.textContent === label); expect(found, label).toBeDefined(); return found!; };
async function open() { await act(async () => root.render(<PromptTestDialog client={client as never} id="prompt_a" name="角色模板" version={2} onClose={vi.fn()} />)); }
async function choose(file: File) {
  const input = document.body.querySelector("input[type=file]") as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  await vi.waitFor(() => expect(state.request).toHaveBeenCalled());
}
const type = async (value: string) => {
  const area = document.getElementById("prompt-test-input") as HTMLTextAreaElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, value); area.dispatchEvent(new Event("input", { bubbles: true })); });
};
const json = () => new File(["{}"], "lu.json", { type: "application/json" });
test("请求体：模板文本、角色卡、开场白作为对话记录第一句、本轮输入去空白；文件类型与大小在上传前检查", () => {
  expect(cardTestBody({ id: "p", version: 3, template: "模板", card: card as never, input: " 今晚下雨吗？ " })).toEqual({
    action: "send", prompt_id: "p", version: 3, template: "模板", name: "陆时", content: card.content,
    history: [{ role: "assistant", content: "雨夜，店门被推开。" }], text: "今晚下雨吗？" });
  expect(cardTestBody({ id: "p", version: 3, template: "模板", card: { ...card, content: { identity: "x" } } as never, input: "一句" })).not.toHaveProperty("history");
  expect(testFileProblem(new File(["x"], "a.txt"))).toMatch(/JSON、PNG 或 XML/);
  expect(testFileProblem(new File([], "a.json"))).toMatch(/空的/);
  const large = new File(["x"], "a.png"); Object.defineProperty(large, "size", { value: 10 * 1024 * 1024 + 1 });
  expect(testFileProblem(large)).toMatch(/10 MB/);
  expect(testFileProblem(new File(["x"], "a.XML"))).toBe("");
});
test("解析、发送、读取回复：每一步带固定请求编号，回复只在完成后显示", async () => {
  state.request.mockImplementation(async (_token: string, path: string, method?: string, body?: Record<string, unknown>) => {
    if (method === "POST" && body?.action === "prepare") return { name: card.name, content: card.content, report: card.report };
    if (method === "POST") return { id: "task_1", task_id: "task_1", status: "pending", model: "qwen3.7-plus" };
    return state.request.mock.calls.filter(call => String(call[1]).includes("task=task_1")).length > 1
      ? { id: "task_1", status: "completed", finished: true, model: "qwen3.7-plus", text: "今晚有雨，带伞。" } : { id: "task_1", status: "pending", finished: false };
  });
  await open();
  expect(button("发送测试").disabled).toBe(true);
  await choose(json());
  const prepare = state.request.mock.calls[0];
  expect(prepare.slice(1, 3)).toEqual(["product/prompt-tests", "POST"]);
  expect(prepare[3]).toEqual({ action: "prepare", name: "lu.json", data: "e30=" });
  expect(prepare[4]).toEqual(expect.any(String));
  await vi.waitFor(() => expect(dialog().textContent).toContain("角色：陆时"));
  expect(dialog().textContent).toContain("提示 1 项：忽略了展示样式");
  expect(dialog().textContent).toContain("未导入 1 项");
  expect(button("发送测试").disabled).toBe(true);
  await type("今晚下雨吗？");
  expect(button("发送测试").disabled).toBe(false);
  await act(async () => button("发送测试").click());
  await vi.waitFor(() => expect(dialog().textContent).toContain("今晚有雨，带伞。"), { timeout: 8000 });
  expect(client.request).toHaveBeenCalledWith("/prompts/prompt_a/versions/2/render", { format: "markdown", mode: "template" });
  const send = state.request.mock.calls.find(call => call[3]?.action === "send")!;
  expect(send[3]).toMatchObject({ prompt_id: "prompt_a", version: 2, template: "你是测试模板。", name: "陆时", text: "今晚下雨吗？" });
  expect(send[4]).not.toBe(prepare[4]);
  expect(dialog().textContent).toContain("模型回复 · qwen3.7-plus");
  expect(button("再测一次")).toBeDefined();
}, 15000);
test("测试失败（回复被内容安全检查拒绝）显示服务端的原因，不显示回复", async () => {
  state.request.mockImplementation(async (_token: string, path: string, method?: string, body?: Record<string, unknown>) => {
    if (body?.action === "prepare") return { name: card.name, content: card.content, report: card.report };
    if (method === "POST") return { id: "task_2", task_id: "task_2", status: "pending" };
    return { id: "task_2", status: "failed", finished: true, error: { code: "inference_moderation_unconfirmed", message: "内容安全检查未通过，请稍后重试或调整内容。" } };
  });
  await open(); await choose(json()); await vi.waitFor(() => expect(dialog().textContent).toContain("角色：陆时")); await type("一句");
  await act(async () => button("发送测试").click());
  await vi.waitFor(() => expect(dialog().textContent).toContain("内容安全检查未通过"));
  expect(dialog().textContent).toContain("inference_moderation_unconfirmed");
  expect(dialog().textContent).not.toContain("模型回复");
});
test("登记结果未知：保留原请求编号，重试用同一编号；不符合创作规则的角色卡不能发送", async () => {
  let attempts = 0;
  state.request.mockImplementation(async (_token: string, path: string, method?: string, body?: Record<string, unknown>) => {
    if (body?.action === "prepare") return { name: card.name, content: card.content, report: card.report };
    if (method === "POST") { if (attempts++ === 0) throw new ApiError("请求超时，结果未确认。", 504, "timeout", undefined, true); return { id: "task_3", task_id: "task_3", status: "pending" }; }
    return { id: "task_3", status: "completed", finished: true, model: "m", text: "好" };
  });
  await open(); await choose(json()); await vi.waitFor(() => expect(dialog().textContent).toContain("角色：陆时")); await type("一句");
  await act(async () => button("发送测试").click());
  await vi.waitFor(() => expect(dialog().textContent).toContain("登记结果尚未确认"));
  await act(async () => button("重试登记").click());
  await vi.waitFor(() => expect(dialog().textContent).toContain("模型回复"), { timeout: 8000 });
  const sends = state.request.mock.calls.filter(call => call[3]?.action === "send");
  expect(sends).toHaveLength(2);
  expect(sends[1][4]).toBe(sends[0][4]);
}, 15000);
test("角色卡不符合创作规则时不能发送，并说明原因", async () => {
  state.request.mockResolvedValue({ name: "超限", content: {}, report: { validation: { valid: false, code: "character_card_too_large", message: "角色卡超过上限" } } });
  await open(); await choose(json());
  await vi.waitFor(() => expect(dialog().textContent).toContain("角色卡超过上限"));
  await type("一句");
  expect(button("发送测试").disabled).toBe(true);
});
test("关闭保护：选了文件或写了输入后关闭要确认，未改动直接关闭", async () => {
  const onClose = vi.fn();
  state.request.mockResolvedValue({ name: card.name, content: card.content, report: card.report });
  await act(async () => root.render(<PromptTestDialog client={client as never} id="prompt_a" name="角色模板" version={2} onClose={onClose} />));
  await act(async () => button("取消").click());
  expect(onClose).toHaveBeenCalledTimes(1);
  await act(async () => root.render(<PromptTestDialog client={client as never} id="prompt_a" name="角色模板" version={2} onClose={onClose} />));
  await type("写了一半");
  await act(async () => button("取消").click());
  expect(document.body.textContent).toContain("有未保存的修改，关闭后将放弃这些修改。");
  expect(onClose).toHaveBeenCalledTimes(1);
  await act(async () => button("继续编辑").click());
  expect(onClose).toHaveBeenCalledTimes(1);
  await act(async () => button("取消").click());
  await act(async () => button("放弃修改").click());
  expect(onClose).toHaveBeenCalledTimes(2);
});
