<script setup lang="ts">
import { LINGXIN_MODEL } from '../../../../packages/web-shared/src/services/models';
import {computed,onBeforeUnmount,ref,watch} from 'vue';
import { Check, Clock, CreditCard } from '@lucide/vue';
import {app,navigate,chatQuotes} from '../../../../packages/web-shared/src/store';
import {productRequest} from '../../../../packages/web-shared/src/services/product';
import {operationError} from '../../../../packages/web-shared/src/services/error-feedback';
import {availableMakeupDates,readCheckin,useCheckinRefresh,type CheckinState} from '../services/checkin';
const state=ref<CheckinState>(),loading=ref(false),busy=ref(false),error=ref(''),notice=ref('');
const today=computed(()=>state.value?.items.find(row=>row.day===state.value?.business_day));
const membershipDue=computed(()=>Number(state.value?.membership_points??0));
const extraClaimed=computed(()=>Number(state.value?.membership_claimed??0));
const makeupDay=ref(''),showDetails=ref(false);
const week=computed(()=>{
 const current=state.value;
 if(!current)return [];
 const beforeToday=streak.value-(today.value?1:0);
 const slot=hasCompleteStreak.value?beforeToday%7:6;
 const start=Date.parse(current.business_day+'T00:00:00Z')-slot*86_400_000;
 const entries=new Map(current.items.map(entry=>[entry.day,entry]));
 return Array.from({length:7},(_,index)=>{
  const date=new Date(start+index*86_400_000).toISOString().slice(0,10);
  const entry=entries.get(date);
  const policy=current.policy;
  const plannedStreak=Math.min(policy?.streak_cap??1,Math.max(1,beforeToday+index-slot+1));
  const planned=policy?policy.base_points+policy.step_points*(plannedStreak-1):undefined;
  return {date,signed:!!entry,today:date===current.business_day,points:entry?.points??planned};
 });
});
const largeRewards=computed(()=>week.value.some(day=>String(day.points??'').length>3));
const streak=computed(()=>{
 if(state.value?.current_streak!==undefined)return state.value.current_streak;
 const signed=new Set(state.value?.items.map(row=>row.day));
 const date=new Date((state.value?.business_day??'1970-01-01')+'T00:00:00Z');
 if(!signed.has(date.toISOString().slice(0,10)))date.setUTCDate(date.getUTCDate()-1);
 let count=0;
 while(signed.has(date.toISOString().slice(0,10))){
  count++;
  date.setUTCDate(date.getUTCDate()-1);
 }
 return count;
});
const hasCompleteStreak=computed(()=>state.value?.current_streak!==undefined ||
 (state.value?.items.length??0)<60 || streak.value<60);
