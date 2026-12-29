import { decimal, decimalUnits, str, type Row } from "../../infra/api";
import { field, type FormSpec } from "../../shared/forms/model";
export const purposeNames: Record<string, string> = { turn: "正常聊天", replace: "修改后发送", candidate: "重新生成", rewrite: "AI 改写", summary: "滚动摘要", short: "短期记忆", long: "长期记忆", regenerate: "手动重新生成记忆" };
const yes = "是", no = "否";
const trim = (value: string) => value.replace(/\.?0+$/, "") || "0";
const points = (micros: unknown) => trim(decimal(micros));
const list = (value: unknown): Row[] => Array.isArray(value) ? value as Row[] : [];
/** One line per rule: purpose, model, general price, free price (points), whether free credit may pay (是/否). */
export const ruleLines = (rules: unknown) => list(rules).map(rule => [str(rule.purpose), str(rule.model), points(rule.price), points(rule.free_price), rule.allow_free === true ? yes : no].join(",")).join("\n");
export function parseRules(text: string) {
  return text.split("\n").map(line => line.trim()).filter(Boolean).map(line => {
    const [purpose, model, price, free, allow, ...rest] = line.split(/[,，]/).map(part => part.trim());
    if (!purpose || !model || rest.length || ![yes, no].includes(allow ?? "") || !(purpose in purposeNames))
      throw new Error(`用途价格格式为“用途,模型,通用单价,免费单价,允许免费（是/否）”，用途为 ${Object.keys(purposeNames).join("、")}：${line}`);
    return { purpose, model, price: decimalUnits(price ?? ""), free_price: decimalUnits(free ?? ""), allow_free: allow === yes };
  });
}
const interval = (value: string, label: string) => {
  if (!/^\d+$/.test(value) || Number(value) < 5 || Number(value) > 20) throw new Error(`${label}须为 5 至 20 轮的整数。`);
  return Number(value);
};
/** Purpose prices as a publication form. Prices are points with up to six decimals; the free rate pays first when allowed. */
export function purposePriceForm(policy: Row): FormSpec {
  const short = ((policy.settings ?? {}) as Row).short_memory as Row | undefined;
  return {
    title: "发布用途价格",
    description: "每个回合按报价冻结当时的版本结算，发布不影响已建单的回合。免费模型固定为 0。允许免费时，通用与免费单价都须大于 0，免费电量先抵扣。",
    method: "POST", path: "product/purpose-prices", statusPath: "product/purpose-prices", requireChange: true, conflictRequiresRefresh: true,
    fields: [
      { ...field("rules", "用途价格（每行：用途,模型,通用单价,免费单价,允许免费 是/否）", "textarea", undefined, true), placeholder: "例如：turn,deepseek-flash,2,1,是" },
      field("charge_below", "短期记忆收费线（轮）", "text", undefined, true),
      field("default_interval", "短期记忆默认周期（轮）", "text", undefined, true),
    ],
    initial: { rules: ruleLines(policy.rules), charge_below: str(short?.charge_below ?? 15), default_interval: str(short?.default_interval ?? 15) },
    body: v => ({
      expected_revision: Number(policy.revision ?? 0), rules: parseRules(v.rules),
      settings: { short_memory: { charge_below: interval(v.charge_below, "收费线"), default_interval: interval(v.default_interval, "默认周期") } },
    }),
  };
}
