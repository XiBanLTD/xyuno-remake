// v1 的沙箱钱包：单一余额（微积分，1 积分 = 1000000），签到与账本。V4 的四类电量余额、积分中心（/points、/wallet）在 v1 没有。
export const POINT_UNITS = 1_000_000;
export const points = (value: unknown) =>
  (Number(value || 0) / POINT_UNITS).toLocaleString('zh-CN', { maximumFractionDigits: 6 });
/** v1 账本的 reason 是英文代号，玩家端显示中文。 */
const reasons: Record<string, string> = {
  sandbox_topup: '沙箱充值',
  sandbox_topup_refund: '沙箱充值退款',
  sandbox_purchase: '沙箱购买',
  sandbox_purchase_refund: '沙箱购买退款',
  daily_checkin: '每日签到',
  cdk_redeem: '兑换码',
  sandbox_withdrawal_request: '沙箱提现申请',
  sandbox_withdrawal_rejected: '沙箱提现退回',
};
export const ledgerReason = (reason: unknown) => reasons[String(reason)] ?? '';
/** v1 以北京时间自然日签到；日期只用于展示，服务端按自己的日期记账，同一天重复签到返回原记录。 */
const shanghai = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
export const shanghaiDay = (now = new Date()) => shanghai.format(now);
type Checkin = { day: string; amount: string | number };
/** 签到记录的 day 是 ISO 时间（当天零点 UTC），取日期部分。 */
export const checkinDay = (row: Checkin) => String(row.day).slice(0, 10);
export const signedToday = (items: Checkin[], now = new Date()) => items.some(row => checkinDay(row) === shanghaiDay(now));