const cycleProgress=computed(()=>today.value?(streak.value-1)%7+1:streak.value%7);
const progressLabel=computed(()=>{
 if(!hasCompleteStreak.value)return `已连续至少 ${streak.value} 天`;
 if(streak.value>7 || (streak.value===7 && !today.value))
  return `连续 ${streak.value} 天 · 本轮 ${cycleProgress.value} / 7 天`;
 return `连续 ${streak.value} / 7 天`;
});
const nextReward=computed(()=>{
 const policy=state.value?.policy;
 if(!state.value||!policy||today.value)return undefined;
 const signedDays=new Set(state.value.items.map(entry=>entry.day));
 const date=new Date(state.value.business_day+'T00:00:00Z');
 let priorDays=0;
 while(priorDays<policy.streak_cap-1){
  date.setUTCDate(date.getUTCDate()-1);
  if(!signedDays.has(date.toISOString().slice(0,10)))break;
  priorDays++;
 }
 return policy.base_points+policy.step_points*priorDays;
});
const claimable=computed(()=>state.value?.membership_tier?membershipDue.value:(nextReward.value??0));
const canClaim=computed(()=>!!claimable.value);
const claimed=computed(()=>today.value?.points??extraClaimed.value);
const claimLabel=computed(()=>{
 if(busy.value)return '正在核对…';
 if(claimable.value)return (today.value?'补领 ':'领取 ')+claimable.value;
 return today.value||claimed.value?'今日已签到':'暂不可领';
});
type CardAward={activity:string;period_end:string;status:'pending'|'granted'|'expired';card_id:string|null;pending_reason:'capacity'|'template'|null};
const cardAwards=ref<CardAward[]>([]),cardError=ref('');
const pendingCard=computed(()=>cardAwards.value.some(row=>row.status==='pending'));
async function retryCards(){
 if(busy.value)return;
 const owner=app.key;
 busy.value=true;cardError.value='';
 try{
  const result=await productRequest('/points/checkin-cards','POST',{});
  if(owner===app.key&&active)cardAwards.value=result.items;
 }catch(cause){if(owner===app.key&&active)cardError.value=operationError(cause,'电卡奖励暂时无法核对，请重试。');}
 finally{if(owner===app.key&&active)busy.value=false;}
}
const confirmation=ref<{day:string;cost:number}>();
const makeupDates=computed(()=>availableMakeupDates(state.value));
let active=true,sequence=0;
useCheckinRefresh(()=>app.authenticated&&app.businessMode,()=>{if(!busy.value)void load();});
async function load(){
 const owner=app.key,request=++sequence,current=()=>active&&owner===app.key&&request===sequence;
 if(!app.authenticated||!app.businessMode){state.value=undefined;return;}
 loading.value=true;error.value='';cardError.value='';
 try{
  const [result,cards]=await Promise.all([readCheckin(),productRequest('/points/checkin-cards').catch(cause=>{
   if(current())cardError.value=operationError(cause,'电卡奖励暂时无法读取。');
   return undefined;
  })]);
  if(current())cardAwards.value=cards?.items??[];
  if(current()){
   if(state.value&&state.value.business_day!==result.business_day){
    if(!busy.value)notice.value='';
    makeupDay.value='';
    confirmation.value=undefined;
   }
   state.value=result;
   const quote=chatQuotes.get(LINGXIN_MODEL);
   if(quote && result.daily_free)quote.daily_free=result.daily_free;
  }
 }
 catch(cause){if(current()){state.value=undefined;error.value=operationError(cause,'签到记录暂时无法读取，请重试。');}}
 finally{if(current())loading.value=false;}
}
function confirmMakeup(){
 const policy=state.value?.policy;
 if(!policy||policy.makeup_cost===null||!makeupDates.value.includes(makeupDay.value))return;
 confirmation.value={day:makeupDay.value,cost:policy.makeup_cost};
}
async function checkin(makeup?:{day:string;cost:number}){
 if(busy.value||loading.value||!state.value||(makeup?!makeupDates.value.includes(makeup.day):!canClaim.value))return;
 const owner=app.key,day=makeup?.day??state.value.business_day;
 const signed=!!today.value,previousExtra=extraClaimed.value;
 busy.value=true;error.value='';notice.value='';
 try{
  const receipt=makeup
   ?await productRequest('/growth/checkin/makeup','POST',{day,expected_cost:makeup.cost})
   :await productRequest('/growth/checkin','POST',{});
  if(!active||owner!==app.key)return;
  const extra=Number(receipt.membership_points??0);
  if(makeup)notice.value=receipt.replay?'该日已有签到记录。':`补签成功，扣除 ${-receipt.points} 电量。`;
  else if(extra && (signed||receipt.replay))notice.value=`会员补领成功，获得 ${extra} 电量。`;
  else notice.value=receipt.replay?'该日已有签到记录。':`签到成功，获得 ${Number(receipt.points??0)+extra} 电量。`;
  if(makeup)makeupDay.value='';
  await load();
 }
 catch(cause){
  if(!active||owner!==app.key)return;
  // A lost response may already have committed. Read the authoritative date
  // before offering another submission; the server also owns daily uniqueness.
  await load();
  if(!active||owner!==app.key)return;
  const confirmed=makeup?state.value?.items.some(row=>row.day===day):
   state.value?.business_day===day && ((!signed && !!today.value)||extraClaimed.value>previousExtra);
  if(confirmed){
   notice.value=makeup?'该日已有签到记录。':'该日签到已到账，不会重复领取。';
   if(makeup)makeupDay.value='';
  }else if(makeup&&state.value?.policy?.makeup_cost!==makeup.cost){
   error.value='补签规则已更新，请重新选择并确认价格。';
  }else error.value=operationError(cause,makeup?'补签未确认，请检查电量余额和可补签日期后重试。':'签到结果未确认，请先重新加载记录后重试。');
 }finally{
  if(active&&owner===app.key){busy.value=false;confirmation.value=undefined;}
 }
}
watch(()=>[app.key,app.authenticated,app.businessMode],()=>{
 state.value=undefined;loading.value=false;busy.value=false;notice.value='';makeupDay.value='';confirmation.value=undefined;showDetails.value=false;
 void load();
},{immediate:true});
onBeforeUnmount(()=>{active=false;sequence++;});
</script>
<template>
 <section class="stack" aria-label="签到旅程">
  <p v-if="!app.authenticated" class="muted">登录后查看签到。<button class="button" @click="app.authOpen=true">登录</button></p>
  <p v-else-if="!app.businessMode" class="muted">连接账户后查看签到。</p>
  <p v-if="loading" role="status">正在核对签到记录…</p>
  <p v-if="error" role="alert">{{ error }}</p>
  <p v-if="notice" role="status">{{ notice }}</p>
  <template v-if="state">
   <article class="stack glass commerce-card activity-checkin">
    <header class="activity-checkin-heading">
     <h2>每日签到</h2>
     <span class="muted">{{ progressLabel }}</span>
    </header>
    <div>
     <ol class="checkin-week" :class="{ 'checkin-week-large': largeRewards }" aria-label="最近七天签到进度">
      <li v-for="(day,index) in week" :key="day.date" :data-signed="day.signed" :aria-current="day.today ? 'date' : undefined">
       <span class="checkin-day-label">{{ day.today ? '今天' : 'D'+(index+1) }}</span>
       <time :datetime="day.date" :title="day.date" :aria-label="day.date">{{ day.date.slice(8) }}日</time>
       <span class="activity-checkin-mark" aria-hidden="true"><Check v-if="day.signed" :size="13"/><Clock v-else-if="day.today" :size="13"/></span>
       <strong :title="day.signed ? '实际电量变动' : '按当前规则连续签到可领电量'">{{ day.points ?? '—' }}<img v-if="day.points!=null" class="energy-icon" src="./battery.svg" alt="电量"></strong>
       <span class="sr-only">{{ day.signed ? '已签' : '未签' }}</span>
      </li>
     </ol>
    </div>
    <div class="checkin-actions activity-checkin-actions">
     <span v-if="cardAwards.length" class="checkin-seventh-reward">第 7 天额外奖励 <CreditCard :size="15" aria-hidden="true" /> 电卡 {{ cardAwards.filter(row=>row.status==='granted').length || '—' }}</span>
     <button class="button" :class="canClaim?'primary':'quiet'" :disabled="!canClaim || busy || loading || !!confirmation" @click="checkin()">{{ claimLabel }}<img v-if="canClaim && !busy" class="energy-icon" src="./battery.svg" alt="电量"></button>
    </div>
    <p v-if="today && membershipDue" class="muted">会员升级后可补领今日差额。</p>
    <p v-for="award in cardAwards" :key="award.activity+award.period_end" class="muted">
     {{ award.period_end }} · {{ award.status==='granted'?'电卡已发放':award.status==='expired'?'补领期限已结束':award.pending_reason==='capacity'?'卡夹已满，可腾出容量后补领':'电卡模板暂不可用，可稍后补领' }}
    </p>
    <button v-if="pendingCard" class="button quiet" :disabled="busy" @click="retryCards">补领电卡</button>
    <p v-if="cardError" role="alert">{{ cardError }} <button class="button quiet" :disabled="busy" @click="load">重试电卡状态</button></p>
    <button v-if="showDetails" class="button quiet" @click="navigate({ page: 'profile', tab: 'wallet' })">查看钱包</button>
   </article>
   <article v-if="showDetails" class="glass panel stack">
    <h2>签到记录</h2>
    <p v-if="!state.items.length" class="muted">暂无签到记录。</p>
    <ul v-else><li v-for="entry in state.items" :key="entry.operation_id">{{ entry.day }} · {{ entry.kind === 'makeup' ? '补签' : '签到' }} · {{ entry.points > 0 ? '+' : '' }}{{ entry.points }} 电量 · 连续 {{ entry.streak }} 天</li></ul>
   </article>
  </template>
  <button v-if="app.authenticated && app.businessMode && (showDetails || error)" class="button quiet" :disabled="busy || loading" @click="load">重新加载签到记录</button>
 </section>
</template>

<style scoped>
.activity-checkin .checkin-week li { gap: 4px; }
.activity-checkin .checkin-week.checkin-week-large { grid-template-columns: repeat(auto-fit, minmax(76px, 1fr)); }
.checkin-week time { font-size: var(--text-12); color: var(--muted); white-space: nowrap; }
.checkin-day-label { font-size: var(--text-12); }
.checkin-week strong { font-size: var(--text-13); }
.checkin-seventh-reward { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 4px; font-size: var(--text-12); color: var(--muted); }
.activity-checkin-actions { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 8px; }
.activity-checkin-actions > .button { flex: 0 0 auto; width: auto; margin-inline-start: auto; }
.activity-checkin-actions .button { min-height: 44px; }
</style>
