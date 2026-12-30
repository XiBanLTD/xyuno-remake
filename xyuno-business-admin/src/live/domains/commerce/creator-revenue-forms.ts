import { str, type Row } from "../../infra/api";
import { field, type FormSpec } from "../../shared/forms/model";
const path = "product/creator-revenue";
const MICROS = 1_000_000n;
/** Micro-credits (text) as points: whole points grouped, up to six decimals, no trailing zeros. */
export function pointsText(micros: unknown) {
  const text = str(micros);
  if (!/^\d+$/.test(text)) return "—";
  const value = BigInt(text), whole = value / MICROS, fraction = (value % MICROS).toString().padStart(6, "0").replace(/0+$/, "");
  return whole.toLocaleString("en-US") + (fraction ? "." + fraction : "");
}
/** Points typed by the operator as micro-credits: a non-negative number with at most six decimals. */
export function toMicros(value: string, label: string) {
  const text = value.trim();
  if (!/^\d{1,18}(\.\d{1,6})?$/.test(text)) throw new Error(`${label}须为不超过六位小数的非负数。`);
  const [whole, fraction = ""] = text.split(".");
  return (BigInt(whole) * MICROS + BigInt(fraction.padEnd(6, "0"))).toString();
}
const decimal = (value: string, label: string, max: number) => {
  const text = value.trim();
  if (!/^\d{1,4}(\.\d{1,6})?$/.test(text) || Number(text) > max) throw new Error(`${label}须为 0 到 ${max} 之间、最多六位小数的数。`);
  return text;
};
const whole = (value: string, label: string) => {
  if (!/^\d+$/.test(value.trim()) || Number(value) < 1 || Number(value) > 9999) throw new Error(`${label}须为 1 到 9999 的整数。`);
  return Number(value);
};
/**
 * The next rule version, as a form. It replaces the version on screen and takes effect tomorrow (Beijing time); the server refuses it if
 * someone published in between. The share of a reader's spending that goes to an author is rate × factor, and it must stay below 100%.
 */
export function ruleForm(latest: Row): FormSpec {
  return {
    title: "发布分成规则",
    description: "新版本从次日北京时间 0 点起生效，已结算的日子不受影响。开启后，读者在他人作品上实际扣除的永久通用电量按比例折算为电池包，次日到结算时间自动入账。",
    method: "POST", path, statusPath: path, requireChange: true, conflictRequiresRefresh: true, confirm: true, submitLabel: "发布",
    fields: [
      field("enabled", "启用创作者分成", "select", [["true", "启用"], ["false", "暂停"]]),
      field("rate", "创作者分成比例（%）", "text", undefined, true),
      field("factor", "电池包系数", "text", undefined, true),
      field("cost", "单位电量成本（元，只用于估值）", "text", undefined, true),
      field("exchange", "兑换参数", "text", undefined, true),
      field("minimum", "最低提取数量", "text", undefined, true),
      field("settle_time", "每日结算时间（次日，北京时间 HH:MM）", "text", undefined, true),
    ],
    initial: { enabled: String(latest.enabled === true), rate: str(latest.rate), factor: str(latest.factor), cost: str(latest.cost), exchange: str(latest.exchange), minimum: str(latest.minimum), settle_time: str(latest.settle_time) },
    body: v => {
      const rate = decimal(v.rate, "分成比例", 100), factor = decimal(v.factor, "电池包系数", 100), cost = decimal(v.cost, "单位电量成本", 9999);
      const exchange = whole(v.exchange, "兑换参数"), minimum = whole(v.minimum, "最低提取数量");
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v.settle_time.trim())) throw new Error("结算时间格式为 HH:MM。");
      if (Number(rate) * Number(factor) * exchange >= 100) throw new Error("分成比例 × 电池包系数 × 兑换参数必须小于 100。");
      return { action: "rules", version: Number(latest.version), enabled: v.enabled === "true", rate, cost, factor, exchange, minimum, settle_time: v.settle_time.trim() };
    },
  };
}
const tenantField = (tenants: Row[], tenant: string) => tenants.length
  ? field("tenant_id", "审批工单所属租户", "select", tenants.map((item): [string, string] => [str(item.id), `${str(item.id)}（${str(item.total)} 个账号）`]))
  : { ...field("tenant_id", "审批工单所属租户", "text"), disabled: true };
/** Settle a whole day again: late charges are added, nothing already paid is paid twice. It is a request; a work order approves it. */
export function retryForm(page: Row): FormSpec {
  const tenants = Array.isArray(page.tenants) ? page.tenants as Row[] : [], tenant = str(page.tenant_id) || str(tenants[0]?.id);
  return {
    title: "申请补结",
    description: "重新计算该日所有作者的分成，迟到的流水会补发差额，已发放的部分不会重复发放。申请提交后进入「创作者结算」工单，批准后才会执行。",
    method: "POST", path, statusPath: path, confirm: true, conflictRequiresRefresh: true, submitLabel: "提交申请",
    fields: [field("day", "结算日期（北京时间 YYYY-MM-DD）", "text", undefined, true), tenantField(tenants, tenant), field("reason", "原因（300 字内，选填）", "textarea")],
    initial: { day: str(page.day), tenant_id: tenant, reason: "" },
    body: v => {
      if (!/^\d{4}-\d\d-\d\d$/.test(v.day.trim())) throw new Error("结算日期格式为 YYYY-MM-DD。");
      if (v.reason.length > 300) throw new Error("原因不超过 300 字。");
      return { action: "retry", tenant_id: v.tenant_id, day: v.day.trim(), reason: v.reason.trim() };
    },
  };
}
/** Lower or raise what is reversed on one work's day. `previous` is what is on screen: if it has changed, the server refuses and nothing moves. */
export function reverseForm(page: Row, item: Row): FormSpec {
  const micros = str(item.micros), previous = str(item.reversed);
  return {
    title: "申请冲正",
    description: `作品「${str(item.title)}」（作者 ${str(item.author_id)}）在 ${str(page.day)} 的核销为 ${pointsText(micros)} 点，已冲正 ${pointsText(previous)} 点。冲正额是这一天该作品累计扣减的核销电量，改后按差额调整作者当日电池包。申请提交后进入「创作者结算」工单，批准后才会执行。`,
    method: "POST", path, statusPath: path, requireChange: true, confirm: true, conflictRequiresRefresh: true, submitLabel: "提交申请",
    fields: [field("target", "冲正后的累计额（点）", "text", undefined, true), field("reason", "原因（300 字内）", "textarea", undefined, true)],
    initial: { target: pointsText(previous).replaceAll(",", ""), reason: "" },
    body: v => {
      const target = toMicros(v.target, "冲正额"), reason = v.reason.trim();
      if (BigInt(target) > BigInt(micros)) throw new Error(`冲正额不能超过核销额 ${pointsText(micros)} 点。`);
      if (target === previous) throw new Error("冲正额没有变化。");
      if (!reason || reason.length > 300) throw new Error("请填写 1 至 300 字的原因。");
      return { action: "reverse", tenant_id: str(item.tenant_id), day: str(page.day), author: str(item.author_id), publication: str(item.publication_id), previous, target, reason };
    },
  };
}
