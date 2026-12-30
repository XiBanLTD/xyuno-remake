<script setup lang="ts">
import { playerPlatform } from '../../../../packages/web-shared/src/services/player-platform';
import {formatWalletAmount,walletAmountDecimal} from '../services/commerce-contract';
import { pointPackDisplayName } from '../services/point-display';
import {computed,onBeforeUnmount,ref,watch} from 'vue';
import {app,navigate,replaceRoute} from '../../../../packages/web-shared/src/store';
import {Clock,Gift,Zap} from '@lucide/vue';
import '../styles/commerce.css';
import {paymentNames,type PaymentChannel} from '../services/payment';
import {productRequest} from '../../../../packages/web-shared/src/services/product';
import {showLegacyProfileEntries} from '../services/profile-release';
import {merchantPayments,routeAvailable} from '../../../../packages/web-shared/src/v1023';
import {operationError} from '../../../../packages/web-shared/src/services/error-feedback';
import {availableMakeupDates,useCheckinRefresh,type CheckinState} from '../services/checkin';
import {rewardLimit,rewardTerms,useTimedWalletRefresh,type TimedBalances,type TimedRewardStatus} from '../services/timed-wallet';
import CommerceSheet from './CommerceSheet.vue';
import MembershipDailyReward from './MembershipDailyReward.vue';
import DailyTasks from './DailyTasks.vue';
import WalletLegacyHistory from './WalletLegacyHistory.vue';
import WalletConsumption from './WalletConsumption.vue';
import WalletLedger from './WalletLedger.vue';
import TimedWalletBalance from './TimedWalletBalance.vue';
import WalletTurnCards from './WalletTurnCards.vue';
const props=defineProps<{embedded?:boolean}>();
const rewardOpen=ref(false),ledgerRefresh=ref(0);
watch(() => props.embedded && app.route.page === 'profile' && app.route.tab === 'walletRewards',
  value => { if (value) rewardOpen.value = true; }, { immediate: true });
const wallet=ref<Record<string,unknown>&TimedBalances>(),error=ref(''),loading=ref(false);
const rewardProgress=ref<{business_day:string;claimed:string;target:string}>();
const rewardError=ref('');
const timedPolicy=ref<TimedRewardStatus>();
const timedKinds=computed(()=>([
 {key:'timed',label:'限时免费',policy:null},
 {key:'timed_general',label:'限时通用',policy:rewardLimit(timedPolicy.value,'timed_general')},
] as const).filter(kind=>kind.key==='timed_general' || Number(wallet.value?.timed?.available ?? wallet.value?.timed_available)>0 || Number(wallet.value?.timed_held)>0));
const rewardLoading=ref(false);
const checkinState=ref<CheckinState>();
watch(()=>rewardOpen.value && checkinState.value?.daily_plan,redirect=>{
 if(!redirect)return;
 rewardOpen.value=false;
 replaceRoute({page:'profile',tab:'activity'});
});
const checkinReadFailed=ref(false);
const checkinStatus=computed(()=>{
 if(checkinReadFailed.value)return '签到状态暂时无法读取。';
 const state=checkinState.value;
 if(!state)return '正在读取签到状态…';
 if(state.items.some(row=>row.day===state.business_day))return '今日已签到';
 return checkinReward.value?'今日未签到':'今日暂无签到奖励';
});
const makeupCount=computed(()=>availableMakeupDates(checkinState.value).length);
const checkinReward=computed(()=>{
 const state=checkinState.value;
 if(!state)return undefined;
 const signed=state.items.find(row=>row.day===state.business_day);
 if(signed)return signed.points;
 const policy=state.policy;
 if(!policy)return undefined;
 const days=new Set(state.items.map(row=>row.day));
 const date=new Date(state.business_day+'T00:00:00Z');
 let prior=0;
 while(prior<policy.streak_cap-1){
  date.setUTCDate(date.getUTCDate()-1);
  if(!days.has(date.toISOString().slice(0,10)))break;
  prior++;
 }
 return policy.base_points+policy.step_points*Math.min(state.current_streak??prior,policy.streak_cap-1);
});
type Order={order_id:string;pack_name:string|null;channel:string;status:string;bonus_points:number;amount_minor:number;created_at:string;payment_review_pending?:boolean};
const orders=ref<Order[]>([]),cursor=ref<string|null>(null),orderError=ref(''),notice=ref(''),ordersLoading=ref(false),checking=ref('');
let active=true,sequence=0,walletSequence=0,rewardSequence=0;
const current=(owner:string,request:number)=>active&&owner===app.key&&request===sequence;
const channelName=(channel:string)=>paymentNames[channel as PaymentChannel]??'';
const orderStatus=(order:Order)=>order.status==='refunded'?[channelName(order.channel),'已退款'].filter(Boolean).join(' '):
 order.status==='paid'?'已到账':order.status==='closed'?'已关闭':'待支付';
