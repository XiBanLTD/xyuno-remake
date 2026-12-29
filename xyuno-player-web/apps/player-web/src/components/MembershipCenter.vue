<script setup lang="ts">
import { playerPlatform } from '../../../../packages/web-shared/src/services/player-platform';
import {formatWalletAmount,walletAmountSchema} from '../services/commerce-contract';
import CommerceSettlement from './CommerceSettlement.vue';
import '../styles/charging-cards.css';
import { membershipPrototype, membershipPrototypeBenefits, membershipPrototypeValue } from './membership-prototype';
import PointsPurchase from './PointsPurchase.vue';
import CommerceSheet from './CommerceSheet.vue';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Check, Zap } from '@lucide/vue';
import type { MembershipRewardPolicy } from '../services/commerce-contract';
import { rewardLimit, rewardTerms, type TimedRewardStatus } from '../services/timed-wallet';
import { canScanPayment, confirmStoreKitReceipt, recoverStoreKitReceipts, openCheckout, paymentClient, paymentNames, storekit, storeKitCheckoutNotice,storeKitPendingNotice, storeKitRecoveryNotice, type Checkout, type PaymentChannel } from '../services/payment';
import { app, businessClient, navigate } from '../../../../packages/web-shared/src/store';
import { operationError } from '../../../../packages/web-shared/src/services/error-feedback';
import { productRequest as request } from '../../../../packages/web-shared/src/services/product';

type Channel = PaymentChannel | 'test';
type ActiveTier={sku:string;name:string;starts_at:string;expires_at:string;daily_points:number};
type ComparisonPack={amount_minor:number;points:number};
type ActiveMembership={order_id:string;sku:string;name:string;revision:number;starts_at:string;expires_at:string;daily_points:number};
const membershipMode=ref<string>();
const activeOrders=ref<ActiveMembership[]>([]);
const activeTiers=ref<ActiveTier[]>([]);
const ordinary=ref<{opening:number;daily:number;free_rounds?:number}>();
const comparisonPacks=ref<ComparisonPack[]>([]);
const tierFor=(sku:string)=>activeTiers.value.find(tier=>tier.sku===sku);
const bySku=computed(()=>membershipMode.value==='by_sku');
const dailyPlan=ref(false);
const dailyTerms='同时持有多档月卡，开通赠电按各档分别发放，会员日领只按最高档计算。当日已领低档奖励，升级后可补领差额。';
const parallel=computed(()=>membershipMode.value==='parallel');
const activeFor=(sku:string)=>activeOrders.value.filter(order=>order.sku===sku);
type Offer = { channel?:string; qr_channels?:Channel[]; sandbox_order_id?:string; pending_payment?:boolean; sku:string; revision:number; name:string; amount_minor:number; duration_days:number; free_unlimited?:boolean;
  term_mode?:'parallel'|'sequential'|'sku_renewal'; reward_policy?:MembershipRewardPolicy|null; benefits?:string[]; channels:Channel[]; purchase_allowed?:boolean; daily_claim?:{points:number;channel:'test'} };
type Order = { payment_deadline?:string; sku:string;pack_revision?:number;payment_review_pending?:boolean;order_id:string; channel:Channel; pack_name:string; amount_minor:number; status:string;
  kind?:'membership'; apple_refunded?:boolean;
  membership_rewards?:{opening_points:number;opening_grant_id:string|null;daily_points:number;recovered_points:string|number;net_points:string|number};
  payment_client?:string; created_at:string; membership_duration_days?:number; membership_starts_at?:string;
  membership_expires_at?:string; merchant_refund_minor?:number };
const emit=defineEmits<{settled:[]}>();
const props=defineProps<{ returnOrder?:string;inCharging?:boolean }>();
const root='/points/membership-orders';
const cashier=ref<InstanceType<typeof PointsPurchase>>();
const desktopWidth=window.matchMedia('(min-width: 768px)');
const wide=ref(desktopWidth.matches);
const resize=()=>{wide.value=desktopWidth.matches;};
const desktop=()=>!playerPlatform && desktopWidth.matches &&
  /Windows NT|Macintosh|X11|CrOS/i.test(navigator.userAgent) &&
  !/Android|iPhone|iPad|Mobile|MicroMessenger|AlipayClient|WebView|; wv\b/i.test(navigator.userAgent);
