<script setup lang="ts">
import {ledgerTime,useLedgerLabels,receiptAmount,receiptLines,receiptCredit,type LedgerAmounts} from '../services/ledger-display';
import {walletAmountMicros} from '../services/commerce-contract';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { Gift, MessageCircle, Zap, CreditCard, Clock } from '@lucide/vue';
import {app,navigate} from '../../../../packages/web-shared/src/store';
import {pointAdjustmentLabel,operationError} from '../../../../packages/web-shared/src/services/error-feedback';
import {usesBrowserSession} from '../../../../packages/web-shared/src/services/browser-session';
import {useCheckinRefresh} from '../services/checkin';
import {localConversationFetch} from '../services/local-chat/conversation-route';
import {productRequest} from '../../../../packages/web-shared/src/services/product';
import {useTimedWalletRefresh,type TimedBalances} from '../services/timed-wallet';
import TimedWalletBalance from './TimedWalletBalance.vue';
import WalletChargeQuestion from './WalletChargeQuestion.vue';
import WalletLedgerRow from './WalletLedgerRow.vue';
import WalletConsumption from './WalletConsumption.vue';
import WalletLegacyHistory from './WalletLegacyHistory.vue';
import WalletTurnCards from './WalletTurnCards.vue';

const props=defineProps<{preview?:boolean;standalone?:boolean;refresh?:number}>();
const directions = [
 { value: '', label: '全部' },
 { value: 'income', label: '收入' },
 { value: 'expense', label: '消耗' },
] as const;
type Direction = typeof directions[number]['value'] | 'earnings';
const direction = ref<Direction>('');
const pageSize = computed(() => {
 if (props.preview) return 3;
 if (!props.standalone) return 20;
 return direction.value === '' ? 5 : 10;
});
const singleCard=ref('');
const timelineVisible=computed(()=>!props.standalone || direction.value==='' || direction.value==='income');
const total=ref<number>();
const range=ref<{from:string;before:string;cutoff:string}>();
const categories={recharge:'充值',reward:'奖励',consumption:'消耗',expiry:'到期'};
const categoryIcons = { recharge: Zap, reward: Gift, consumption: MessageCircle, expiry:Clock };
type Category=keyof typeof categories;
type Row=LedgerAmounts & {id:string;source_type:'points'|'turn_card';business_day:string;quantity:string;unit:'points'|'turns';state:string;
 category?:Category;kind?:string;role_conversation_id?:string;created_at:string;confirmed_delta?:string;reserved_delta?:string;reason?:string;item_label?:string;rate_version?:string;card_id?:string;
 point_adjustment?:{kind:string}|null;
 chat_summary?:{work_title?:string;quoted_model_label?:string;quoted_points_per_round?:string}};
type Hold = { id:string; state:string; model:string; created_at:string; held:string };
const holds=ref<Hold[]>([]);
const dayFormat=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',dateStyle:'short'});
const timeFormat=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',timeStyle:'short'});
const day=(row:Row)=>row.business_day??dayFormat.format(new Date(row.created_at));
const cardStates:Record<string,string>={issued:'电卡发放',held:'电卡占用',released:'电卡释放',settled:'电卡核销',reversed:'电卡冲正'};
const actionNames:Record<string,string>={credit:'电量入账',settle:'电量消费',reserve:'电量预占',release:'释放预占',reverse:'电量冲正'};
const labels:Record<string,string>={chat:'对话',voice_clone:'音色复刻'};
const rateLabels = new Map([['checkin', '每日签到'], ['checkin_makeup', '补签扣除'],
 ['membership_daily_fixture', '会员每日领取'], ['membership_daily', '会员每日领取'],
 ['membership_opening', '会员开通赠电'], ['membership_reclaim', '会员奖励退款冲正'], ['membership_restore', '会员奖励退款撤销']]);
