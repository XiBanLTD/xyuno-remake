import { type Row } from "../../infra/api";
import { createFormSpec, field, reason, type FormSpec } from "../../shared/forms/model";

export function dashboardForm(module: string, action: string, row: Row = {}, ids: string[] = []): FormSpec {
  const base = "product/" + module;
  const spec = createFormSpec(module, action, row);
  spec.path = base + "/push-weights";
  spec.fields = [
    field("multiplier", "倍率", "select", [
      ["15000", "1.5×"],
      ["20000", "2.0×"],
      ["25000", "2.5×"],
      ["30000", "3.0×"],
    ]),
    field("expiry", "有效期", "select", [
      ["7d", "7日"],
      ["30d", "30日"],
      ["permanent", "永久"],
    ]),
    reason,
  ];
  spec.initial = { multiplier: "15000", expiry: "7d", reason: "" };
  spec.body = (v) => ({
    action: action === "撤销加精" ? "revoke" : "boost",
    publication_ids: ids,
    multiplier_bps: Number(v.multiplier),
    expires_in: v.expiry,
    reason: v.reason.trim(),
  });
  return spec;
}
