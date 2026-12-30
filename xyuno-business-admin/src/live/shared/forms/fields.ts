import type { Field, FormSpec } from "./model";

export function visibleFields(
  spec: FormSpec,
  v: Record<string, string>,
): Field[] {
  return spec.fields.filter((f) => !f.visible || f.visible(v)).filter((f) => {
    if ("kind" in v) {
      if (f.key === "credits") return v.kind === "credits";
      if (f.key === "days") return v.kind === "membership";
      if (["slot", "value"].includes(f.key)) return v.kind === "decoration";
      if (["label", "beneficiary", "share"].includes(f.key))
        return v.kind !== "credits";
    }
    if ("mode" in v) {
      if (f.key === "unit") return v.mode === "per_success";
      if (["input", "output"].includes(f.key)) return ["tokens", "characters"].includes(v.mode);
      if (f.key === "maximum") return v.mode !== "free";
    }
    return true;
  }).map(f => {
    if (spec.path !== "product/prices") return f;
    if (f.optionsFor) return { ...f, options: f.optionsFor(v), disabled: f.disabled || !v.channel };
    if (f.key === "mode" && v.model === "qwen3.7-plus")
      return { ...f, options: f.options?.filter(([mode]) => mode !== "tokens") };
    if (f.key === "input" || f.key === "output") {
      const unit = v.mode === "tokens" ? "Token" : "字符";
      return { ...f, label: "每千" + (f.key === "input" ? "输入" : "输出") + unit + "（积分）" };
    }
    return f;
  });
}
