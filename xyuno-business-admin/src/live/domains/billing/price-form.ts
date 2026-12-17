import { decimal, decimalUnits, str, type Row } from "../../infra/api";
import { field, type FormSpec } from "../../shared/forms/model";

export type PriceModelOption = { model: string; label: string; channel: string; channelLabel: string };
export function priceForm(row: Row, routes: PriceModelOption[] = [], distributedRef = ""): FormSpec {
  // A managed release pins price:{model}:{revision}; saving bumps the revision and the pinned reference stops matching.
  const managed = /^price:.+:[1-9]\d*$/.test(distributedRef);
  const model = str(row.model);
  const channel = model ? routes.find(route => route.model === model)?.channel || "unknown" : "";
  const channelLabels = new Map(routes.map(route => [route.channel, route.channelLabel]));
  if (model && !channelLabels.has(channel)) channelLabels.set(channel, "渠道未记录");
  return {
    title: row.revision ? "编辑客户售价" : "设置客户售价",
    description: managed
      ? `该模型已按 ${distributedRef} 分发。保存后售价版本将变为 price:${str(row.model)}:${Number(row.revision || 0) + 1}，已分发的引用失效，受管调用会被拒绝，直到服务管理端用新引用重新发布。历史账单保留当时的价格。`
      : "新调用使用启用的售价，历史账单保留当时的价格。",
    confirm: managed,
    method: "POST",
    path: "product/prices",
    statusPath: "product/prices",
    fields: [
      {
        ...field("channel", "接入渠道", "select", model ? [...channelLabels] : [["", "请选择接入渠道"], ...channelLabels]),
        disabled: !!model,
        selectValues: (choice, values) => ({ ...values, channel: choice, model: "" }),
      },
      {
        ...field("model", "公开模型", "select", undefined, true),
        optionsFor: values => model
          ? [[model, routes.find(route => route.model === model)?.label || model]]
          : [["", values.channel ? "请选择已接入的模型" : "请先选择接入渠道"],
             ...routes.filter(route => route.channel === values.channel).map(route => [route.model, route.label] as [string, string])],
        disabled: !!model,
        selectValues: (choice, values) => ({
          ...values,
          model: choice,
          mode: choice === "qwen3.7-plus" && values.mode === "tokens" ? "per_success" : values.mode,
        }),
      },
      field("mode", "计价模式", "select", [
        ["per_success", "每次成功"],
        ["characters", "按字符"],
        ["tokens", "按 Token"],
        ["free", "免费"],
      ]),
      field("unit", "单次价格（积分）"),
      field("input", "每千输入单位积分"),
      field("output", "每千输出单位积分"),
      field("maximum", "单次扣费上限（积分）"),
      field("enabled", "启用此售价", "checkbox"),
    ],
    initial: {
      channel, model,
      mode: str(row.mode) || "per_success",
      unit: decimal(row.unit_price),
      input: decimal(row.input_price),
      output: decimal(row.output_price),
      maximum: decimal(row.max_charge ?? 100000000),
      enabled: String(row.enabled ?? false),
    },
    body: (v) => ({
      model: v.model,
      mode: v.mode,
      unit_price: v.mode === "per_success" ? decimalUnits(v.unit) : 0,
      input_price: ["tokens","characters"].includes(v.mode) ? decimalUnits(v.input) : 0,
      output_price: ["tokens","characters"].includes(v.mode) ? decimalUnits(v.output) : 0,
      max_charge: v.mode === "free" ? 0 : decimalUnits(v.maximum),
      enabled: v.enabled === "true",
      revision: Number(row.revision || 0),
    }),
    validate: (body) => {
      if (!body.model) throw new Error("请选择已接入的模型。");
    },
  };
}
