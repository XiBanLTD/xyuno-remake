<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { CreditCard } from '@lucide/vue';
import { app, navigate } from '../../../../packages/web-shared/src/store';
import { productRequest } from '../../../../packages/web-shared/src/services/product';
import { rewardTerms, type RewardSource } from '../services/timed-wallet';

const props = defineProps<{ compact?: boolean; onSettled: (owner: string) => void }>();
type Receipt = { granted_points?:number|string; granted_timed_points?:number|string; granted_timed_general_points?:number|string; timed_balance_limit?:boolean; grant_id: string; points: number|string; business_day: string };
type Day = { business_day: string; checked_at: string; claimed_points?:number|string; claimed_timed_points?:number|string; timed_points?:number|string;
  claimed_timed_general_points?:number|string; timed_general_points?:number|string; orders?:({order_id:string;points:number}&Partial<RewardSource>)[]; receipts?:Receipt[] } & (
  | { status: 'eligible'; plan: { sku: string; revision: number }; points: number|string }
  | { status: 'claimed'; receipt: Receipt }
  | { status: 'ineligible' }
);
const path = '/points/membership-daily-claims';
const day = ref<Day>();
const rewardOrders=computed(()=>day.value?.status==='eligible' && day.value.orders?.every(row=>row.bucket && row.points)
  ?day.value.orders:[]);
const unavailableState = ref(false);
const loading = ref(false), saving = ref(false), error = ref(''), notice = ref('');
const owner = app.key;
let mounted = true, timer: ReturnType<typeof setTimeout> | undefined;
const current = () => mounted && owner === app.key;
const code = (cause: unknown) => cause && typeof cause === 'object' && 'code' in cause && cause.code;
const unavailable = (cause: unknown) => code(cause) === 'not_found' ||
  (cause instanceof Error && cause.message === 'APP_ROUTE_UNAVAILABLE');
const description = computed(() => {
  if (loading.value) return '正在核对今日资格…';
  if (error.value && day.value) return '领取结果未确认，请核对状态';
  if (!day.value) return unavailableState.value ? '今日领取信息 —' : '领取资格暂时无法读取';
  return {
    eligible: '今日奖励可领取',
    claimed: '今天已领，明天再来',
    ineligible: '今日无可领取奖励，可查看月卡权益',
  }[day.value.status];
});
const amount = computed(() => {
  if (day.value?.status === 'eligible') return '+' + day.value.points;
  if (day.value?.status === 'claimed') return '+' + (day.value.claimed_points ?? day.value.receipt.points);
  return '—';
});

function scheduleRefresh(state: Day) {
  // Calculate the delay from the server's read time so a device clock offset
  // does not turn the account's business day over early.
  const reset = Date.parse(state.business_day + 'T04:00:00+08:00') + 86_400_000;
  timer = setTimeout(() => { void refresh(); }, Math.max(250, reset - Date.parse(state.checked_at) + 250));
}

async function refresh() {
  if (!current() || loading.value || saving.value) return;
  clearTimeout(timer);
  loading.value = true;
  error.value = '';
  unavailableState.value = false;
  try {
    const state: Day = await productRequest(path);
    if (!current()) return;
    if (day.value?.business_day !== state.business_day) notice.value = '';
    day.value = state;
    scheduleRefresh(state);
  } catch (cause) {
    if (!current()) return;
    day.value = undefined;
    unavailableState.value = unavailable(cause);
    if (!unavailableState.value) error.value = '会员奖励暂时无法读取，请重试。';
  } finally {
    if (current()) loading.value = false;
  }
}

