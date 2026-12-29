import { str, type Row } from "../../infra/api";
import { field, type FormSpec } from "../../shared/forms/model";
const yes = "是", no = "否";
const whole = (value: string, label: string, min = 0, max = 1_000_000) => {
  if (!/^\d+$/.test(value.trim()) || Number(value) < min || Number(value) > max) throw new Error(`${label}须为 ${min} 到 ${max.toLocaleString("en-US")} 的整数。`);
  return Number(value);
};
const list = (value: unknown): Row[] => Array.isArray(value) ? value as Row[] : [];
/** One line per tier: product id, name, opening points, daily points, unlimited FREE (是/否). */
export const tierLines = (tiers: unknown) => list(tiers).map(tier => [str(tier.id), str(tier.name), str(tier.opening), str(tier.daily), tier.unlimited === true ? yes : no].join(",")).join("\n");
export function parseTiers(text: string) {
  return text.split("\n").map(line => line.trim()).filter(Boolean).map(line => {
    const [id, name, opening, daily, unlimited, ...rest] = line.split(/[,，]/).map(part => part.trim());
    if (!id || !name || rest.length || ![yes, no].includes(unlimited ?? "")) throw new Error(`会员档位格式为“商品编号,名称,开通赠电,每日电量,不限次（是/否）”：${line}`);
    return { id, name, opening: whole(opening ?? "", `${name}的开通赠电`), daily: whole(daily ?? "", `${name}的每日电量`), unlimited: unlimited === yes };
  });
}
/** The benefit policy as a publication form. Points are whole numbers; the server keeps every version. */
export function benefitsForm(policy: Row): FormSpec {
  const rewards = (policy.rewards ?? {}) as Row, limits = (rewards.limits ?? {}) as Row, general = (limits.timed_general ?? {}) as Row;
  const timed = (limits.timed ?? { limit: 9999, overflow: "partial" }) as Row;
  const active = policy.daily_plan === true;
  return {
    title: "发布权益策略",
    description: "每次发布生成新的版本，历史版本保留。启用每日权益后不能关闭：普通用户每日有 FREE 次数，签到发限时通用电量，到期为次日北京时间 04:00。",
    method: "POST", path: "product/benefits", statusPath: "product/benefits", requireChange: true, conflictRequiresRefresh: true,
    fields: [
      { ...field("daily_plan", "启用每日权益", "checkbox"), disabled: active },
      field("free_rounds", "普通用户每日 FREE 次数", "text", undefined, true),
      field("opening", "普通用户注册赠电（点）", "text", undefined, true),
      field("daily", "普通用户每日签到电量（点）", "text", undefined, true),
      field("limit", "限时通用电量持有上限（点）", "text", undefined, true),
      field("overflow", "超过持有上限时", "select", [["partial", "只发放剩余额度"], ["reject", "整笔拒绝"]]),
      { ...field("tiers", "会员档位（每行：商品编号,名称,开通赠电,每日电量,不限次 是/否）", "textarea"), placeholder: "例如：vip-month,月卡,100,50,是" },
    ],
    initial: {
      daily_plan: String(active), free_rounds: str(policy.free_rounds ?? 20), opening: str(policy.opening ?? 0), daily: str(policy.daily ?? 20),
      limit: str(general.limit ?? 9999), overflow: str(general.overflow ?? "partial"), tiers: tierLines(policy.tiers),
    },
    body: v => {
      const tiers = parseTiers(v.tiers);
      const sources: Record<string, { bucket: string }> = { registration: { bucket: "general" }, checkin: { bucket: "timed_general" } };
      for (const tier of tiers) { sources[`${tier.id}:opening`] = { bucket: "general" }; sources[`${tier.id}:daily`] = { bucket: "timed_general" }; }
      const cap = whole(v.limit, "持有上限", 1);
      return {
        expected_revision: Number(policy.revision ?? 0), daily_plan: v.daily_plan === "true", free_rounds: whole(v.free_rounds, "每日 FREE 次数", 1, 9999),
        opening: whole(v.opening, "注册赠电"), daily: whole(v.daily, "每日签到电量"), tiers,
        rewards: { sources, limits: { timed: { limit: Number(timed.limit ?? 9999), overflow: str(timed.overflow || "partial") }, timed_general: { limit: cap, overflow: v.overflow } } },
      };
    },
  };
}