const offers=ref<Offer[]>([]),orders=ref<Order[]>([]),expiry=ref<string|null>(null),cursor=ref('');
const count=(value:number|string)=>formatWalletAmount(value);
const dailyPoints=(offer:Offer)=>offer.reward_policy?.daily.points ?? offer.daily_claim?.points ?? 0;
const timedPolicy=ref<TimedRewardStatus>();
function assetLabel(reward?:MembershipRewardPolicy['opening']) {
  if(!reward?.bucket || !reward.points)return '';
  return rewardTerms(reward);
}
const openingPoints=(offer:Offer)=>activeExpiry.value && offer.reward_policy?.renewal==='first_activation' ? 0 : offer.reward_policy?.opening.points ?? 0;
function benefitValue(label:string,offer:Offer) {
  const opening=openingPoints(offer),daily=dailyPoints(offer);
  if(label==='立即到账')return opening ? [count(opening),assetLabel(offer.reward_policy?.opening)].filter(Boolean).join(' ') : offer.reward_policy ? '0' : '—';
  if(label==='每日领取')return daily ? [count(daily),assetLabel(offer.reward_policy?.daily)].filter(Boolean).join(' ') : offer.reward_policy ? '0' : '—';
  if(label==='每月合计'||label==='折合每元'){
    const limit=offer.reward_policy?.daily_limit;
    if(daily && !limit)return '—';
    const total=opening+daily*Math.min(limit ?? 0,offer.duration_days+1);
    if(!total)return '—';
    return label==='每月合计'? count(total) : count(Math.round(total*100/offer.amount_minor));
  }
}
function comparison(offer:Offer){
  const amount=membershipPrototype(offer.name)?.comparisonAmountMinor;
  const missing={value:'—',label:'暂无可比充值档'};
  if(!amount||!offer.reward_policy?.daily_limit||offer.amount_minor<=0)return missing;
  const candidates=comparisonPacks.value.filter(pack=>pack.amount_minor===amount&&pack.points>0);
  if(!candidates.length||candidates.some(pack=>pack.points!==candidates[0].points))return missing;
  const total=openingPoints(offer)+dailyPoints(offer)*Math.min(offer.reward_policy.daily_limit,offer.duration_days+1);
  if(!Number.isSafeInteger(total))return missing;
  const gain=Math.round((total*amount/(offer.amount_minor*candidates[0].points)-1)*100);
  return {value:(gain>=0?'+':'')+gain+'%',label:'比充 ¥'+(amount/100).toLocaleString('zh-CN')};
}
function assetTerms(reward:MembershipRewardPolicy['opening'],start:string) {
  if(reward.bucket==='timed'||reward.bucket==='timed_general'){
    const policy=rewardLimit(timedPolicy.value,reward.bucket);
    const label=assetLabel(reward)+'，下一个北京时间 04:00 到期';
    if(!policy)return label;
    return label+'，最多持有 '+policy.limit+' 电量，'+(policy.overflow==='partial'?'超出部分不发放':'超过上限时无法领取');
  }
  return reward.expiry_days?start+'后 '+reward.expiry_days+' 天有效':assetLabel(reward)||'长期有效';
}
const plans=computed(()=>offers.value.map(offer=>({offer,prototype:membershipPrototype(offer.name)})));
const selected=ref<Offer>(),channel=ref<Channel>(),busy=ref(false),error=ref(''),notice=ref(''),recoveryNotice=ref('');
let noticeTimer:ReturnType<typeof setTimeout>|undefined;
const selectedRenewal=computed(()=>selected.value?.term_mode==='sku_renewal');
const selectedTier=computed(()=>selected.value?tierFor(selected.value.sku):undefined);
const selectedParallel=computed(()=>selected.value?.term_mode==='parallel');
const settlementHeight = ref(0);
const confirmationOpen=ref(false);
const catalogLoading=ref(false),catalogReady=ref(false),catalogError=ref('');
let dailyRewardRead = 0;
const historyLoading=ref(false),historyReady=ref(false),historyError=ref(''),failedCursor=ref('');
const returningOrder=ref<Order>(),returnError=ref('');
const currentOrderId=ref<string>();
const focusedOrderId=computed(()=>currentOrderId.value??props.returnOrder);
const client=paymentClient();
// Old APKs can receive this page long before they can submit a month-card order.
const androidQr=client==='android' && playerPlatform?.membershipQr===true;
function canScan(offer:Offer){
  return offer.channel==='merchant' && offer.channels.includes('wechat') &&
    canScanPayment(client,offer.qr_channels,'wechat') && !offer.pending_payment &&
    Number.isSafeInteger(offer.duration_days) && offer.duration_days>0 &&
    Number.isSafeInteger(offer.revision) && offer.revision>0 &&
    Number.isSafeInteger(offer.amount_minor) && offer.amount_minor>0;
}
const warningAt=ref<string|null>(null),now=ref(Date.now());
const activeExpiry=computed(()=>expiry.value&&Date.parse(expiry.value)>now.value?expiry.value:null);
const confirmationTitle=computed(()=>selectedRenewal.value?(selectedTier.value?'确认续费月卡':'确认购买月卡'):selectedParallel.value?'确认购买月卡':activeExpiry.value?'确认续费会员':'确认开通会员');
// An active membership can only buy the same SKU. Legacy terms without a
// matching sellable SKU still retain their effective date.
const reportedCurrentSku=ref<string|null>();
const currentSku=computed(()=>activeExpiry.value
  ? reportedCurrentSku.value !== undefined ? reportedCurrentSku.value ?? undefined
    : offers.value.find(offer=>offer.purchase_allowed===true)?.sku
  :undefined);
const expiring=computed(()=>activeExpiry.value&&warningAt.value&&Date.parse(warningAt.value)<=now.value);
let expiryTimer:ReturnType<typeof setTimeout>|undefined;
function updateClock(){
  clearTimeout(expiryTimer);
  const previous=now.value;
  now.value=Date.now();
  if(expiry.value && previous<Date.parse(expiry.value) && now.value>=Date.parse(expiry.value) &&
    offers.value.some(offer=>offer.purchase_allowed===false)) void loadCatalog();
  if(activeOrders.value.some(order=>previous<Date.parse(order.expires_at)&&now.value>=Date.parse(order.expires_at)))void loadCatalog();
  const next=[warningAt.value,expiry.value,...activeOrders.value.map(order=>order.expires_at)].filter((value):value is string=>Boolean(value))
    .map(Date.parse).filter(value=>value>now.value).sort((a,b)=>a-b)[0];
  if(next!==undefined)expiryTimer=setTimeout(updateClock,Math.min(next-now.value,2_147_483_647));
}
const attempts=new Map<string,string>();
let generation=0,historyRead=0,returnRead=0;
const visibleOrders=computed(()=>{
  const original=returningOrder.value;
  if(props.inCharging)return [];
  if(!playerPlatform)return orders.value.filter(o=>o.status==='paid'&&!o.merchant_refund_minor&&!o.apple_refunded&&!o.payment_review_pending);
  if(!original)return orders.value;
  return orders.value.some(order=>order.order_id===original.order_id)
    ?orders.value.map(order=>order.order_id===original.order_id?original:order)
    :[original,...orders.value];
});
const shanghai=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'short'});
const formatDate=(value:string)=>shanghai.format(new Date(value));
const money=(minor:number)=>'¥'+(minor/100).toFixed(2);
const channelName=(value:Channel)=>value==='test'?'模拟支付':paymentNames[value];
const orderStatus=(status:string)=>({paid:'已支付',refunded:'已退款',closed:'已关闭',awaiting_payment:'待支付'}[status]??status);

