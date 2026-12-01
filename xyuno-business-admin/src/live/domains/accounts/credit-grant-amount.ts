import { decimalUnits } from "../../infra/api";

export const maxMicrocredits = 9_000_000_000_000_000;
export function grantMicrocredits(amount: string) {
  if (amount.length > 32 || !/^\d+(?:\.\d{1,6})?$/.test(amount)) throw new Error("请输入正数积分，最多六位小数。");
  const micro = decimalUnits(amount);
  if (micro < 1 || micro > maxMicrocredits) throw new Error("积分须大于零，且不超过 90 亿。");
  return micro;
}
