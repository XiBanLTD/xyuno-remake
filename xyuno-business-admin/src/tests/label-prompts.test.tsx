// @vitest-environment jsdom
import "./ui-controls";
import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LabelPromptsPanel } from "../live/domains/security/label-prompts-panel";
import { generalForm, handled, labelConfig, labelForm, labelsOf, promptSummary } from "../live/domains/security/label-prompt-forms";
import { supportsReplay } from "../live/shared/forms/replay";
vi.mock("../live/auth/session", () => ({ useAdmin: () => ({ token: "operator", profile: { id: "root", role: "superadmin" }, target: { version: "v1" } }) }));
let root: Root, host: HTMLDivElement;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("crypto", webcrypto); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const view = { revision: 3, general_prompt: "按角色设定自然回应。", prompts: { political_n: "不展开政治话题。", violent_weapons: "" }, intercept: { sexual_terms: false, made_up: true },
  known_labels: ["political_n", "political_figure", "sexual_terms", "violent_weapons"], default_intercept: ["political_n", "sexual_terms", "violent_weapons"], prompt_limit: 400 };
const config = labelConfig(view);
test("配置的读取：处理开关取设置值，没有设置的已知标签按默认；提示三种状态", () => {
  expect(labelsOf(config)).toEqual(["political_n", "political_figure", "sexual_terms", "violent_weapons", "made_up"]);
  expect([handled(config, "political_n"), handled(config, "political_figure"), handled(config, "sexual_terms"), handled(config, "made_up"), handled(config, "unknown")]).toEqual([true, false, false, true, false]);
  expect([promptSummary(config, "political_n"), promptSummary(config, "violent_weapons"), promptSummary(config, "political_figure")]).toEqual(["不展开政治话题。", "不加提示", "沿用通用提示"]);
  expect(promptSummary(labelConfig({ ...view, general_prompt: "" }), "political_figure")).toBe("未设置");
});
test("通用提示表单：带当前版本整份提交，超长在提交前拒绝，写入走重放登记", () => {
  const form = generalForm(config);
  expect(form.body({ general_prompt: "  新的通用提示  " })).toEqual({ revision: 3, general_prompt: "新的通用提示", prompts: config.prompts, intercept: config.intercept });
  expect(() => form.body({ general_prompt: "x".repeat(401) })).toThrow(/最多 400/);
  expect(supportsReplay("POST", "product/guardrail-label-prompts")).toBe(true);
});
test("标签表单：三种提示方式与处理开关，只改这个标签，其余整份带回；新标签校验名称", () => {
  const edit = labelForm(config, "political_n");
  expect(edit.initial).toMatchObject({ label: "political_n", intercept: "default", mode: "own", prompt: "不展开政治话题。" });
  expect(edit.fields.find(item => item.key === "label")?.disabled).toBe(true);
  expect(edit.body({ ...edit.initial, intercept: "off", mode: "general" })).toEqual({ revision: 3, general_prompt: config.general_prompt, prompts: { violent_weapons: "" }, intercept: { sexual_terms: false, made_up: true, political_n: false } });
  expect(edit.body({ ...edit.initial, mode: "none" })).toMatchObject({ prompts: { political_n: "", violent_weapons: "" }, intercept: config.intercept });
  expect(() => edit.body({ ...edit.initial, mode: "own", prompt: "  " })).toThrow(/请填写/);
  expect(() => edit.body({ ...edit.initial, mode: "own", prompt: "x".repeat(401) })).toThrow(/最多 400/);
  const fresh = labelForm(config);
  expect(fresh.initial).toMatchObject({ label: "", intercept: "default", mode: "general" });
  expect(fresh.body({ ...fresh.initial, label: " custom_a ", intercept: "on" })).toMatchObject({ intercept: { ...config.intercept, custom_a: true }, prompts: config.prompts });
  for (const bad of ["Bad-Label", "1a", "", "nonLabel"]) expect(() => fresh.body({ ...fresh.initial, label: bad })).toThrow(/标签为小写字母开头/);
  expect(edit.fields.find(item => item.key === "prompt")?.visible?.({ mode: "own" })).toBe(true);
  expect(edit.fields.find(item => item.key === "prompt")?.visible?.({ mode: "none" })).toBe(false);
});
test("面板：列出标签、处理状态与提示；没有修改时不能提交", async () => {
  const fetched = vi.fn<typeof fetch>(async () => Response.json(view));
  vi.stubGlobal("fetch", fetched);
  await act(async () => root.render(<LabelPromptsPanel />));
  for (const expected of ["输入风控提示", "第 3 版", "political_n", "不展开政治话题。", "沿用通用提示", "不加提示", "made_up", "（默认）"]) expect(host.textContent, expected).toContain(expected);
  const open = [...document.querySelectorAll("button")].find(item => item.getAttribute("aria-label") === "设置标签 political_figure")!;
  await act(async () => open.click());
  expect(document.body.textContent).toContain("标签 political_figure");
  const submit = [...document.querySelectorAll("button")].find(item => item.getAttribute("form") === "live-action")!;
  expect(submit.hasAttribute("disabled")).toBe(true);
});