function closeReward(){
 rewardOpen.value=false;
 if(app.route.page==='profile'&&app.route.tab==='walletRewards')replaceRoute({page:'profile',tab:'wallet'});
}
function openCheckinActivity(){
 closeReward();
 navigate({page:'profile',tab:'activity'});
}
function refreshRewardLedger(owner:string){
 // The wallet outlives its reward sheet. Refresh even if the sheet was dismissed while saving.
 if(!current(owner,sequence))return;
 void loadWallet(owner,sequence);
 void loadRewardProgress(owner,sequence);
 ledgerRefresh.value++;
}
async function loadRewardProgress(owner:string,request:number){
 const read=++rewardSequence;
 const canApply=()=>current(owner,request)&&read===rewardSequence;
 rewardLoading.value=true;
 rewardProgress.value=undefined;
 rewardError.value='';
 try{
  const snapshot=await productRequest('/wallet/sources?view=reward_progress');
  if(!canApply())return;
  if(!snapshot.checkin_state || typeof snapshot.business_day!=='string' || !/^\d+$/.test(snapshot.claimed) || !/^\d+$/.test(snapshot.target))throw new Error('今日奖励进度响应不完整，请重试。');
  rewardProgress.value=snapshot;
  checkinState.value=snapshot.checkin_state;
  checkinReadFailed.value=false;
 }catch(cause){
  if(!canApply())return;
  checkinState.value=undefined;checkinReadFailed.value=true;
  rewardError.value=operationError(cause,'今日奖励进度暂时无法读取，请重试。');
 }
 rewardLoading.value=false;
}
const points=(value:unknown)=>formatWalletAmount(walletAmountDecimal(BigInt(String(value??0))));
const availableTotal=computed(()=>{
 const data=wallet.value;
 return points(BigInt(String(data?.available??0))+BigInt(String(data?.timed_general?.available??data?.timed_general_available??0)));
});
const expiryClock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const nextExpiry=computed(()=>{
 const expiry=wallet.value?.timed_general?.next_expiry;
 if(!expiry || BigInt(expiry.available)<=0n)return;
 return {amount:points(expiry.available),date:expiry.expires_at,label:expiryClock.format(new Date(expiry.expires_at))};
});
async function loadWallet(owner:string,request:number){
 if(!current(owner,request))return;
 // A reward may refresh the wallet while its initial balance is still in flight.
 const read=++walletSequence;
 const canApply=()=>current(owner,request)&&read===walletSequence;
 loading.value=true;error.value='';
 timedPolicy.value=undefined;
 void productRequest('/points/timed-rewards').then(result=>{if(canApply())timedPolicy.value=result;}).catch(()=>{});
 try{const result=await productRequest('/wallet/sources?view=balances');if(canApply())wallet.value=result;}
 catch(cause){if(canApply())error.value=operationError(cause,'钱包暂时无法读取，请重试。');}
 finally{if(canApply())loading.value=false;}
}
async function loadOrders(next?:string){
 const owner=app.key,request=sequence;
 ordersLoading.value=true;orderError.value='';
 try{
  const page=await productRequest('/points/orders?limit=20'+(playerPlatform?'':'&status=paid')+(next?'&cursor='+encodeURIComponent(next):''));
  if(current(owner,request)){
   const items=playerPlatform?page.items:page.items.filter((o:Order)=>o.status==='paid'&&!o.payment_review_pending);
   orders.value=next?[...orders.value,...items]:items;
   cursor.value=page.next_cursor;
  }
 }catch(cause){if(current(owner,request))orderError.value=operationError(cause,'充值记录暂时无法读取，请重试。');}
 finally{if(current(owner,request))ordersLoading.value=false;}
}
function load(){
 const request=++sequence;
 wallet.value=undefined;timedPolicy.value=undefined;orders.value=[];cursor.value=null;checking.value='';notice.value='';
 rewardProgress.value=undefined;rewardLoading.value=false;rewardError.value='';
 checkinState.value=undefined;checkinReadFailed.value=false;
 error.value='';orderError.value='';loading.value=false;ordersLoading.value=false;
 if(!app.authenticated||!app.businessMode)return;
 void loadWallet(app.key,request);
 if(props.embedded)void loadRewardProgress(app.key,request);
 else void loadOrders();
}
async function syncOrder(order:Order){
 if(checking.value)return;
 const owner=app.key,request=sequence;
 checking.value=order.order_id;notice.value='';orderError.value='';
 try{
  const result=await productRequest('/points/orders/'+order.order_id+'/sync','POST');
  if(!current(owner,request))return;
  if(result.payment_review_pending){
   notice.value='原付款待核对，暂未确认赠送电量。';
   return;
  }
  orders.value=orders.value.map(row=>row.order_id===order.order_id?{...row,status:result.status,payment_review_pending:false}:row);
  notice.value=result.status==='paid'?'支付已确认，电量已到账。':result.status==='refunded'
   ?'原付款已核对，赠送电量已入账。':result.status==='closed'?'订单已关闭。':'订单待支付，可稍后再查询。';
  await loadWallet(owner,request);
 }catch(cause){if(current(owner,request))orderError.value=operationError(cause,'支付结果暂时无法核对，请重试。');}
 finally{if(current(owner,request))checking.value='';}
}
watch(()=>[app.key,app.authenticated,app.businessMode],load,{immediate:true});
const canReadRewards=()=>!!props.embedded&&app.authenticated&&app.businessMode;
watch(rewardOpen,open=>{
 if(open&&canReadRewards()&&!rewardLoading.value)void loadRewardProgress(app.key,sequence);
});
useCheckinRefresh(canReadRewards,()=>void loadRewardProgress(app.key,sequence));
useTimedWalletRefresh(()=>wallet.value,async()=>{
 // A timed balance must be renewed as a whole, including the authoritative total.
 if(wallet.value?.timed || wallet.value?.timed_general)wallet.value=undefined;
 await loadWallet(app.key,sequence);
},()=>app.authenticated&&app.businessMode);
onBeforeUnmount(()=>{active=false;sequence++;});
</script>
<template>
 <section class="stack commerce-wallet" :class="{ 'commerce-wallet--embedded': embedded }" aria-label="钱包余额与签到">
  <p v-if="!app.authenticated" class="muted">登录后查看钱包和签到。<button class="button" @click="app.authOpen=true">登录</button></p>
  <p v-else-if="!app.businessMode" class="muted">连接账户后查看钱包。</p>
  <button v-if="!embedded && app.authenticated && routeAvailable('membership',app.capabilities)" class="button quiet"
    @click="navigate('membership')">会员中心</button>
  <p v-if="loading" role="status">正在读取钱包…</p>
  <p v-if="error" role="alert">{{ error }} <button class="button quiet" @click="load">重新加载钱包</button></p>
  <div class="wallet-cards">
  <article v-if="wallet" class="glass commerce-card stack">
   <h2><Zap :size="16" /> 电量余额</h2>
   <template v-if="embedded">
    <p class="wallet-amount">共 <strong>{{ availableTotal }}<img class="energy-icon" src="./battery.svg" alt="电量"></strong></p>
    <p v-if="nextExpiry" class="wallet-expiry"><strong>{{ nextExpiry.amount }}<img class="energy-icon" src="./battery.svg" alt="电量"></strong> 将于<br>
     <time :datetime="nextExpiry.date">{{ nextExpiry.label }}</time> 过期</p>
   </template>
   <template v-else>
   <p class="wallet-amount"><strong>{{ points(wallet.available) }}</strong> 永久通用电量</p>
   <p class="muted wallet-sources">
    <span v-if="!embedded || wallet.reserved">永久通用预占 <strong>{{ points(wallet.reserved) }}</strong></span>
    <span>可用充值 {{ points(wallet.recharge_available) }}</span>
    <span>可用奖励 {{ points(wallet.reward_available) }}</span>
    <span v-if="points(wallet.legacy_available)!=='0'">历史余额 {{ points(wallet.legacy_available) }}</span>
   </p>
   <p class="muted wallet-sources">
    <span>永久免费可用 <strong>{{ points(wallet.free_available ?? 0) }}</strong> 电量</span>
    <span v-if="wallet.free_reserved">永久免费预占 {{ points(wallet.free_reserved) }} 电量</span>
   </p>
   <div v-for="kind in timedKinds" :key="kind.key" class="muted wallet-sources">
    <TimedWalletBalance v-if="wallet[kind.key]" :timed="wallet[kind.key]!" :label="kind.label" />
    <p v-else-if="kind.key==='timed_general' || Number(wallet.timed_available)>0">{{ kind.label }}可用 <strong>{{ points(wallet[kind.key+'_available'] ?? 0) }}</strong> 电量</p>
    <p v-if="wallet[kind.key+'_held']">{{ kind.label }}预占 {{ points(wallet[kind.key+'_held']) }} 电量</p>
    <p v-if="kind.policy">上限 {{ kind.policy.limit.toLocaleString('zh-CN') }} 电量。{{ kind.policy.overflow==='partial'?'超出部分不发放。':'超过上限时无法领取。' }}</p>
   </div>
   <p class="muted">限时电量在下一个北京时间 04:00 到期。</p>
   </template>
   <p v-if="points(wallet.recharge_shortfall)!=='0'" role="status">
    退款待补 {{ points(wallet.recharge_shortfall) }} 电量，收费消费暂停。
   </p>
   <p v-if="wallet.refund_review_required" role="status">有一笔历史退款待核对，收费消费暂停。</p>
   <button v-if="embedded && merchantPayments(app.capabilities) && routeAvailable('charging',app.capabilities)" class="button primary" @click="navigate('charging')">去充电</button>
   <button v-else-if="routeAvailable('points',app.capabilities)" class="button primary" @click="navigate('points')">购买电量</button>
  </article>
  <article v-if="embedded && app.businessMode" class="glass commerce-card stack">
   <h2><Gift :size="16" /> 每日奖励</h2>
   <p v-if="rewardProgress" class="wallet-reward-progress" aria-live="polite">
    <strong>{{ BigInt(rewardProgress.claimed).toLocaleString('zh-CN') }}/{{ BigInt(rewardProgress.target).toLocaleString('zh-CN') }}<img class="energy-icon" src="./battery.svg" alt="电量"></strong>
   </p>
   <p v-else class="wallet-reward-progress"><strong>—</strong> / —</p>
   <p v-if="rewardLoading" class="muted">正在读取今日进度…</p>
   <p v-else-if="!rewardProgress" class="muted">今日进度待重读。</p>
   <p v-else-if="rewardProgress.target==='0'" class="muted">今天暂无可领取电量。</p>
   <p v-else class="muted">{{ rewardProgress.claimed===rewardProgress.target?'更多奖励敬请期待哦':'每日签到领取电量' }}</p>
   <p v-if="rewardError" role="alert">{{ rewardError }} <button class="button quiet" @click="loadRewardProgress(app.key,sequence)">重读进度</button></p>
   <button class="button quiet" @click="checkinState && !checkinState.daily_plan ? rewardOpen=true : openCheckinActivity()">{{ checkinState && !checkinState.daily_plan?'去领取':'去签到' }}</button>
  </article>
  </div>
  <WalletTurnCards v-if="!embedded" />
  <template v-if="embedded && app.authenticated && app.businessMode">
   <div class="toolbar commerce-section-heading">
    <h2>电量明细</h2>
   </div>
   <WalletLedger :key="app.key + ':recent'" preview :refresh="ledgerRefresh" />
   <WalletTurnCards />
   <CommerceSheet v-if="rewardOpen && checkinState && !checkinState.daily_plan" centered label="每日奖励" @close="closeReward">
    <div class="commerce-reward-sheet stack">
      <h2>每日奖励</h2>
      <p class="muted">每天登录活跃，电量多一点</p>
      <h3 class="reward-group-heading">每日领取</h3>
      <article class="commerce-reward-row commerce-reward-checkin reward-detail-row">
        <span class="reward-detail-icon" aria-hidden="true"><Clock :size="20" /></span>
        <div>
          <h4>每日签到</h4>
          <p class="muted" role="status">{{ checkinStatus }}</p>
          <p v-if="checkinReward && !checkinState?.items.some(row=>row.day===checkinState?.business_day)" class="muted">{{ rewardTerms(timedPolicy?.rewards?.sources?.checkin) }}</p>
          <p v-if="checkinState?.policy" class="muted">
            {{ makeupCount ? '有 '+makeupCount+' 天可补签' : '当前没有可补签日期' }}
          </p>
        </div>
        <span class="reward-detail-amount">{{ checkinReward === undefined ? '—' : (checkinReward > 0 ? '+' : '') + checkinReward }}</span>
        <button type="button" class="button quiet" @click="openCheckinActivity">去活动</button>
      </article>
      <section class="commerce-reward-daily" aria-label="会员每日领取">
        <MembershipDailyReward compact :on-settled="refreshRewardLedger" />
      </section>
      <h3 class="reward-group-heading">任务</h3>
      <DailyTasks compact :chat-only="!showLegacyProfileEntries" :chat-reward="timedPolicy?.rewards?.sources?.daily_chat" :on-settled="refreshRewardLedger" />
      <button v-if="showLegacyProfileEntries" class="button quiet" @click="navigate({ page: 'activityCenter', tab: 'tasks' })">查看日常任务</button>
      <p class="muted reward-validity">北京时间每日 04:00 刷新，限时电量在下一个 04:00 到期。</p>
    </div>
   </CommerceSheet>
  </template>
  <article v-if="!embedded && app.authenticated && app.businessMode" class="glass panel stack">
   <h2>充值记录</h2>
   <p v-if="notice" role="status">{{ notice }}</p>
   <p v-if="orderError" role="alert">{{ orderError }} <button class="button quiet" @click="loadOrders()">刷新充值记录</button></p>
   <p v-if="ordersLoading" role="status">正在读取充值记录…</p>
   <p v-else-if="!orders.length && !orderError">暂无充值记录。</p>
   <ul v-if="orders.length" class="stack">
    <li v-for="order in orders" :key="order.order_id">
     <p>{{ pointPackDisplayName(order.pack_name ?? '充值包') }} · {{ orderStatus(order) }}</p>
     <p class="muted">¥{{ (order.amount_minor/100).toFixed(2) }} · {{ new Date(order.created_at).toLocaleString() }}</p>
     <p v-if="order.payment_review_pending">原付款待核对 · 赠送 {{ order.bonus_points }} 电量</p>
     <button v-if="!playerPlatform && ((order.channel==='alipay' && order.payment_review_pending) || (order.status==='awaiting_payment' && (order.channel==='wechat' || order.channel==='alipay')))" class="button quiet" :disabled="!!checking" @click="syncOrder(order)">查询支付结果</button>
    </li>
   </ul>
   <button v-if="cursor" class="button quiet" :disabled="ordersLoading || !!checking" @click="loadOrders(cursor)">更早订单</button>
  </article>
  <template v-if="!embedded && app.authenticated && app.businessMode">
   <WalletLedger :key="app.key + ':ledger'" />
   <WalletConsumption :key="app.key" :open-initially="app.route.tab==='orders'" />
   <WalletLegacyHistory :key="app.key + ':orders'" kind="orders" />
   <WalletLegacyHistory :key="app.key + ':earnings'" kind="earnings" />
   <WalletLegacyHistory :key="app.key + ':withdrawals'" kind="withdrawals" />
  </template>
  <button v-if="!embedded && app.authenticated && app.businessMode" type="button" class="glass settings-row panel" @click="openCheckinActivity"><span>签到 · 去活动<small>查看签到规则与记录</small></span></button>
 </section>