async function claim() {
  const state = day.value;
  if (!current() || loading.value || saving.value || state?.status !== 'eligible') return;
  saving.value = true;
  error.value = '';
  notice.value = '';
  let refreshStatus = false;
  let eligibilityChanged = false;
  try {
    const request = state.orders?.length
      ? {business_day:state.business_day,order_ids:state.orders.map(order=>order.order_id)}
      : {business_day:state.business_day,...state.plan};
    const receipt: Receipt = await productRequest(path, 'POST', request);
    if (app.key === owner) props.onSettled(owner);
    if (!current()) return;
    day.value = { business_day: state.business_day, checked_at: state.checked_at, status: 'claimed', receipt };
    notice.value = String(receipt.granted_points) === '0' ? '领取结果已核对，今天已领的份额不会重复发放。' : '+' + (receipt.granted_points ?? receipt.points) + ' 电量已到账';
    if (Number(receipt.granted_timed_points)>0) notice.value+='，含 '+receipt.granted_timed_points+' 限时免费电量';
    if (Number(receipt.granted_timed_general_points)>0) notice.value+='，含 '+receipt.granted_timed_general_points+' 限时通用电量';
    if (receipt.timed_balance_limit) notice.value+='。部分月卡受限时电量上限影响，请先使用部分电量，今天可再领取。';
    refreshStatus = true;
  } catch (cause) {
    if (!current()) return;
    const failure = code(cause);
    eligibilityChanged = failure === 'membership_daily_plan_changed' || failure === 'membership_daily_ineligible';
    if (failure === 'membership_daily_day_changed' || eligibilityChanged || unavailable(cause)) refreshStatus = true;
    else if(failure==='timed_free_unavailable') error.value='当前没有可使用限时免费电量的模型，请稍后再领取。';
    else error.value = failure==='timed_balance_limit' ? '限时电量将超过持有上限，请先使用部分电量再领取。' : '暂时无法确认领取结果，请重试。';
  } finally {
    if (current()) saving.value = false;
  }
  if (refreshStatus && current()) {
    await refresh();
    if (!current() || !day.value) return;
    if (day.value.business_day !== state.business_day) notice.value = '已进入新一天，请核对今日奖励。';
    else if (eligibilityChanged) notice.value = '会员资格已更新，请核对今日奖励。';
  }
}

function foreground() {
  if (document.visibilityState === 'visible') void refresh();
}
onMounted(() => {
  void refresh();
  document.addEventListener('visibilitychange', foreground);
});
onBeforeUnmount(() => {
  mounted = false;
  clearTimeout(timer);
  document.removeEventListener('visibilitychange', foreground);
});
</script>

<template>
  <div class="commerce-reward-row commerce-reward-membership" :class="{ 'reward-detail-row': compact }">
    <span v-if="compact" class="reward-detail-icon" aria-hidden="true"><CreditCard :size="20" /></span>
    <div>
      <h4>{{ compact || day ? '会员每日领取' : '月卡与会员权益' }}</h4>
      <p v-if="compact" class="muted">{{ description }}</p>
      <p v-else-if="day?.status === 'eligible'">+{{ day.points }} 电量</p>
      <p v-else-if="day?.status === 'claimed'">+{{ day.receipt.points }} 电量</p>
      <p v-else-if="day?.status === 'ineligible'" class="muted">今日不可领取</p>
      <template v-if="rewardOrders.length">
        <p v-for="row in rewardOrders" :key="row.order_id" class="muted">{{ row.points }} 电量 · {{ rewardTerms(row) }}</p>
      </template>
      <template v-else-if="day?.status === 'eligible'">
        <p v-if="Number(day.timed_points)>0" class="muted">含 {{ day.timed_points }} 限时免费电量</p>
        <p v-if="Number(day.timed_general_points)>0" class="muted">含 {{ day.timed_general_points }} 限时通用电量</p>
      </template>
      <p v-if="Number(day?.claimed_timed_points)>0" class="muted">已领 {{ day?.claimed_timed_points }} 限时免费电量</p>
      <p v-if="Number(day?.claimed_timed_general_points)>0" class="muted">已领 {{ day?.claimed_timed_general_points }} 限时通用电量</p>
    </div>
    <span v-if="compact" class="reward-detail-amount">{{ amount }}</span>
    <template v-if="day?.status === 'eligible' && (!compact || !error)">
      <button type="button" class="button primary" :disabled="saving || loading" @click="claim">
        {{ saving ? '领取中…' : '领取' }}
      </button>
    </template>
    <template v-else-if="!compact && day?.status === 'claimed'">
      <button type="button" class="button quiet" disabled>已领取</button>
    </template>
    <template v-else>
      <button type="button" class="button quiet" @click="navigate({ page: 'charging', tab: 'membership' })">去看看</button>
    </template>
  </div>
  <p v-if="notice" role="status">{{ notice }}</p>
  <p v-if="error" role="alert">{{ error }} <button type="button" class="button quiet" :disabled="loading || saving" @click="refresh">核对状态</button></p>
</template>
