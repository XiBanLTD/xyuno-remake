import {z} from 'zod';
export const walletAmountUnit='electricity' as const;
export const walletAmountVersion='2' as const;
const scale=1000000n;
const limit=9223372036854775807999999n;
const minimum=-9223372036854775808000000n;
export function walletAmountMicros(value:string):bigint{
 if(value.length>27||!/^-?(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(value))throw new Error('Invalid electricity amount');
 const negative=value.startsWith('-'),[whole,fraction='']=(negative?value.slice(1):value).split('.');
 const amount=BigInt(whole)*scale+BigInt(fraction.padEnd(6,'0'));
 if((negative?-amount:amount)<minimum||(!negative&&amount>limit))throw new Error('Electricity amount outside supported range');
 return negative?-amount:amount;
}
export function walletAmountDecimal(micros:bigint):string{
 if(micros>limit||micros<minimum)throw new Error('Electricity amount outside supported range');
 const amount=micros<0n?-micros:micros;
 const fraction=(amount%scale).toString().padStart(6,'0').replace(/0+$/,'');
 return (micros<0n?'-':'')+(amount/scale).toString()+(fraction?'.'+fraction:'');
}
export function walletAmount(value:string|number):string{
 if(typeof value==='number'&&!Number.isSafeInteger(value))throw new Error('Use decimal strings for exact electricity amounts');
 return walletAmountDecimal(walletAmountMicros(String(value)));
}
export function formatWalletAmount(value:string|number,locale='zh-CN'):string{
 const micros=walletAmountMicros(walletAmount(value)),amount=micros<0n?-micros:micros;
 const fraction=(amount%scale).toString().padStart(6,'0').replace(/0+$/,'');
 return (micros<0n?'-':'')+(amount/scale).toLocaleString(locale)+(fraction?'.'+fraction:'');
}
export const walletAmountSchema=z.string().max(27).refine(value=>{try{walletAmountMicros(value);return true;}catch{return false;}},{message:'Exact electricity decimal string required'});
export const nonnegativeWalletAmountSchema=walletAmountSchema.refine(value=>walletAmountMicros(value)>=0n);
export const rechargeShortfallCap=z.union([z.int().min(0).max(2147483647),nonnegativeWalletAmountSchema.refine(value=>walletAmountMicros(value)<=2147483647n*scale)]);

export function walletAmountInput(value:string|number):string|number{
 const amount=walletAmount(value),micros=walletAmountMicros(amount);
 if(micros%scale===0n&&micros/scale<=BigInt(Number.MAX_SAFE_INTEGER)&&micros/scale>=BigInt(Number.MIN_SAFE_INTEGER))return Number(micros/scale);
 return amount;
}

export const turnCardId = z.uuid().transform(value=>value.toLowerCase());
const membershipRewardAsset=z.strictObject({
  bucket:z.enum(['general','free','timed','timed_general']).optional(),
  duration_hours:z.int().positive().optional(),
  points:z.int().min(0).max(1_000_000),
  asset:z.literal('reward'),scope:z.literal('wallet_reward'),
  expiry_days:z.int().min(1).max(3660).nullable(),
  refund:z.enum(['keep','recover_available']),
});
export const membershipRewardPolicy=z.strictObject({
  version:z.literal(1),
  opening:membershipRewardAsset,daily:membershipRewardAsset,
  renewal:z.enum(['each_payment','first_activation']),
  daily_limit:z.int().min(1).max(3661).nullable(),
});
export type MembershipRewardPolicy=z.infer<typeof membershipRewardPolicy>;
