// Design reference for unavailable benefits. Checkout and entitlements use only the live offer.
const plans = {
  '随身充 VIP': {
    comparisonAmountMinor:3000, title: '随身充', subtitle: '每天都能来一趟，不用算着花',
  },
  '闪电充 VIP': {
    comparisonAmountMinor:6800, title: '闪电充', subtitle: '天天聊不心疼，长文也敢开',
  },
  '超级核电站 VIP': {
    comparisonAmountMinor:29800, title: '超级核电站', subtitle: '把故事一口气走完，中间不停',
  },
} as const;

const planNames = ['随身充 VIP', '闪电充 VIP', '超级核电站 VIP'] as const;
type PrototypeName = typeof planNames[number];
export function membershipPrototype(name: string) {
  return Object.hasOwn(plans,name) ? plans[name as PrototypeName] : undefined;
}

type BenefitRow = {
  label: string;
  free: string;
  values: readonly [string,string,string];
};

const benefit = (label:string, free:string, values:BenefitRow['values']):BenefitRow => ({label,free,values});
export const membershipPrototypeBenefits = [
  benefit('立即到账','—',['—','—','—']),
  benefit('每日领取','—',['—','—','—']),
  benefit('每月合计','—',['—','—','—']),
  benefit('折合每元','—',['—','—','—']),
  benefit('存档位','20 个',['20 个','20 个','20 个']),
  benefit('普通文字聊天','按原权限',['按原权限','按原权限','按原权限']),
];

export function membershipPrototypeValue(row:BenefitRow, offerName:string) {
  return row.values[planNames.findIndex(name=>name===offerName)] ?? '—';
}
