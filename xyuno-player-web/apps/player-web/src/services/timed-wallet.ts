import { onBeforeUnmount, onMounted, watch } from 'vue';

type TimedBucket='timed'|'timed_general';
type TimedLimit={limit:number;overflow:'partial'|'reject'};
export type RewardSource={bucket:'general'|'free'|TimedBucket|'auto';duration_hours?:number};
/** Native wallet point units; independent from the legacy commerce micro-unit adapter. */
export type TimedRewardStatus = {
 as_of:string;available:string;reserved:string;next_expiry:string|null;
 general?:Omit<TimedRewardStatus,'general'|'as_of'|'rewards'>;
 policy:null|(TimedLimit & {revision:number;duration_hours?:number;expiry_start:'event'|'grant'});
 rewards?:{sources:Partial<Record<'registration'|'checkin'|'daily_chat',RewardSource>>;limits:Record<TimedBucket,TimedLimit>};
};

export const rewardLimit=(status:TimedRewardStatus|undefined,bucket:TimedBucket)=>
 status?.rewards?.limits?.[bucket] ?? (bucket==='timed'?status?.policy:status?.general?.policy);

export function rewardTerms(source?:Partial<RewardSource>) {
 const bucket=source?.bucket;
 if (!bucket) return '';
 if (bucket==='general') return '永久通用';
 if (bucket==='free') return '永久免费';
 if (bucket==='auto') return '按领取时的规则发放';
 return bucket==='timed_general'?'限时通用':'限时免费';
}

export type TimedWallet = {
  as_of: string;
  available: string;
  next_expiry: { available: string; expires_at: string };
};

export type TimedBalances = {timed?:TimedWallet;timed_general?:TimedWallet};

export function useTimedWalletRefresh(read: () => TimedBalances | undefined, reload: () => Promise<void>, enabled = () => true) {
  let timer: number | undefined;
  let checking = false;

  function cancel() {
    window.clearTimeout(timer);
    timer = undefined;
  }

  async function refresh() {
    if (checking || !enabled() || document.visibilityState !== 'visible') return;
    cancel();
    checking = true;
    try {
      await reload();
    } finally {
      checking = false;
    }
  }

  function schedule(balances: TimedBalances | undefined) {
    cancel();
    const delay = Math.min(...[balances?.timed,balances?.timed_general].flatMap(timed=>
      timed ? [Date.parse(timed.next_expiry.expires_at) - Date.parse(timed.as_of)] : []));
    if (!Number.isFinite(delay)) return;
    // Compare timestamps from the same server read. The device clock supplies no expiry date.
    timer = window.setTimeout(() => void refresh(), Math.max(250, Math.min(delay, 2_147_483_647)));
  }

  watch(read, schedule);
  onMounted(() => {
    schedule(read());
    document.addEventListener('visibilitychange', refresh);
  });
  onBeforeUnmount(() => {
    cancel();
    document.removeEventListener('visibilitychange', refresh);
  });
}