const open=ref(!!props.preview || !!props.standalone),loading=ref(false),error=ref(''),rows=ref<Row[]>([]);
const from=ref(''),through=ref(''),category=ref<Category|''>(''),cursor=ref<string|null>(null);
const failedRead=ref<{cursor?:string;older?:boolean}>();
const emptyWindow=ref(false);
let previousCount=0;
let historyExpanded=false;
const dailyTotals = ref<Record<string, LedgerAmounts>>({});
const groupedRows = computed(() => {
 const groups = new Map<string, Row[]>();
 for (const row of rows.value) {
  const date = day(row);
  const entries = groups.get(date);
  if (entries) entries.push(row);
  else groups.set(date, [row]);
 }
 return [...groups];
});
const {loadNames, label:chatLabel}=useLedgerLabels();
function ledgerReason(row: Row) {
 if((props.preview || props.standalone) && row.reason)return chatLabel(row) || row.item_label || (row.reason==='每日签到'?'签到':row.reason);
 if(row.source_type==='turn_card')return cardStates[row.state]??'电卡记录';
 const reason = row.rate_version?.startsWith('timed_reward:') ? '限时签到奖励' : row.point_adjustment ? pointAdjustmentLabel(row.point_adjustment.kind) : rateLabels.get(row.rate_version ?? '') ?? row.reason ?? actionNames[row.state];
 return [row.category&&categories[row.category], row.kind&&labels[row.kind], reason].filter(Boolean).join(' · ');
}
function ledgerDirection(row: Row) {
 if(row.source_type==='turn_card')return ({held:'冻结轮次，尚未核销',settled:'实际核销轮次',released:'解除轮次占用',reversed:'撤销原核销',issued:'新增轮次'} as Record<string,string>)[row.state]??row.state;
 if (row.category==='expiry') return '到期';
 if (receiptCredit(row)) return '收入';
 if ([row.confirmed_delta,row.free_confirmed_delta,row.timed_confirmed_delta,row.timed_general_confirmed_delta].some(n=>n && walletAmountMicros(n)<0n)) return '消耗';
 const reserved = walletAmountMicros(row.reserved_delta??'0');
 if (reserved > 0n) return '预占';
 if (reserved < 0n) return '释放预占';
 return '余额未变';
}
let mounted=true,sequence=0;
const timed=ref<TimedBalances>();
async function loadTimedWallet(){
 const owner=app.key;
 timed.value=undefined;
 try{
  const wallet=await productRequest('/commerce/wallet?sources=1');
  if(mounted&&owner===app.key)timed.value=wallet;
 }catch{
  // The ledger remains readable if current wallet availability cannot be refreshed.
 }
}
if(props.standalone)void loadTimedWallet();
useTimedWalletRefresh(()=>timed.value,loadTimedWallet,()=>!!props.standalone&&app.authenticated&&app.businessMode);
let applied=new URLSearchParams();
let listRequest:AbortController|undefined;
function foreground(){
 if(!timelineVisible.value||document.hidden||!open.value||!app.authenticated||!app.businessMode||loading.value||failedRead.value||singleCard.value)return;
 // The last page in the same window has no cursor but still contains appended rows.
 if(props.standalone && historyExpanded)return;
 if(!from.value&&!through.value){applied.delete('from');applied.delete('before');}
 void load();
}
useCheckinRefresh(()=>open.value&&app.authenticated&&app.businessMode,foreground);
window.addEventListener('focus',foreground);
onBeforeUnmount(()=>{mounted=false;sequence++;listRequest?.abort();window.removeEventListener('focus',foreground);});