</template>

<style scoped>
.commerce-wallet--embedded .wallet-cards { align-items: stretch; }
.wallet-cards > article { min-width: 0; display: flex; flex-direction: column; }
.wallet-cards > article > .button { margin-top: auto; min-height: 40px; width: 100%; }
.wallet-cards h2 { display: flex; align-items: center; gap: 6px; }
.commerce-reward-sheet { gap: 12px; }
.commerce-reward-sheet > .reward-group-heading { margin: 4px 0 0; text-align: start; font-size: var(--text-13); color: var(--muted); }
.commerce-reward-sheet :deep(.reward-detail-row) { display: grid; grid-template-columns: 28px minmax(0, 1fr) auto auto; gap: 8px; align-items: center; padding: 12px 10px; text-align: start; }
.commerce-reward-sheet :deep(.reward-detail-icon) { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; background: var(--surface); color: var(--muted); }
.commerce-reward-sheet :deep(.reward-detail-row > div) { min-width: 0; }
.commerce-reward-sheet :deep(.reward-detail-amount) { white-space: nowrap; font-weight: 600; font-size: var(--text-15); }
.commerce-reward-sheet :deep(.reward-detail-row p) { font-size: var(--text-13); color: var(--muted); }
.commerce-reward-sheet :deep(.reward-detail-row .button) { min-height: 44px; white-space: nowrap; }
.commerce-reward-sheet > .reward-validity { margin: 0; text-align: center; line-height: 1.7; font-size: var(--text-12); }
@media (max-width: 420px) {
 .commerce-reward-sheet :deep(.reward-detail-row) { grid-template-columns: 28px minmax(0, 1fr) auto; }
 .commerce-reward-sheet :deep(.reward-detail-icon) { grid-row: 1 / 3; }
 .commerce-reward-sheet :deep(.reward-detail-row > div) { grid-column: 2; grid-row: 1; }
 .commerce-reward-sheet :deep(.reward-detail-amount) { grid-column: 2; grid-row: 2; }
 .commerce-reward-sheet :deep(.reward-detail-row > .button) { grid-column: 3; grid-row: 1 / 3; }
}
</style>