async function loadCatalog(){
  const {current}=viewSession();
  if(!client||catalogLoading.value)return;
  catalogLoading.value=true;catalogReady.value=false;catalogError.value='';
  const read = ++dailyRewardRead;
  timedPolicy.value=undefined;
  void request('/points/timed-rewards').then(state=>{
    if (current() && read===dailyRewardRead) timedPolicy.value=state;
  }).catch(()=>{});
  try{
    const [catalog,packs]=await Promise.all([request('/points/memberships?client='+client+(desktop()?'&alipay_page=1':'')),request('/points/packs?client='+client).catch(()=>undefined)]);
    if(!current())return;
    reportedCurrentSku.value=catalog.current_sku;
    membershipMode.value=catalog.membership_mode;
    dailyPlan.value=catalog.daily_plan===true;
    activeTiers.value=catalog.active_tiers??[];
    ordinary.value=catalog.ordinary;
    comparisonPacks.value=packs?.items??[];
    activeOrders.value=catalog.active_orders??[];
    offers.value=catalog.items;expiry.value=catalog.valid_until;warningAt.value=catalog.warning_at??null;updateClock();
    catalogReady.value=true;
    const quote=selected.value;
    if(quote&&!offers.value.some(offer=>offer.purchase_allowed!==false&&offer.sku===quote.sku&&offer.revision===quote.revision&&(androidQr?canScan(offer)&&offer.amount_minor===quote.amount_minor&&offer.duration_days===quote.duration_days:playerPlatform||channel.value&&offer.channels.includes(channel.value)))){
      selected.value=undefined;
      confirmationOpen.value=false;
      error.value='套餐已更新，请重新选择。';
    }else if(quote){
      selected.value=offers.value.find(offer=>offer.sku===quote.sku&&offer.revision===quote.revision);
    }else if(props.inCharging){
      const first=(!parallel.value&&!bySku.value&&offers.value.find(offer=>offer.sku===currentSku.value&&offer.purchase_allowed!==false&&(playerPlatform||offer.channels.length)))
        || offers.value.find(offer=>offer.purchase_allowed!==false&&(playerPlatform||offer.channels.length));
      if(first)choose(first);
    }
  }catch(cause){
    if(current())catalogError.value=operationError(cause,'会员套餐暂时无法读取，请重试。');
  }finally{
    if(current())catalogLoading.value=false;
  }
}
async function loadHistory(next='',replace=false){
  if(historyLoading.value&&!replace)return;
  const {current}=viewSession(),read=++historyRead;
  const ownsRead=()=>current()&&read===historyRead;
  historyLoading.value=true;historyError.value='';
  try{
    const history=await request(root+'?limit=20'+(playerPlatform?'':'&status=paid')+(next?'&cursor='+encodeURIComponent(next):''));
    if(!ownsRead())return;
    orders.value=next?[...orders.value,...history.items]:history.items;
    cursor.value=history.next_cursor??'';
    historyReady.value=true;
  }catch(cause){
    if(ownsRead()){
      failedCursor.value=next;
      historyError.value=operationError(cause,next?'更早的会员订单暂时无法读取。':'会员订单暂时无法读取。');
    }
  }finally{
    if(ownsRead())historyLoading.value=false;
  }
}
async function load(){
  await Promise.all([loadCatalog(),props.inCharging?undefined:loadHistory('',true)]);
}
async function refreshAfterPayment(){
  const id=focusedOrderId.value;
  await Promise.all([load(),id?loadReturnOrder(id):undefined]);
  emit('settled');
}
// Catalog eligibility and local checkout availability are independent.
function paymentNotice(offer:Offer){
  if(offer.purchase_allowed===false)return '当前有效期内不可选';
  if(androidQr && offer.pending_payment)return '上一笔支付正在确认，请稍后再试。';
  if(androidQr && canScan(offer))return '';
  if(!offer.channels.length)return '暂无可用支付方式';
  return playerPlatform ? '当前应用暂不支持月卡支付' : '';
}
function choose(offer:Offer){
  if(offer.purchase_allowed===false)return;
  selected.value=offer;
  channel.value=androidQr?'wechat':offer.channels[0];
  if(!props.inCharging&&!paymentNotice(offer))confirmationOpen.value=true;
}
function renewCurrent(offer:Offer){
  choose(offer);
  if(!paymentNotice(offer)&&selected.value?.sku===offer.sku)confirmationOpen.value=true;
}
function closeConfirmation(){
  if(busy.value)return;
  confirmationOpen.value=false;
  if(!props.inCharging)selected.value=undefined;
}
const appleRequest=(id:string,receipt:string)=>request('/points/apple-receipts/'+id,'POST',{receipt});
function viewSession(batch=generation){
  const session=businessClient();
  return {account:session?.account.account_id??'',current:()=>batch===generation&&app.authenticated&&!!session&&businessClient()===session};
}
async function sync(order:Order){
  const {status}=await request((order.payment_client==='qr'?'/points/orders':root)+'/'+order.order_id+'/sync','POST');
  return status==='paid'?'会员支付已确认。':orderStatus(status);
}
async function loadReturnOrder(id:string,checkPayment=false){
  const {current}=viewSession(),read=++returnRead;
  const ownsRead=()=>current()&&read===returnRead&&focusedOrderId.value===id;
  returnError.value='';
  const readOrder=async()=>{
    const order:Order=await request('/points/orders/'+id);
    if(order.kind!=='membership')throw new Error('会员订单不可用。');
    return order;
  };
  try{
    const order=await readOrder();
    if(!ownsRead())return;
    returningOrder.value=order;
    if(!playerPlatform&&checkPayment&&order.status==='awaiting_payment'&&order.channel!=='test'){
      await sync(order);
      const updated=await readOrder();
      if(!ownsRead())return;
      returningOrder.value=updated;
      await load();
    }
  }catch{
    if(ownsRead())returnError.value='暂时无法核对原会员订单，请重试。';
  }
}
async function checkout(order:Order){
  const batch=generation;
  if(order.channel==='test'){
    const path=root+'/'+order.order_id;
    let result:Order;
    try{result=await request(path+'/pay-sandbox','POST');}
    catch(cause){
      if(batch!==generation||client!=='h5')throw cause;
      result=await request('/points/orders/'+order.order_id);
      if(result.status!=='paid')throw cause;
    }
    if(client==='h5'&&(result.order_id!==order.order_id||result.channel!=='test'||result.sku!==order.sku||
       result.kind!=='membership'||result.amount_minor!==order.amount_minor||result.payment_review_pending))throw Error('order_mismatch');
    return result.status==='paid'?'模拟支付已确认。':orderStatus(result.status);
  }
  const {account,current}=viewSession(batch);
  const action:Checkout=await request(root+'/'+order.order_id+'/checkout','POST');
  if(!current())return '';
  if('status' in action)return action.status==='paid'?'会员支付已确认。':orderStatus(action.status);
  if('kind' in action&&action.kind==='storekit'){
    const unfinished=(await storekit.unfinished()).items.find(item=>item.order===order.order_id);
    if(!current())return '';
    const result=unfinished?{...unfinished,state:'verified' as const}:await storekit.buy(action);
    if(!current())return '';
    if(result.state==='verified'){
      const confirmed=await confirmStoreKitReceipt({order:order.order_id,...result},account,current,appleRequest);
      if(!current())return '';
      const message=storeKitCheckoutNotice(confirmed,'会员支付已确认。');
      if(confirmed?.finished)return message;
      recoveryNotice.value=message;
      return '';
    }
    return result.state==='pending'?'App Store 正在处理付款。':'已取消本次付款。';
  }
  if(await openCheckout(order.channel,action)==='cancelled')return '已取消本次付款。';
  if('kind' in action&&action.kind==='redirect')return '请在支付渠道完成付款。';
  return sync(order);
}
async function run(action:()=>Promise<string>){
  if(busy.value)return;
  const {current}=viewSession();
  busy.value=true;
  clearTimeout(noticeTimer);
  error.value=notice.value='';
  try{
    const message=await action();
    if(!current())return;
    notice.value=message;
    if(message)noticeTimer=setTimeout(()=>{notice.value='';},5000);
    await refreshAfterPayment();
  }catch(cause){
    if(!current())return;
    const code=(cause as {code?:string}).code?.toUpperCase();
    if(code==='QUOTE_CHANGED'||code==='OFFER_CHANGED'||code==='MEMBERSHIP_RENEWAL_RESTRICTED'){
      selected.value=undefined;
      confirmationOpen.value=false;
      await load();
      if(current())error.value=code==='MEMBERSHIP_RENEWAL_RESTRICTED'?'有效期内仅可续费当前档位。':'套餐已更新，请重新选择。';
    }else{
      error.value=operationError(cause,'暂时无法完成操作，请稍后重试或联系客服。');
      await refreshAfterPayment();
    }
  }finally{
    if(current())busy.value=false;
  }
}
function pendingPayment(){
  if(!selected.value?.pending_payment)return false;
  confirmationOpen.value=false;
  notice.value='上一笔支付正在确认，请稍后再试。';
  void loadCatalog();
  return true;
}
function payWeb(method:'wechat'|'alipay'){
  if(pendingPayment())return;
  channel.value=!androidQr&&selected.value?.channels.includes('test')?'test':method;
  buy();
}
// A lost create reply may be followed by a new price. Never use a click
// confirming the new quote to display a QR for the earlier one.
const previous=ref<{id:string;offer:Offer}>();
watch([()=>selected.value?.sku,confirmationOpen],()=>{previous.value=undefined;});
function buy(resume=previous.value){
  const offer=resume?.offer??selected.value,method=channel.value;
  const {account,current}=viewSession();
  if(androidQr && (method!=='wechat'||!cashier.value))return;
  if(method==='alipay'&&!desktop())return;
  if(busy.value||!offer||paymentNotice(offer)||!method||!offer.channels.includes(method)||!client||!catalogReady.value||!account)return;
  void run(async()=>{
    const qr=(androidQr||client==='h5')&&(method==='wechat'||method==='alipay');
    const quote='xyuno:membership-order:'+JSON.stringify(qr?[account,offer.sku]:[account,offer.sku,offer.revision,method,client]);
    const signature=JSON.stringify([method,offer.revision,offer.amount_minor]);
    let retry=attempts.get(quote);
    try{retry=sessionStorage.getItem(quote)??retry;}catch{/* The component still retains the retry key. */}
    // Until creation is acknowledged, only retry the identical purchase.
    const prior=qr&&retry?JSON.parse(retry):undefined;
    if(resume&&(!prior?.id||prior.id!==resume.id||prior.signature!==signature))throw Error('order_mismatch');
    if(prior&&prior.signature!==signature){
      if(androidQr){
        const [originalMethod,revision,amount_minor]=JSON.parse(prior.signature);
        const original={...offer,revision,amount_minor,duration_days:prior.duration};
        if(originalMethod==='wechat'&&prior.id&&canScan(original)){
          previous.value={id:prior.id,offer:original};
          error.value='上次下单结果未确认，请先核对原订单。';
          return '';
        }
      }
      error.value='上次下单结果未确认，请按原支付方式重试或联系客服。';
      return '';
    }
    const id=(qr?prior?.id:retry)??crypto.randomUUID();
    const saved=qr?JSON.stringify({id,signature,duration:androidQr?offer.duration_days:undefined}):id;
    attempts.set(quote,saved);
    try{sessionStorage.setItem(quote,saved);}catch{/* Keep the in-memory key. */}
    function forget(){
      if(attempts.get(quote)===saved)attempts.delete(quote);
      try{if(sessionStorage.getItem(quote)===saved)sessionStorage.removeItem(quote);}catch{/* Replaying is safe. */}
    }
    const payment=method==='test'?undefined:{channel:method,client:qr?'qr':client};
    const suffix=qr?'?client='+client+(method==='alipay'?'&alipay_page=1':''):'';
    const original=client==='h5'&&method==='test'&&offer.sandbox_order_id;
    let order:Order;
    try{
      order=original?await request('/points/orders/'+original):await request(root+suffix,'POST',{sku:offer.sku,expected_revision:offer.revision,payment},id);
    }catch(cause){
      const code=(cause as {code?:string}).code?.toLowerCase();
      if(current()&&qr&&(code==='offer_changed'||code==='quote_changed'))forget();
      throw cause;
    }
    if(!current())return '';
    if(original&&(order.order_id!==original||order.payment_review_pending))throw Error('order_mismatch');
    if((androidQr||client==='h5')&&(!order.order_id||order.kind!=='membership'||order.channel!==method||
       order.sku!==offer.sku||order.amount_minor!==offer.amount_minor||order.pack_revision!==offer.revision||
       (qr&&order.payment_client!=='qr')))throw Error('order_mismatch');
    if(androidQr && (typeof order.order_id!=='string'||!/^[a-zA-Z0-9_-]{1,200}$/.test(order.order_id)||
       order.membership_duration_days!==offer.duration_days||
       (order.status==='awaiting_payment'&&!order.payment_review_pending&&!Number.isFinite(Date.parse(order.payment_deadline??'')))))
      throw Error('order_mismatch');
    forget();
    if(!current())return '';
    if(!qr)selected.value=undefined;
    confirmationOpen.value=false;
    if(original&&order.status!=='awaiting_payment')return orderStatus(order.status);
    if(qr){
      await cashier.value?.payMembership(order);
      return '';
    }
    if(props.inCharging){
      returnRead++;
      returnError.value='';
      currentOrderId.value=order.order_id;
      returningOrder.value=order;
    }
    return checkout(order);
  });
}
watch(()=>[app.key,app.authenticated],async()=>{
  const batch=++generation;
  reportedCurrentSku.value=undefined;
  membershipMode.value=undefined;activeOrders.value=[];activeTiers.value=[];comparisonPacks.value=[];dailyPlan.value=false;
  offers.value=[];orders.value=[];expiry.value=warningAt.value=null;cursor.value='';updateClock();
  selected.value=returningOrder.value=undefined;attempts.clear();
  confirmationOpen.value=false;
  catalogReady.value=historyReady.value=catalogLoading.value=historyLoading.value=busy.value=false;
  error.value=notice.value=recoveryNotice.value=catalogError.value=historyError.value=returnError.value=failedCursor.value='';
  if(!app.authenticated)return;
  await load();
  if(batch!==generation)return;
  if(batch===generation)await recover();
},{immediate:true});
watch(()=>[props.returnOrder,app.key,app.authenticated] as const,([id,,authenticated])=>{
  returnRead++;
  currentOrderId.value=returningOrder.value=undefined;returnError.value='';
  if(authenticated&&id)void loadReturnOrder(id,true);
},{immediate:true});
async function recover(){
  if(client!=='ios'||!app.authenticated||busy.value)return;
  const {account,current}=viewSession();
  busy.value=true;
  try{
    const result=await recoverStoreKitReceipts(account,current,appleRequest);
    if(!current())return;
    recoveryNotice.value=storeKitRecoveryNotice(result);
    if(result.recovered||result.pending)await load();
  }catch{if(current())recoveryNotice.value=storeKitPendingNotice;}
  finally{if(current())busy.value=false;}
}
async function refreshOrders(){
  const batch=generation;
  await Promise.all([load(),focusedOrderId.value?loadReturnOrder(focusedOrderId.value):undefined]);
  if(batch===generation)await recover();
}
const refresh=()=>{
  updateClock();
  if(app.authenticated&&!busy.value&&!document.hidden){
    void refreshOrders();
  }
};
const restored=(event:PageTransitionEvent)=>{if(event.persisted)refresh();};
onMounted(()=>{
  desktopWidth.addEventListener('change',resize);
  window.addEventListener('pageshow',restored);
  document.addEventListener('visibilitychange',refresh);
  window.addEventListener('xyuno-storekit-update',refresh);
});
onBeforeUnmount(()=>{
  generation++;
  clearTimeout(expiryTimer);
  clearTimeout(noticeTimer);
  desktopWidth.removeEventListener('change',resize);
  window.removeEventListener('pageshow',restored);
  document.removeEventListener('visibilitychange',refresh);
  window.removeEventListener('xyuno-storekit-update',refresh);
});
</script>