async function load(next?:string,older=false){
 const owner=app.key,request=++sequence,current=()=>mounted&&owner===app.key&&request===sequence;
 listRequest?.abort();listRequest=new AbortController();const {signal}=listRequest;
 loading.value=true;error.value='';failedRead.value=undefined;
 const query=new URLSearchParams(applied);
 query.set('view','timeline');query.set('limit',String(pageSize.value));
 if(next)query.set('cursor',next);
 if(older && range.value){
  query.set('before',range.value.from);
  query.set('from',shiftDay(range.value.from,-30));
 }
 try{
  let page;
  if(usesBrowserSession(owner)){
   const response=await localConversationFetch(owner)('/api/v1/wallet/entries?'+query,{signal});
   if(!response.ok)throw new Error('电量明细暂时无法读取，请重试。');
   page=await response.json();
  }else page=await productRequest('/wallet/entries?'+query);
  if(!Number.isSafeInteger(page.total) || !page.range?.from || !page.range?.before || !Array.isArray(page.items) || page.items.some((row:Row)=>!['points','turn_card'].includes(row.source_type) || !/^-?\d+$/.test(row.quantity)))throw new Error('明细响应不完整，请刷新后重试。');
  if(current()){
   if(props.preview || props.standalone)void loadNames(page.items);
   const append=older || !!next;
   if (!append) holds.value=page.holds ?? [];
   historyExpanded=append;
   if(!next)previousCount=older ? rows.value.length : 0;
   emptyWindow.value=older && !page.items.length;
   rows.value=append?[...rows.value,...page.items]:page.items;
   cursor.value=page.next_cursor;
   total.value=previousCount+page.total;
   range.value={...page.range,before:append && range.value ? range.value.before : page.range.before};
   // Freeze the resolved window for next-page retries and the preceding window.
   applied.set('from',page.range.from);applied.set('before',page.range.before);
   if(!append) dailyTotals.value={};
   for (const date of Object.keys(page.daily_totals ?? {})) {
    dailyTotals.value[date]={
     confirmed_delta:page.daily_totals[date],
     free_confirmed_delta:page.free_daily_totals?.[date],
     timed_confirmed_delta:page.timed_daily_totals?.[date],
     timed_general_confirmed_delta:page.timed_general_daily_totals?.[date],
    };
   }
  }
 }catch(cause){
  if(current()){
   error.value=operationError(cause,'电量明细暂时无法读取，请重试。');
   failedRead.value={cursor:next,older};
  }
 }finally{if(current())loading.value=false;}
}
function retry(){
 const failed=failedRead.value;
 if(failed)void load(failed.cursor,failed.older);
}
function selectDirection(value: Direction) {
 singleCard.value='';
 if(props.standalone && direction.value===value)return;
 direction.value=value;
 // The two detail sections have their own cursors and never query the timeline.
 if(!timelineVisible.value){
  sequence++;
  listRequest?.abort();
  loading.value=false;
  return;
 }
 const next=props.standalone?new URLSearchParams():new URLSearchParams(applied);
 next.set('source',value?'points':'all');
 next.set('direction',value);
 readFilters(next);
}
function readFilters(next: URLSearchParams) {
 applied = next;emptyWindow.value=false;historyExpanded=false;
 rows.value = [];total.value=undefined;range.value=undefined;
 dailyTotals.value = {};
 cursor.value = null;
 void load();
}
function apply(){
 if(!timelineVisible.value)return;
 if(from.value&&through.value&&from.value>through.value){
  failedRead.value=undefined;error.value='结束日期须在开始日期当天或之后。';return;
 }
 const next = new URLSearchParams();
 if(from.value)next.set('from',from.value);
 if(through.value)next.set('before',shiftDay(through.value,1));
 next.set('source',direction.value?'points':'all');
 if(category.value)next.set('category',category.value);
 if(!from.value&&through.value)next.set('from',shiftDay(through.value,-29));
 if(direction.value)next.set('direction',direction.value);
 readFilters(next);
}
function shiftDay(date:string,days:number){return new Date(Date.parse(date+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);}
function earlier(){
 if(!range.value)return;
 const next=new URLSearchParams(applied),end=range.value.from;
 next.set('from',shiftDay(end,-30));next.set('before',end);
 from.value=shiftDay(end,-30);through.value=shiftDay(end,-1);
 readFilters(next);
}
function show(){open.value=true;apply();}
if(open.value)apply();
watch(()=>props.refresh,()=>{if(open.value)apply();});
watch(()=>[app.key,app.authenticated],()=>{sequence++;listRequest?.abort();rows.value=[];holds.value=[];total.value=undefined;range.value=undefined;cursor.value=null;singleCard.value='';timed.value=undefined;if(props.standalone&&app.authenticated)void loadTimedWallet();if(open.value&&app.authenticated)apply();});
</script>

<template>
 <article class="stack" :class="standalone ? 'wallet-ledger' : 'glass commerce-card'" aria-label="电量完整明细">
  <button v-if="!open" type="button" class="button quiet" @click="show">查看电量构成与完整明细</button>
  <template v-else>
   <h2 v-if="!preview && !standalone">电量完整明细</h2>
   <nav v-if="!preview" class="segmented commerce-segments" aria-label="余额变动方向">
    <button v-for="item in directions" :key="item.value" type="button"
      :class="{ selected: direction === item.value }" :aria-pressed="direction === item.value" @click="selectDirection(item.value)">{{ item.label }}</button>
    <button v-if="standalone" type="button" :class="{ selected: direction === 'earnings' }" :aria-pressed="direction === 'earnings'" @click="selectDirection('earnings')">电卡</button>
   </nav>
   <template v-if="singleCard">
    <button type="button" class="button quiet" @click="singleCard=''">返回全部明细</button>
    <WalletTurnCards :card-id="singleCard" history-only />
   </template>
   <div v-else-if="timelineVisible" class="wallet-ledger-content">
    <TimedWalletBalance v-if="timed?.timed && !direction" :timed="timed.timed" label="限时免费" />
    <TimedWalletBalance v-if="timed?.timed_general && !direction" :timed="timed.timed_general" label="限时通用" />
    <details v-if="!preview && !standalone" class="wallet-ledger-filters">
     <summary>按日期和类别筛选</summary>
     <form class="stack" @submit.prevent="apply">
      <label>开始日期 <input v-model="from" type="date"></label>
      <label>结束日期 <input v-model="through" type="date"></label>
      <label>电量明细类别
       <select v-model="category">
        <option value="">全部</option>
        <option v-for="(label,key) in categories" :key="key" :value="key">{{ label }}</option>
       </select>
      </label>
      <p class="muted">按上海时间筛选，包含开始日期和结束日期。收入与消耗按余额的实际增减筛选。</p>
      <button type="submit" class="button quiet" :disabled="loading">筛选明细</button>
     </form>
    </details>
    <p v-if="!preview && !standalone && range" class="muted">{{ range.from }} 至 {{ shiftDay(range.before,-1) }} · 共 {{ total }} 条</p>
    <p v-if="loading" role="status">正在读取电量明细…</p>
    <p v-if="error && !failedRead?.cursor && !failedRead?.older" role="alert">{{ error }} <button v-if="failedRead" type="button" class="button quiet" @click="retry">重试</button></p>
    <p v-if="!loading && !error && !rows.length">所选范围暂无明细。</p>
    <div v-if="!direction && !error && holds.length" class="wallet-holds">
     <p class="muted">近期预占（不计入实际消耗）</p>
     <div v-for="hold in holds" :key="hold.id">
      <span>{{ ledgerTime(hold.created_at) }} · {{ hold.model }} · {{ hold.state==='released'?'已释放':'预占' }} {{ hold.held }} 电量</span>
      <WalletChargeQuestion :row="hold" hold />
     </div>
    </div>
    <table v-if="preview" class="wallet-ledger-preview">
     <thead><tr><th scope="col">发放来源</th><th scope="col">数量</th><th scope="col">类型</th></tr></thead>
     <tbody>
      <tr v-for="row in rows" :key="row.id">
       <td>{{ ledgerReason(row) }}<time :datetime="row.created_at">{{ ledgerTime(row.created_at) }}</time></td>
       <td :class="{ 'wallet-ledger-credit': row.source_type==='points' && receiptCredit(row) }">
        <template v-if="row.source_type==='turn_card'">{{ row.quantity }} 轮</template>
        <template v-else>
         <span v-for="line in receiptLines(row,true)" :key="line" class="ledger-amount-line">{{ line }}<img class="energy-icon" src="./battery.svg" alt="电量"></span>
        </template>
        <WalletChargeQuestion v-if="row.source_type==='points'" :row="row" />
       </td>
       <td>{{ row.source_type==='turn_card' ? '电卡' : ledgerDirection(row) }}</td>
      </tr>
     </tbody>
    </table>
    <footer v-if="preview" class="wallet-preview-footer"><span v-if="!loading && !error">共 {{ total?.toLocaleString('zh-CN') }} 条</span><span v-else>条数 —</span><button type="button" @click="navigate('walletLedger')">查看完整明细 ›</button></footer>
    <template v-if="!preview">
     <section v-for="[date, entries] in groupedRows" :key="date" class="glass commerce-card wallet-ledger-day">
      <h2>
       <time :datetime="date">{{ date }}</time>
       <span v-if="dailyTotals[date] !== undefined">当日净额 {{ receiptAmount(dailyTotals[date]) }}</span>
      </h2>
      <ul class="wallet-ledger-entries">
       <template v-for="row in entries" :key="row.id">
       <WalletLedgerRow v-if="standalone" :label="ledgerReason(row)" :created-at="row.created_at"
         :amount="row.source_type==='turn_card' ? row.quantity+' 轮' : receiptAmount(row)"
         :direction="row.source_type==='turn_card' ? '电卡' : ledgerDirection(row)"
         :credit="row.source_type==='points' && receiptCredit(row)">
         <template #question><WalletChargeQuestion v-if="row.source_type==='points'" :row="row" /></template>
       </WalletLedgerRow>
       <li v-else>
        <span class="wallet-ledger-icon" aria-hidden="true"><component :is="row.source_type==='turn_card' ? CreditCard : categoryIcons[row.category??'reward']" :size="15" /></span>
        <div class="wallet-ledger-copy">
         <p>{{ ledgerReason(row) }} <button v-if="row.card_id" type="button" class="button quiet" @click="singleCard=row.card_id">查看此卡</button></p>
         <p v-if="row.source_type==='turn_card'" class="muted">{{ ledgerDirection(row) }}</p>
         <p v-if="row.chat_summary?.work_title || row.chat_summary?.quoted_model_label">
          {{ [row.chat_summary.work_title, row.chat_summary.quoted_model_label].filter(Boolean).join(' · ') }}
         </p>
         <p class="muted wallet-ledger-meta">
          <time :datetime="row.created_at">{{ timeFormat.format(new Date(row.created_at)) }}</time>
          <span v-if="row.chat_summary?.quoted_points_per_round !== undefined">
           本轮报价 {{ BigInt(row.chat_summary.quoted_points_per_round).toLocaleString('zh-CN') }} 电量/轮
          </span>
          <span v-if="row.source_type==='points' && row.reserved_delta && row.reserved_delta !== '0'">预占变动 {{ row.reserved_delta }} 电量</span>
         </p>
         <WalletChargeQuestion v-if="row.source_type==='points'" :row="row" />
        </div>
        <p class="wallet-ledger-value" :class="{ 'wallet-ledger-credit': row.source_type==='points' && receiptCredit(row) }"><strong>{{ row.source_type==='turn_card' ? row.quantity : receiptAmount(row) }}</strong> {{ row.unit==='turns'?'轮':'电量' }}</p>
       </li>
       </template>
      </ul>
     </section>
    </template>
    <p v-if="emptyWindow && rows.length && !loading && !error" role="status">这 30 天没有更早的明细，可继续加载。</p>
    <p v-if="error && (failedRead?.cursor || failedRead?.older)" role="alert">{{ error }} <button type="button" class="button quiet" @click="retry">重试</button></p>
    <button v-else-if="standalone && range && !error" type="button" class="button quiet" :disabled="loading"
      @click="cursor ? load(cursor) : load(undefined,true)">加载更多</button>
    <button v-else-if="cursor && !preview" type="button" class="button quiet" :disabled="loading" @click="load(cursor)">继续加载本窗口</button>
    <button v-if="!standalone && !preview && !cursor && range && !error" type="button" class="button quiet" :disabled="loading" @click="earlier">更早 30 天</button>
   </div>
   <WalletConsumption v-else-if="direction==='expense'" :chat-label="chatLabel" @need-roles="loadNames"
    open-initially inline-ledger :page-size="pageSize" />
   <WalletLegacyHistory v-else-if="direction==='earnings'" kind="earnings" inline-ledger :page-size="pageSize" />
  </template>
 </article>
</template>

<style scoped>
.wallet-holds { font-size: var(--text-12); }
.wallet-holds > div { display: flex; gap: 8px; align-items: center; justify-content: space-between; overflow-wrap: anywhere; }
.wallet-holds button { flex: none; }
.wallet-preview-footer { display: flex; justify-content: space-between; align-items: center; gap: 8px; border-top: 1px solid var(--border); font-size: var(--text-12); color: var(--muted); }
.wallet-preview-footer button { color: var(--muted); background: transparent; border: 0; font-size: inherit; min-height: 44px; }
.wallet-ledger-content { display: contents; }
.wallet-ledger-preview td:nth-child(2), .wallet-ledger-value { white-space:pre-line; overflow-wrap:anywhere; }
.wallet-ledger-meta { display: flex; flex-wrap: wrap; column-gap: 8px; }
article.wallet-ledger.stack { gap: 10px; }
.wallet-ledger > .commerce-segments { gap: 3px; padding: 3px; }
.wallet-ledger > .commerce-segments > button { padding-inline: 6px; }
.wallet-ledger .wallet-ledger-filters summary { padding-block: 6px; }
.wallet-ledger > article.wallet-ledger-day > :deep(:is(p,button)) { margin: 6px 0; }
.wallet-ledger > article.wallet-ledger-day > :deep(button) { width: 100%; }
</style>
