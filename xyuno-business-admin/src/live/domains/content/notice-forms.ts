import { str, type Row } from "../../infra/api";
import { field, storedDate, type FormSpec } from "../../shared/forms/model";
export const rewardNames: Record<string, string> = { none: "无奖励", general: "永久通用电量", timed_general: "限时通用电量", membership: "会员" };
export const statusNames: Record<string, string> = { sent: "已发送", pending: "待审批", approved: "已批准并发送", rejected: "已驳回" };
const whole = (value: string, label: string, min: number, max: number) => {
  if (!/^\d+$/.test(value.trim()) || Number(value) < min || Number(value) > max) throw new Error(`${label}须为 ${min.toLocaleString("en-US")} 到 ${max.toLocaleString("en-US")} 的整数。`);
  return Number(value);
};
/** Account UIDs, one per line or separated by commas or spaces; duplicates are one. */
export function parseAccounts(text: string) {
  const ids = [...new Set(text.split(/[\s,，、]+/).map(part => part.trim()).filter(Boolean))];
  if (!ids.length) throw new Error("请填写至少一个账号 UID。");
  if (ids.length > 500) throw new Error("一次最多指定 500 个账号。");
  if (ids.some(id => id.length > 160)) throw new Error("账号 UID 过长。");
  return ids;
}
export interface NoticePage { tenant_id: string; total: number; tiers: Row[]; timed_limit: number }
/**
 * The send form. The head count sent as `expected` is the one the page showed (or the accounts typed in): if the audience has changed
 * by the time it is sent, the server refuses and nothing goes out. A reward only goes out after a work order approves it.
 */
export function noticeForm(page: NoticePage): FormSpec {
  const tiers = page.tiers.map((tier): [string, string] => [str(tier.id), str(tier.name)]);
  const rewarded = (v: Record<string, string>) => v.reward !== "none";
  return {
    title: "发送系统通知",
    description: `发送给租户 ${page.tenant_id} 的正常账号。无奖励的通知立即发送；带奖励的通知先提交审批，批准后才发送，收件人在截止前领取。`,
    method: "POST", path: "product/notices", statusPath: "product/notices", confirm: true, conflictRequiresRefresh: true, submitLabel: "发送",
    fields: [
      field("title", "标题（80 字内）", "text", undefined, true),
      field("text", "正文（1500 字内）", "textarea", undefined, true),
      field("audience", "收件人", "select", [["all", `全部正常账号（${page.total} 个）`], ["ids", "指定账号"]]),
      { ...field("ids", "账号 UID（每行一个，最多 500 个）", "textarea"), visible: v => v.audience === "ids" },
      field("reward", "奖励", "select", Object.entries(rewardNames)),
      { ...field("points", "电量（点）", "text"), visible: v => v.reward === "general" || v.reward === "timed_general" },
      { ...field("sku", "会员档位", "select", tiers), visible: v => v.reward === "membership" },
      { ...field("days", "会员天数", "text"), visible: v => v.reward === "membership" },
      { ...field("deadline", "领取截止时间", "datetime-local"), visible: rewarded },
    ],
    initial: { title: "", text: "", audience: "all", ids: "", reward: "none", points: "", sku: tiers[0]?.[0] ?? "", days: "30", deadline: "" },
    body: v => {
      const title = v.title.trim(), text = v.text.trim();
      if (!title || title.length > 80) throw new Error("标题应为 1 至 80 字。");
      if (!text || text.length > 1500) throw new Error("正文应为 1 至 1500 字。");
      const ids = v.audience === "ids" ? parseAccounts(v.ids) : [];
      if (v.audience === "all" && page.total < 1) throw new Error("当前租户没有可发送的正常账号。");
      const body: Row = { tenant_id: page.tenant_id, title, text, all: v.audience === "all", ids, expected: v.audience === "all" ? page.total : ids.length, reward: v.reward };
      if (v.reward === "general" || v.reward === "timed_general") {
        body.points = whole(v.points, "电量", 1, 1_000_000);
        if (v.reward === "timed_general" && (body.points as number) > page.timed_limit) throw new Error(`限时通用电量不能超过持有上限 ${page.timed_limit} 点。`);
      }
      if (v.reward === "membership") {
        if (!v.sku) throw new Error("请先在「权益」页发布会员档位。");
        body.sku = v.sku;
        body.days = whole(v.days, "会员天数", 1, 3660);
      }
      if (rewarded(v) && v.deadline) {
        const at = new Date(v.deadline);
        if (!(+at > Date.now())) throw new Error("领取截止时间须晚于当前时间。");
        body.deadline = storedDate(v.deadline, undefined);
      }
      return body;
    },
  };
}
