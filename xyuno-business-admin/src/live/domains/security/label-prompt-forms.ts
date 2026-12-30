import { str, type Row } from "../../infra/api";
import { field, type FormSpec } from "../../shared/forms/model";
const path = "product/guardrail-label-prompts";
const LABEL = /^[a-z][a-z0-9_]{0,79}$/;
export interface LabelConfig {
  revision: number; general_prompt: string; prompts: Record<string, string>; intercept: Record<string, boolean>;
  known_labels: string[]; default_intercept: string[]; limit: number;
}
const record = <T,>(value: unknown): Record<string, T> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, T> : {};
export function labelConfig(data: Row): LabelConfig {
  const list = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  return { revision: Number(data.revision ?? 0), general_prompt: str(data.general_prompt), prompts: record<string>(data.prompts), intercept: record<boolean>(data.intercept),
    known_labels: list(data.known_labels), default_intercept: list(data.default_intercept), limit: Number(data.prompt_limit ?? 400) };
}
/** Whether a hit on the label is handled: what the operator set, else the default for the labels known to the detector. */
export const handled = (config: LabelConfig, label: string) => config.intercept[label] ?? config.default_intercept.includes(label);
/** Every label on screen: the known ones and any the operator added. */
export const labelsOf = (config: LabelConfig) => [...new Set([...config.known_labels, ...Object.keys(config.prompts), ...Object.keys(config.intercept)])];
export function promptSummary(config: LabelConfig, label: string) {
  if (!Object.hasOwn(config.prompts, label)) return config.general_prompt ? "沿用通用提示" : "未设置";
  return config.prompts[label] || "不加提示";
}
/** The whole configuration at the revision on screen; a save replaces it as a new revision. */
const whole = (config: LabelConfig, change: Partial<Pick<LabelConfig, "general_prompt" | "prompts" | "intercept">>) => ({
  revision: config.revision, general_prompt: config.general_prompt, prompts: config.prompts, intercept: config.intercept, ...change,
});
export function generalForm(config: LabelConfig): FormSpec {
  return {
    title: "通用提示", description: "命中的标签没有单独写提示时使用。只有玩家本轮输入通过检测、且检测结果带了该标签时，才会追加到本轮请求的系统提示；留空则不追加。",
    method: "POST", path, statusPath: path, conflictRequiresRefresh: true, submitLabel: "保存", requireChange: true,
    fields: [{ ...field("general_prompt", "通用提示", "textarea"), maxLength: config.limit }],
    initial: { general_prompt: config.general_prompt },
    body: v => {
      if (v.general_prompt.length > config.limit) throw new Error(`通用提示最多 ${config.limit} 字。`);
      return whole(config, { general_prompt: v.general_prompt.trim() });
    },
  };
}
export function labelForm(config: LabelConfig, label?: string): FormSpec {
  const own = label !== undefined && Object.hasOwn(config.prompts, label);
  return {
    title: label ? `标签 ${label}` : "添加标签",
    description: "标签来自检测结果。处理开关决定命中该标签时是否追加提示；提示方式决定追加哪一段。",
    method: "POST", path, statusPath: path, conflictRequiresRefresh: true, submitLabel: "保存", requireChange: true,
    fields: [
      { ...field("label", "标签", "text", undefined, true), disabled: label !== undefined, placeholder: "小写字母开头，如 political_n" },
      field("intercept", "命中时", "select", [["default", "按默认"], ["on", "处理"], ["off", "不处理"]]),
      field("mode", "提示方式", "select", [["general", "沿用通用提示"], ["own", "使用下面的提示"], ["none", "不加提示"]]),
      { ...field("prompt", "该标签的提示", "textarea"), maxLength: config.limit, visible: v => v.mode === "own" },
    ],
    initial: {
      label: label ?? "", intercept: label === undefined || config.intercept[label] === undefined ? "default" : config.intercept[label] ? "on" : "off",
      mode: !own ? "general" : config.prompts[label!] === "" ? "none" : "own", prompt: own ? config.prompts[label!] : "",
    },
    body: v => {
      const name = (label ?? v.label).trim();
      if (!LABEL.test(name) || name === "nonLabel") throw new Error("标签为小写字母开头，只含小写字母、数字和下划线。");
      const prompts = { ...config.prompts }, intercept = { ...config.intercept };
      if (v.mode === "general") delete prompts[name];
      else if (v.mode === "none") prompts[name] = "";
      else {
        if (!v.prompt.trim()) throw new Error("请填写该标签的提示。");
        if (v.prompt.length > config.limit) throw new Error(`提示最多 ${config.limit} 字。`);
        prompts[name] = v.prompt.trim();
      }
      if (v.intercept === "default") delete intercept[name]; else intercept[name] = v.intercept === "on";
      return whole(config, { prompts, intercept });
    },
  };
}