<template>
  <section class="stack" :class="{ 'commerce-membership commerce-purchase': inCharging }"
    :style="{ '--commerce-settlement-height': settlementHeight + 'px' }" aria-label="会员中心">
    <PointsPurchase v-if="!playerPlatform || androidQr" ref="cashier" mode="membership" @activated="refreshAfterPayment" />
    <p v-if="expiring"  class="status-banner" role="status">{{ playerPlatform ? '会员即将到期。' : '会员即将到期，可在下方续费。' }}</p>
    <article v-if="!inCharging" class="glass product-card">
      <h2>会员权益</h2>
      <p v-if="catalogReady">{{ activeExpiry ? '会员有效期至 ' + formatDate(activeExpiry) : '当前未开通会员' }}</p>
      <p>有效期内，个人名片显示会员身份。</p>
      <button v-if="catalogReady" type="button" class="button quiet"
        @click="navigate({ page: 'profile', tab: dailyPlan?'activity':'walletRewards' })">{{ dailyPlan?'去签到':'去每日奖励' }}</button>
    </article>
    <p v-if="catalogLoading" role="status">正在读取会员套餐…</p>
    <p v-if="catalogError" role="alert">{{ catalogError }} <button class="button quiet" type="button" @click="loadCatalog">重试套餐</button></p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="recoveryNotice" role="status">{{ recoveryNotice }}</p>
    <p v-if="error && !confirmationOpen" role="alert">{{ error }}</p>

    <h2 v-if="!inCharging">会员套餐</h2>
    <p v-if="catalogReady && !offers.length">当前没有可售套餐。</p>
    <div v-if="inCharging && offers.length" class="product-grid membership-offers" role="group" aria-label="会员套餐">
      <article v-for="{ offer, prototype } in plans" :key="offer.sku" class="glass product-card membership-plan"
        :class="{ 'is-selected': selected?.sku === offer.sku }">
        <button type="button" class="membership-offer"
          :aria-pressed="selected?.sku === offer.sku" :disabled="busy || !catalogReady || offer.purchase_allowed === false" @click="choose(offer)">
          <span class="membership-offer-heading">
            <span class="membership-offer-icon"><Zap :size="18" aria-hidden="true" /></span>
            <span class="membership-plan-name">
              <strong>{{ offer.name }}</strong>
              <small>{{ prototype?.subtitle ?? (offer.duration_days + ' 天有效 · 主动续费') }}</small>
            </span>
            <span class="membership-plan-markers">
              <span v-if="bySku ? !!tierFor(offer.sku) : parallel ? activeFor(offer.sku).length : currentSku === offer.sku" class="membership-current-badge">{{ bySku || parallel ? "已生效" : "当前" }}</span><span v-if="selected?.sku === offer.sku">已选</span>
              <Check v-if="selected?.sku === offer.sku" :size="18" aria-hidden="true" />
            </span>
          </span>
          <span class="membership-offer-price"><strong>{{ money(offer.amount_minor) }}</strong> <small>/ {{ offer.duration_days === 30 ? '月' : offer.duration_days + ' 天' }}</small></span>
          <span class="membership-plan-terms membership-plan-terms--prototype">
            <span><strong>{{ count(openingPoints(offer)) }}</strong><small>立即到账</small></span>
            <span><strong>{{ count(dailyPoints(offer)) }}</strong><small>{{ tierFor(offer.sku) ? '续费后日领' : '本档日领' }}</small></span>
            <span v-if="offer.free_unlimited"><strong>不限轮次</strong><small>FREE 不扣电</small></span>
            <span v-else><strong>{{ comparison(offer).value }}</strong><small>{{ comparison(offer).label }}</small></span>
          </span>
          <span v-if="paymentNotice(offer)" class="muted">{{ paymentNotice(offer) }}</span>
        </button>
        <div v-if="bySku ? !!tierFor(offer.sku) : !parallel && currentSku === offer.sku && activeExpiry" class="membership-plan-current">
          <span>生效中<template v-if="tierFor(offer.sku)"> · 当前日领 {{ count(tierFor(offer.sku)!.daily_points) }}</template> · {{ formatDate(tierFor(offer.sku)?.expires_at ?? activeExpiry!) }} 到期</span>
          <button v-if="!paymentNotice(offer)" type="button" class="button quiet" :disabled="busy || !catalogReady" @click="renewCurrent(offer)">续费</button>
        </div>
      </article>
    </div>
    <p v-if="!bySku && !parallel && inCharging && catalogReady && !currentSku" class="muted">{{ activeExpiry ? '会员有效期至 ' + formatDate(activeExpiry) : '当前未开通会员' }}</p>
    <div v-if="!inCharging" class="product-grid">
      <article v-for="offer in offers" :key="offer.sku" class="product-card glass">
        <h3>{{ offer.name }}</h3>
        <p>{{ money(offer.amount_minor) }} · {{ offer.duration_days }} 天</p>
        <button type="button" class="button primary" :disabled="busy || !catalogReady || !!paymentNotice(offer)" @click="choose(offer)">
          {{ paymentNotice(offer) || (offer.term_mode==='sku_renewal' ? (tierFor(offer.sku) ? '续费' : '购买月卡') : offer.term_mode==='parallel' ? '购买月卡' : activeExpiry ? '续费' : '开通会员') }}
        </button>
      </article>
    </div>
    <article v-if="inCharging && catalogReady && offers.length" class="glass commerce-card stack">
      <h2>全部权益</h2>
      <div class="membership-table-wrap">
        <table class="membership-benefits">
          <thead>
            <tr>
              <th scope="col">权益</th>
              <th scope="col">普通用户</th>
              <th v-for="{ offer, prototype } in plans" :key="offer.sku" scope="col" :class="{ 'membership-current-column': bySku ? !!tierFor(offer.sku) : parallel ? activeFor(offer.sku).length > 0 : currentSku === offer.sku }">{{ prototype?.title ?? offer.name }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="dailyPlan">
              <th scope="row">FREE</th><td>每日自动 {{ ordinary?.free_rounds??20 }} 次</td>
              <td v-for="offer in offers" :key="offer.sku">{{ offer.free_unlimited?'不限轮次':'每日自动 '+(ordinary?.free_rounds??20)+' 次' }}</td>
            </tr>
            <tr v-for="row in membershipPrototypeBenefits" :key="row.label">
              <th scope="row">{{ row.label }}</th>
              <td v-if="ordinary && row.label==='立即到账'">{{ count(ordinary.opening) }}</td>
              <td v-else-if="ordinary && row.label==='每日领取'">{{ count(ordinary.daily) }}</td>
              <td v-else>{{ row.free }}</td>
              <td v-for="offer in offers" :key="offer.sku">
                {{ benefitValue(row.label,offer) ?? membershipPrototypeValue(row,offer.name) }}
              </td>
            </tr>
            <tr><th scope="row">会员身份</th><td>—</td><td v-for="offer in offers" :key="offer.sku">{{ offer.benefits?.includes('membership_badge') ? '有效期内显示' : '—' }}</td></tr>
          </tbody>
        </table>
      </div>
      <p class="membership-table-note">每个会话可保存 20 个存档，原有聊天和重写权限保持不变。</p>
      <p class="membership-table-note">普通用户栏列出注册赠电和每日签到金额。每档月卡按单独开通、每天领满计算合计，续费后的日领额度从新期限开始生效。</p>
      <p v-if="dailyPlan" class="membership-table-note">普通用户每日自动获得 FREE 次数，自动压缩不计次，对话和手动重建记忆各用 1 次，不扣电量。付费会员生效期间免签到、不限次。</p>
      <p v-if="ordinary?.opening && timedPolicy?.rewards?.sources?.registration" class="membership-table-note">注册赠电 · {{ rewardTerms(timedPolicy.rewards.sources.registration) }}</p>
      <p v-if="ordinary?.daily && (dailyPlan || timedPolicy?.rewards?.sources?.checkin)" class="membership-table-note">每日签到 · {{ dailyPlan ? '限时通用' : rewardTerms(timedPolicy?.rewards?.sources?.checkin) }}</p>
    </article>
    <article v-if="inCharging && catalogReady && offers.length" class="glass commerce-card stack">
      <h2>{{ dailyPlan?'每日签到':'每日领取说明' }}</h2>
      <ul class="membership-claim-notes">
        <li v-if="dailyPlan">开通和续费赠电永久有效。普通用户和会员签到领取的电量均在下一个北京时间 04:00 到期。</li>
        <li v-if="dailyPlan">{{ dailyTerms }}</li>
        <li v-if="selectedRenewal">同档续费顺延到期时间，不叠加该档日领额度。</li>
        <li>北京时间每日 04:00 刷新，限时电量在下一个 04:00 到期。</li>
        <li>会员到期不影响已有存档和身份面具。</li>
      </ul>
      <button v-if="dailyPlan" type="button" class="button quiet" @click="navigate({page:'profile',tab:'activity'})">去签到</button>
    </article>
    <CommerceSettlement v-if="inCharging && selected && !paymentNotice(selected)" class="membership-settlement" @measure="settlementHeight = $event">
      <p><small>已选 {{ selected.name }}</small><br /><strong>{{ money(selected.amount_minor) }}</strong> · {{ selected.duration_days }} 天</p>
      <button type="button" class="button primary" :disabled="busy || !catalogReady"
        @click="!pendingPayment() && (confirmationOpen = true)">{{ selectedRenewal ? (selectedTier ? '立即续费' : '立即购买') : selectedParallel ? '立即购买' : activeExpiry ? '立即续费' : '立即开通' }}</button>
    </CommerceSettlement>
    <component :is="inCharging ? CommerceSheet : 'div'" v-if="selected && !paymentNotice(selected) && confirmationOpen"
      :label="confirmationTitle" :centered="inCharging" :close-disabled="inCharging ? busy : undefined" @close="closeConfirmation">
    <form class="stack" :class="inCharging ? 'commerce-confirmation' : 'product-card glass'" @submit.prevent="client!=='h5' && buy()">
      <h3 :autofocus="inCharging" :tabindex="inCharging ? -1 : undefined">{{ confirmationTitle }}</h3>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="selected.channels.includes('test')" class="muted">本单使用测试支付，点击任一方式直接开通，不会实际扣款。</p>
      <dl class="commerce-receipt">
        <div><dt>套餐</dt><dd>{{ selected.name }}</dd></div>
        <div><dt>有效期</dt><dd>{{ selected.duration_days }} 天</dd></div>
        <div v-if="selected.free_unlimited"><dt>FREE</dt><dd>本单生效期间不限轮次，含记忆整理，不扣电，无需签到</dd></div>
        <div v-if="selected.benefits?.includes('membership_badge')">
          <dt>会员标识</dt><dd>有效期内显示</dd>
        </div>
        <template v-if="selected.reward_policy">
          <div><dt>开通赠电</dt><dd>{{ count(openingPoints(selected)) }} 电量</dd></div>
          <div v-if="selected.reward_policy.opening.points"><dt>赠电条件</dt><dd>{{ selected.reward_policy.renewal==='each_payment'?'每笔付款确认时发放':'仅付款确认时无有效会员期限可获赠' }}，{{ assetTerms(selected.reward_policy.opening,'付款') }}</dd></div>
          <div v-if="dailyPoints(selected)"><dt>会员日领</dt><dd>{{ count(dailyPoints(selected)) }} 电量 / 天，{{ dailyPlan?'随签到领取':'每日领取' }}<span v-if="selected.reward_policy.daily_limit">，每单最多 {{ selected.reward_policy.daily_limit }} 次</span>，{{ assetTerms(selected.reward_policy.daily,'领取') }}</dd></div>
          <div v-else><dt>会员日领</dt><dd>0 电量 / 天</dd></div>
        </template>
        <div v-else-if="selected.daily_claim">
          <dt>模拟日领</dt><dd>{{ selected.daily_claim.points.toLocaleString('zh-CN') }} 电量 / 天</dd>
        </div>
        <div><dt>应付</dt><dd>{{ money(selected.amount_minor) }}</dd></div>
      </dl>
      <label v-if="playerPlatform && !androidQr && selected.channels.length > 1" class="field">支付方式
        <select v-model="channel" :disabled="busy">
          <option v-for="item in selected.channels" :key="item" :value="item">{{ channelName(item) }}</option>
        </select>
      </label>
      <p v-if="selectedRenewal" class="muted">{{ selectedTier ? "本次续费顺延该档到期时间，不叠加该档日领额度。" : "付款确认后本档月卡生效，与其他档位独立计期。" }}有效期 {{ selected.duration_days }} 天，到期不自动扣款。</p><p v-else-if="selectedParallel" class="muted">本笔月卡付款确认后独立生效，有效期 {{ selected.duration_days }} 天。到期不自动扣款。</p><p v-else class="muted">本次{{ activeExpiry ? '续费' : '开通' }} {{ selected.duration_days }} 天，到期不自动扣款。续费需你主动操作。</p>
      <p v-if="dailyPlan" class="muted">{{ dailyTerms }}</p>
      <p>月卡开通和续费支付后不支持退款。已购权益可使用至到期。</p>
      <div v-if="client==='h5'" class="membership-payments">
        <button v-for="method in (['alipay','wechat'] as const)" :key="method" type="button"
          class="button primary" :disabled="busy || !catalogReady || !(selected.channels.includes('test')||(selected.channels.includes(method)&&(method!=='alipay'||wide)))"
          @click="payWeb(method)">{{ method==='alipay'?'支付宝':'微信支付' }}</button>
      </div>
      <button v-else-if="previous" type="submit" class="button primary" :disabled="busy || !catalogReady">核对原订单 · {{ money(previous.offer.amount_minor) }} · {{ previous.offer.duration_days }} 天</button>
      <button v-else type="submit" class="button primary" :disabled="busy || !catalogReady">{{ androidQr ? '微信支付' : '确认下单' }}</button>
      <button type="button" class="button quiet" :disabled="busy" @click="closeConfirmation">取消</button>
    </form>
    </component>

    <template v-if="!inCharging">
      <h2>会员订单</h2>
      <p v-if="historyLoading" role="status">正在读取会员订单…</p>
      <p v-if="historyError" role="alert">{{ historyError }}
        <button type="button" class="button quiet" @click="loadHistory(failedCursor)">重试订单</button>
      </p>
      <p v-if="historyReady && !visibleOrders.length">暂无会员订单。</p>
    </template>
    <p v-if="returnError && focusedOrderId" role="alert">{{ returnError }}
      <button type="button" class="button quiet" @click="loadReturnOrder(focusedOrderId, true)">重试原会员订单</button>
    </p>
    <article v-for="order in visibleOrders" :key="order.order_id" class="product-card glass">
      <h3>{{ order.pack_name }}</h3>
      <p>{{ money(order.amount_minor) }} · {{ channelName(order.channel) }} · {{ orderStatus(order.status) }}</p>
      <p v-if="!inCharging">订单编号 {{ order.order_id }}</p>
      <p>{{ formatDate(order.created_at) }} · {{ order.membership_duration_days }} 天</p>
      <p v-if="order.membership_expires_at">权益到期 {{ formatDate(order.membership_expires_at) }}</p>
      <template v-if="order.membership_rewards">
        <p>实际开通赠电 {{ count(order.membership_rewards.opening_points) }} 电量</p>
        <p v-if="order.membership_rewards.opening_grant_id">赠电编号 {{ order.membership_rewards.opening_grant_id }}</p>
        <p>本单已领 {{ count(order.membership_rewards.daily_points) }} · 已冲正 {{ count(order.membership_rewards.recovered_points) }} · 发放净额 {{ count(order.membership_rewards.net_points) }}</p>
      </template>
      <p v-if="order.apple_refunded || order.merchant_refund_minor">原路已退 {{ money(order.apple_refunded ? order.amount_minor : order.merchant_refund_minor!) }}</p>
      <button v-if="!playerPlatform && order.status === 'awaiting_payment' && (order.channel === 'test' || order.payment_client === client)"
        class="button quiet" :disabled="busy" @click="run(() => checkout(order))">继续支付</button>
      <button v-if="!playerPlatform && order.status === 'awaiting_payment' && order.channel !== 'test'"
        class="button quiet" :disabled="busy" @click="run(() => sync(order))">查询支付结果</button>
    </article>
    <button v-if="!inCharging" type="button" class="button quiet" @click="navigate('supportTickets')">我的工单</button>
    <button v-if="!inCharging && cursor" class="button quiet" :disabled="busy || historyLoading" @click="loadHistory(cursor)">加载更多</button>
  </section>
</template>

<style scoped>
.membership-payments { display:grid;grid-template-columns:1fr 1fr;gap:12px; }
.membership-payments .button:first-child { background:#2762dc;color:white; }
.membership-payments .button:last-child { background:#07865d;color:white; }
.membership-plan {
  display: grid;
  gap: 10px;
  padding: 20px;
  margin: 0;
  border-radius: 23px;
}
@media (max-width: 600px) {
  .membership-plan { padding: 16px; }
}
.membership-plan.is-selected { outline: 1px solid var(--accent); }
.membership-plan .membership-offer {
  grid-template-columns: minmax(0, 1fr);
  justify-items: stretch;
  padding: 0;
  border: 0;
  background: transparent;
}
.membership-plan .membership-offer[aria-pressed='true'] { outline: none; }
.membership-plan .membership-offer:focus-visible { outline: 2px solid var(--accent); }
.membership-plan-name, .membership-plan-terms > span { display: grid; gap: 3px; }
.membership-plan small, .membership-plan-current { font-size: var(--text-12); color: var(--muted); }
.membership-plan-terms {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 72px), 1fr));
  gap: 8px;
  font-size: var(--text-13);
}
.membership-plan .membership-offer-icon {
  display: inline-flex;
  width: auto;
  height: auto;
  border: 0;
  border-radius: 0;
  background: transparent;
}
.membership-plan-terms--prototype {
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: start;
  padding-block: 8px;
  text-align: start;
}
.membership-plan-terms--prototype strong { font-size: var(--text-15); font-variant-numeric: tabular-nums; }
.membership-plan-current .button { flex: none; min-width: 45px; }
.membership-plan-markers { display: flex; align-items: center; gap: 6px; color: var(--accent); }
.membership-table-note, .membership-claim-notes { color: var(--muted); font-size: var(--text-12); line-height: 1.55; }
.membership-claim-notes { margin: 0; padding-inline-start: 1.2em; display: grid; gap: 4px; }
.membership-current-badge { color: var(--accent); font-size: var(--text-12); }
.membership-current-column { color: var(--accent); }
.membership-plan-current {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}
.membership-table-wrap { min-width: 0; overflow-x: auto; }
.membership-benefits {
  width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
  font-size: var(--text-13);
}
.membership-benefits :is(th, td) {
  padding: 8px 4px;
  text-align: start;
  vertical-align: top;
  overflow-wrap: anywhere;
}
.membership-benefits tbody tr {
  border-top: 1px solid var(--border);
}
</style>
