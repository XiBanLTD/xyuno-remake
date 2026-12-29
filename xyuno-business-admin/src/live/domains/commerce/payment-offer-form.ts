import { str, type Row } from "../../infra/api";
import { field, type FormSpec } from "../../shared/forms/model";
export const channelNames: Record<string, string> = { wechat: "微信支付", alipay: "支付宝" };
export const kindNames: Record<string, string> = { credits: "电量包", membership: "月卡" };
const whole = (value: string, label: string, min: number, max: number) => {
  if (!/^\d+$/.test(value.trim()) || Number(value) < min || Number(value) > max) throw new Error(`${label}须为 ${min.toLocaleString("en-US")} 到 ${max.toLocaleString("en-US")} 的整数。`);
  return Number(value);
};
/** Yuan with at most two decimals into fen; the server stores and compares fen only. */
export function fenOf(value: string) {
  if (!/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(value.trim())) throw new Error("售价须为大于 0 的金额，最多两位小数。");
  const [whole, fraction = ""] = value.trim().split(".");
  const fen = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (fen < 1 || fen > 2147483647) throw new Error("售价超出允许范围。");
  return fen;
}
export const yuan = (fen: unknown) => typeof fen === "number" ? (fen / 100).toFixed(2) : "";
const channelsOf = (value: unknown) => Array.isArray(value) ? value.filter((c): c is string => typeof c === "string") : [];
/**
 * One offer as a publication form. A new offer starts at revision 0; an existing one is published against the revision on screen,
 * so a stale page is refused and never overwrites another operator's change.
 */
export function paymentOfferForm(offer: Row = {}): FormSpec {
  const isNew = !offer.sku, kind = str(offer.kind) || "credits";
  return {
    title: isNew ? "新增支付商品" : "发布支付商品新版本",
    description: "每次发布生成新的版本，历史版本保留。已创建的订单继续按下单时的价格与赠电结算。售价以元填写，系统按分保存。",
    method: "POST", path: "product/payment-offers", statusPath: "product/payment-offers", requireChange: true, conflictRequiresRefresh: true,
    fields: [
      { ...field("sku", "商品编号", "text", undefined, true), disabled: !isNew, placeholder: "例如：pack-6；月卡须与会员档位的商品编号一致" },
      { ...field("kind", "商品类型", "select", [["credits", "电量包"], ["membership", "月卡"]]), disabled: !isNew },
      field("name", "商品名称", "text", undefined, true),
      field("price", "售价（元）", "text", undefined, true),
      field("base_points", "本金电量（点，电量包）", "text"),
      field("first_bonus_points", "首充赠电（点，仅首笔）", "text"),
      field("regular_bonus_points", "普通赠电（点）", "text"),
      field("days", "有效天数（月卡）", "text"),
      field("wechat", "开放微信支付", "checkbox"),
      field("alipay", "开放支付宝", "checkbox"),
      field("enabled", "上架", "checkbox"),
    ],
    initial: {
      sku: str(offer.sku), kind, name: str(offer.name), price: yuan(offer.amount_minor),
      base_points: str(offer.base_points ?? ""), first_bonus_points: str(offer.first_bonus_points ?? "0"), regular_bonus_points: str(offer.regular_bonus_points ?? "0"),
      days: str(offer.days ?? ""), wechat: String(channelsOf(offer.channels).includes("wechat")), alipay: String(channelsOf(offer.channels).includes("alipay")), enabled: String(offer.enabled !== false),
    },
    body: v => {
      const membership = v.kind === "membership";
      const channels = ["wechat", "alipay"].filter(c => v[c] === "true");
      if (!v.sku.trim() || !v.name.trim()) throw new Error("请填写商品编号与名称。");
      return { items: [{
        sku: v.sku.trim(), expected_revision: Number(offer.revision ?? 0), kind: v.kind, name: v.name.trim(), amount_minor: fenOf(v.price),
        base_points: membership ? 0 : whole(v.base_points || "0", "本金电量", 1, 1_000_000),
        first_bonus_points: membership ? 0 : whole(v.first_bonus_points || "0", "首充赠电", 0, 1_000_000),
        regular_bonus_points: membership ? 0 : whole(v.regular_bonus_points || "0", "普通赠电", 0, 1_000_000),
        days: membership ? whole(v.days, "有效天数", 1, 3660) : null, channels, enabled: v.enabled === "true",
      }] };
    },
  };
}
