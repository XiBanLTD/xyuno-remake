import { type Row } from "../../infra/api";
import { createFormSpec, field, reason, type FormSpec } from "../../shared/forms/model";

export function contentForm(module: string, action: string, row: Row = {}): FormSpec {
  const spec = createFormSpec(module, action, row);
  if (["通过审核", "驳回", "沙箱通过"].includes(action)) {
    spec.path += "/decision";
    spec.confirm = action === "驳回";
    spec.fields = [{ ...reason, required: action === "驳回" }];
    spec.initial = { reason: "", age_rating: "unrated" };
    if (module === "reviews")
      spec.fields.unshift(
        field("age_rating", "年龄分级", "select", [
          ["unrated", "未分级"],
          ["general", "全年龄"],
          ["adult", "成人"],
        ]),
      );
    spec.body = (v) => ({
      status: action === "驳回" ? "rejected" : "approved",
      reason: module === "reviews" ? v.reason.trim() : v.reason,
      ...(module === "reviews" ? { age_rating: v.age_rating } : {}),
    });
  } else if (action === "下架作品") {
    spec.path += "/takedown";
    spec.confirm = true;
    spec.fields = [reason];
    spec.initial = { reason: "" };
    spec.body = (v) => ({
      revision: row.publication_revision ?? row.revision,
      reason: v.reason.trim(),
    });
  } else if (action === "处理举报") {
    spec.path += "/resolve";
    spec.fields = [
      field("resolution", "处理结论", "textarea", undefined, true),
      field("action", "联动动作", "select", [
        ["none", "仅处理举报"],
        ["hide", "隐藏对象"],
        ["suspend", "停用账号"],
      ]),
    ];
    spec.initial = { resolution: "", action: "none" };
    spec.body = (v) => ({ resolution: v.resolution, action: v.action });
  }
  return spec;
}
