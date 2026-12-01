import { decimal, decimalUnits, object, str, type Row } from "../../infra/api";
import { createFormSpec, field, reason, localDate, storedDate, type FormSpec } from "../../shared/forms/model";

export function commerceForm(module: string, action: string, row: Row = {}): FormSpec {
  const id = encodeURIComponent(str(row.id)), base = "product/" + module, config = object(row.config);
  const spec = createFormSpec(module, action, row);
  if (action === "编辑" || action === "新建") {
    spec.method = id ? "PATCH" : "POST";
    if (module === "catalog") {
      spec.fields = [
        field("name", "名称", "text", undefined, true),
        {
          ...field("kind", "商品类型", "select", [
            ["credits", "积分包"],
            ["membership", "会员"],
            ["decoration", "装扮"],
          ]),
          disabled: !!id,
        },
        field("price", "价格（积分）", "text", undefined, true),
        field("credits", "充值积分"),
        field("days", "会员天数", "number"),
        field("label", "权益名称"),
        field("slot", "装扮位置", "select", [
          ["theme", "主题"],
          ["avatar_frame", "头像框"],
          ["bubble", "气泡"],
        ]),
        field("value", "装扮值"),
        field("beneficiary", "受益账号"),
        field("share", "分成比例（%）"),
        field("enabled", "启用", "checkbox"),
      ];
      spec.initial = {
        name: str(row.name),
        kind: str(row.kind) || "credits",
        price: decimal(row.price),
        credits: decimal(config.credits || 100000000),
        days: str(config.days || 30),
        label: str(config.label),
        slot: str(config.slot) || "theme",
        value: str(config.value) || "#8e7cc3",
        beneficiary: str(row.beneficiary_id),
        share: decimal(row.share_bps, 2),
        enabled: String(row.enabled ?? true),
      };
      spec.body = (v) => ({
        name: v.name,
        kind: v.kind,
        price: decimalUnits(v.price),
        config:
          v.kind === "credits"
            ? { credits: decimalUnits(v.credits) }
            : v.kind === "membership"
              ? { days: Number(v.days), label: v.label || v.name.slice(0, 50) }
              : {
                  slot: v.slot,
                  value: v.value,
                  label: v.label || v.name.slice(0, 50),
                },
        enabled: v.enabled === "true",
        beneficiary_id:
          v.kind !== "credits" && v.beneficiary.trim()
            ? v.beneficiary.trim()
            : null,
        share_bps:
          v.kind !== "credits" && v.beneficiary.trim()
            ? decimalUnits(v.share, 2)
            : 0,
      });
    } else if (module === "activities") {
      spec.fields = [
        field("title", "标题", "text", undefined, true),
        field("description", "活动说明", "textarea"),
        field("primary", "初次奖励（积分）"),
        field("secondary", "完成对话奖励（积分）"),
        field("starts", "开始时间", "datetime-local"),
        field("ends", "结束时间", "datetime-local"),
        field("enabled", "启用", "checkbox"),
      ];
      spec.initial = {
        title: str(row.title),
        description: str(row.description),
        primary: decimal(row.primary_reward),
        secondary: decimal(row.secondary_reward),
        starts: localDate(row.starts_at),
        ends: localDate(row.ends_at),
        enabled: String(row.enabled ?? true),
      };
      spec.body = (v) => ({
        title: v.title,
        description: v.description,
        primary_reward: decimalUnits(v.primary),
        secondary_reward: decimalUnits(v.secondary),
        enabled: v.enabled === "true",
        ...(v.starts ? { starts_at: storedDate(v.starts, row.starts_at) } : {}),
        ends_at: v.ends ? storedDate(v.ends, row.ends_at) : null,
      });
    }
  } else if (["上架", "下架"].includes(action)) {
    spec.method = "PATCH";
    spec.body = () => ({ enabled: action === "上架" });
  } else if (["通过审核", "驳回", "沙箱通过"].includes(action)) {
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
  } else if (action === "确认结算") {
    spec.path += "/settle";
    spec.confirm = true;
  } else if (module === "cdk") {
    spec.path = base;
    spec.fields = [field("amount", "兑换积分", "text", undefined, true)];
    spec.initial = { amount: "100" };
    spec.body = (v) => ({ amount: decimalUnits(v.amount), max_uses: 1 });
  }
  return spec;
}
