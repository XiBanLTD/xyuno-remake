<script setup lang="ts">
import { playerPlatform } from '../../../../packages/web-shared/src/services/player-platform';
import {formatWalletAmount,walletAmountMicros,walletAmountDecimal,walletAmountSchema,walletAmountInput} from '../services/commerce-contract';
import '../styles/charging-cards.css';
import '../styles/wechat-checkout.css';
import { pointPackDisplayName } from '../services/point-display';
import {computed,onBeforeUnmount,onMounted,ref,watch} from 'vue';
import {canContinuePayment,canScanPayment,confirmStoreKitReceipt,recoverStoreKitReceipts,openCheckout,paymentClient,paymentNames,storekit,storeKitCheckoutNotice,storeKitPendingNotice,storeKitRecoveryNotice,type Checkout,type PaymentChannel} from '../services/payment';
import {Check, CircleAlert, Clock3, CreditCard, ReceiptText, Zap} from '@lucide/vue';
import CommerceSettlement from './CommerceSettlement.vue';
import CommerceSheet from './CommerceSheet.vue';
import {PaymentQr,validAlipayPage,type AlipayPage} from '../services/payment-qr';
import {app,businessClient,currentNavigationEntry,navigate,uid} from '../../../../packages/web-shared/src/store';
import {clearSessionUi,readSessionUi,writeSessionUi} from '../../../../packages/web-shared/src/services/session-ui';
import {merchantPayments} from '../../../../packages/web-shared/src/v1023';
import {operationError} from '../../../../packages/web-shared/src/services/error-feedback';
import {productRequest as request} from '../../../../packages/web-shared/src/services/product';

const props=defineProps<{mode?:'catalog'|'history'|'membership'}>();
const emit=defineEmits<{balance:[value:string];activated:[]}>();
type Channel=PaymentChannel|'test';
type Pack={sandbox_order_id?:string;sku:string;revision:number;name:string;amount_minor:number;points:number;bonus_points:number;
 first_recharge?:boolean;regular_bonus_points?:number;
 channel:'merchant'|'test';alipay_page?:boolean;channels?:PaymentChannel[];qr_channels?:PaymentChannel[];qr_only_channels?:PaymentChannel[]};
type Order={payment_deadline?:string;pack_revision?:number;bonus_points?:number;first_recharge?:boolean;order_id:string;sku:string;pack_name:string|null;channel:Channel;status:string;kind?:'membership'|'legacy';legacy_snapshot?:{points?:string;price?:string};payment_client?:string;payment_review_pending?:boolean; amount_minor?:number; payer_total_minor?:number; points?:number; created_at?:string; membership_expires_at?:string|null; membership_rewards?:{opening_points:number;net_points:string|number}; merchant_refund_minor?:number; apple_refunded?:boolean; credited_points?:string|null; repaid_shortfall_points?:string; reclaimed_principal_points?:string; refund_accounting_pending?:boolean};
type OrderReference = {sku?:string;pack_revision?:number;payment_deadline?:string;membership_duration_days?:number} & Pick<Order, 'order_id' | 'channel' | 'first_recharge' | 'amount_minor' | 'payment_client'>;
type PendingRecharge = OrderReference & Pick<Order,'payment_review_pending'|'points'|'bonus_points'>;
type PaymentIssue = { retryCode?:boolean; kind: 'cancelled' | 'closed' | 'pending'; order: OrderReference };
const root='/points/orders';
const savedSelectionSection = 'charging-help-selection';
type SavedSelection = { entry:string; sku:string; revision:number; first?:boolean };
const client=paymentClient();
const desktopQuery='?client=h5&alipay_page=1';
function desktopPage(){
 return !playerPlatform && client==='h5' && window.matchMedia('(min-width: 768px)').matches &&
  /Windows NT|Macintosh|X11|CrOS/i.test(navigator.userAgent) &&
  !/Android|iPhone|iPad|Mobile|MicroMessenger|AlipayClient|WebView|; wv\b/i.test(navigator.userAgent);
}
const firstRechargeUsed=ref<boolean>();
const firstRechargeOffer=ref<Pack>();
const usedFirstRecharge=ref<Pack>();
const firstRechargePending=ref<PendingRecharge>();
// The receipt can outlive its dialog. A catalog snapshot cannot release it.
const firstReceipt=ref<'checking'|'confirmed'>();
const firstQueryOnly=computed(()=>firstReceipt.value==='checking'||firstRechargePending.value?.payment_review_pending);
const pendingPacks=ref<Order[]>([]);
const confirmedFirst=new Map<string,string|undefined>();
const dailyPlan=ref(false);
// Keep the displayed catalog separate from the quotes eligible for new orders.
const displayed=ref<Pack[]>();
const featured=computed(()=>displayed.value ? displayed.value.find(p=>p.first_recharge) : firstRechargeOffer.value);
const grid=computed(()=>displayed.value?.filter(p=>p!==featured.value) ?? packs.value);
const firstRechargeSelected=computed(()=>!!featured.value&&selected.value?.sku===featured.value.sku);
const packs=ref<Pack[]>([]),orders=ref<Order[]>([]),cursor=ref<string|null>(null);
const confirmOpen=ref(false);
const largeConfirmation=ref<{revision:number;shortfallCap:number|string}>();
const largePolicy=ref<{threshold_minor:number|null;revision:number}>();
const paidOrder=ref<OrderReference>();
const paidReceipt=ref<{amountMinor?:number;payerTotalMinor?:number;credited?:string;repaid?:string;balance?:string}>({});
const receiptLoading=ref(false);
const availableIncrease=computed(()=>{
 const {credited,repaid}=paidReceipt.value;
 if(credited===undefined||repaid===undefined)return;
 const net=walletAmountMicros(credited)-walletAmountMicros(repaid);
 if(net>=0n)return formatWalletAmount(walletAmountDecimal(net));
});
const paymentIssue=ref<PaymentIssue>();
const useResultSheet=computed(()=>!!props.mode || !!app.route.id);
const issueCopy = {
 cancelled: { title: '支付已取消', text: '可继续支付这笔原订单。', action: '再试一次' },
 closed: { title: '支付失败', text: '原订单已关闭。重新选择档位后，仍需确认下单。', action: '再试一次' },
 pending: { title: '支付结果待确认', text: '请先核对原订单的支付结果。', action: '查询原订单' },
};
const selected=ref<Pack>(),channel=ref<Channel>(),scan=ref(false),busy=ref(false);
const settlementHeight = ref(0);
const catalogLoading=ref(false),catalogReady=ref(false),catalogError=ref('');
type HistoryWindow={window:string;earlier_window:string|null;from:string;through:string;total:number};
const historyWindow=ref<HistoryWindow>(),failedWindow=ref<string>();
const historyLoading=ref(false),historyReady=ref(false),historyError=ref(''),failedCursor=ref<string>();
const walletLoading=ref(false),walletError=ref(''),shortfall=ref<bigint>();
const shortfallCap=computed(()=>{
 if(!selected.value||shortfall.value===undefined)return;
 const principal=BigInt(selected.value.points-selected.value.bonus_points)*1000000n;
 return walletAmountInput(walletAmountDecimal(shortfall.value<principal?shortfall.value:principal));
});
const hasShortfallCap=computed(()=>shortfallCap.value!==undefined&&walletAmountMicros(String(shortfallCap.value))>0n);
const error=ref(''),notice=ref(''),recoveryNotice=ref('');
type PaymentCode = {
 url:string; expires:string; channel:PaymentChannel; order:OrderReference;
 pack?:Pack; reviewing?:boolean; alipayPage?:boolean;
};
const qr=ref<PaymentCode>();
const android=!!playerPlatform;
const androidMembership=android&&props.mode==='membership';
const webCatalog=()=>props.mode==='catalog'&&(client==='h5'||android);
const androidOrder=(order:Partial<OrderReference>)=>typeof order.order_id==='string'&&order.channel==='wechat'&&order.payment_client==='qr'&&
 /^[a-zA-Z0-9_-]{1,200}$/.test(order.order_id);
const androidPack=(pack:Pack)=>pack.channel==='merchant'&&pack.channels?.includes('wechat')&&
 canScanPayment(client,pack.qr_channels,'wechat');
const webPayment=(order:OrderReference)=>android?androidOrder(order):client==='h5'&&(order.channel==='wechat'||order.channel==='alipay');
const webFirstPending=computed(()=>!!firstRechargePending.value&&webPayment(firstRechargePending.value));
function scanOffer(pack:Pack){
 if(android)return webCatalog()&&androidPack(pack);
 return webCatalog() && pack.channel==='merchant' &&
  ((pack.channels?.length===1 && pack.channels[0]==='wechat' && canScanPayment(client,pack.qr_channels,'wechat')) ||
    (pack.alipay_page===true && !!pack.channels?.includes('alipay') && pack.channels.every(method=>
      (method==='wechat'||method==='alipay')&&pack.qr_only_channels?.includes(method)&&canScanPayment(client,pack.qr_channels,method))));
}
const scanPack=computed(()=>selected.value && scanOffer(selected.value) ? selected.value : undefined);
const testPack=computed(()=>webCatalog()&&!android&&selected.value?.channel==='test' ? selected.value : undefined);
const orderSummary=computed(()=>qr.value?.reviewing ? qr.value.pack : confirmOpen.value ? testPack.value??scanPack.value : undefined);
function offers(method:'alipay'|'wechat'){
 if(android&&method!=='wechat')return false;
 return qr.value ? qr.value.channel===method : !!testPack.value||!!scanPack.value?.channels?.includes(method);
}
function payScan(method:'alipay'|'wechat'){
 if(busy.value||!offers(method))return;
 // Either button confirms the same sandbox order. Never select a real channel here.
 if(!qr.value&&testPack.value)return buy();
 if(method==='alipay'&&!desktopPage()){
  if(qr.value)dismissCode();
  notice.value='请在电脑网页中查看支付宝付款码。';
  return;
 }
 if(qr.value?.reviewing){
  // Keep the same code, order and absolute expiry. A new view invalidates stale reads.
  qr.value={...qr.value,reviewing:false};
  return;
 }
 if(!scanPack.value)return;
 channel.value=method;
 buy();
}
function leaveCode(){
 const shown=qr.value;
 if(shown?.pack){
  qr.value={...shown,reviewing:true};
 }else qr.value=undefined;
}
function dismissCode(){
 if(client==='h5')notice.value='';
 else if(qr.value?.pack)notice.value='可在充电记录中查询原订单。';
 qr.value=undefined;
}
const channels=(pack:Pack):Channel[]=>pack.channel==='test'?['test']:
 android?(androidPack(pack)?['wechat']:[]):pack.channels??[];
function samePaymentOptions(quote:Pack,latest:Pack){
 if(!webCatalog())return true;
 if(quote.alipay_page!==latest.alipay_page)return false;
 const before=channels(quote),after=channels(latest);
 if(android&&(quote.amount_minor!==latest.amount_minor||quote.points!==latest.points||quote.bonus_points!==latest.bonus_points))return false;
 return quote.channel===latest.channel&&before.length===after.length&&before.every(method=>
  after.includes(method)&&(method==='test'||(
   canScanPayment(client,quote.qr_channels,method)===canScanPayment(client,latest.qr_channels,method)&&
   !!quote.qr_only_channels?.includes(method)===!!latest.qr_only_channels?.includes(method))));
}
const channelLabel=(value:Channel)=>value==='test'?'模拟支付':paymentNames[value];
const conditionalGift=(pack:Pack)=>pack.channel==='merchant'&&pack.first_recharge;
const repeatPoints=(pack:Pack)=>pack.points-pack.bonus_points+(pack.regular_bonus_points??0);
const isDoubleRecharge = (pack: Pack) => pack.bonus_points > 0 && pack.bonus_points * 2 === pack.points;
const pointsPerYuan = (pack: Pack) => Math.round(100 * pack.points / pack.amount_minor).toLocaleString('zh-CN');
const compactPrice = (minor: number) => '¥' + (minor / 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
function packDescription(pack: Pack) {
 const title = pointPackDisplayName(pack.name);
 const name = title.replace(/[,，\s]/g, '') === pack.points + '电量' ? '' : title;
 const bonus = pack.bonus_points ? (pack.first_recharge?'首充送 ':'普通送 ') + pack.bonus_points.toLocaleString('zh-CN') : '';
 return [name, '充值 '+(pack.points-pack.bonus_points).toLocaleString('zh-CN'), bonus].filter(Boolean).join(' · ');
}
const points=(value:string)=>formatWalletAmount(value);
const positive=(value?:string|null):value is string=>typeof value==='string'&&walletAmountSchema.safeParse(value).success&&walletAmountMicros(value)>0n;
const refundedCash=(order:Order)=>order.apple_refunded?order.amount_minor:order.merchant_refund_minor;
const statuses:Record<string,string>={paid:'已到账',refunded:'已退款',closed:'已关闭',awaiting_payment:'待支付'};
function hasHistoryCredit(order:Order):order is Order&{credited_points:string}{
 return order.kind!=='membership'&&order.kind!=='legacy'&&!order.payment_review_pending&&
  (order.status==='paid'||order.status==='refunded')&&positive(order.credited_points);
}
function historyStatus(order:Order){
 if(order.kind==='legacy')return ({pending:'待处理',paid:'已支付',refunded:'已退款',cancelled:'已取消'} as Record<string,string>)[order.status]??order.status;
 if(order.payment_review_pending)return webPayment(order)?'原付款待核对，请联系客服':'原付款待核对';
 if(order.status==='paid'&&(order.kind==='membership'||(props.mode==='history'&&!hasHistoryCredit(order))))return '已支付';
 return statuses[order.status];
}
let generation=0;
let historyRequest=0;
let receiptRequest=0;
let readingQr: typeof qr.value;

function reconcileFirstRecharge(offer?:Pack,incoming?:PendingRecharge){
 if(firstReceipt.value==='confirmed'){
  if(!offer&&!incoming)firstRechargeUsed.value=true;
  else firstReceipt.value=undefined;
 }
 const original=firstRechargePending.value;
 // An older catalog can still advertise the offer after checkout. Keep the
 // order and its quoted amount until the order itself reaches a final state.
 if(original&&webPayment(original)){
  if(incoming?.order_id===original.order_id&&(incoming.payment_review_pending||conflictingReply(original,incoming))){
   firstRechargePending.value={...original,payment_review_pending:true};
  }else if(incoming?.order_id===original.order_id){
   firstRechargePending.value={...incoming,...original};
  }
 }else firstRechargePending.value=incoming;
 const pending=firstRechargePending.value;
 firstRechargeOffer.value=pending||(android&&(!offer||!channels(offer).length))?undefined:offer;
}

let catalogRead=0;
async function loadCatalog(replace=false){
 if((catalogLoading.value&&!replace)||!client)return;
 const {account,current}=viewSession(),read=++catalogRead;
 const ownsRead=()=>current()&&read===catalogRead;
 catalogLoading.value=true;catalogReady.value=false;catalogError.value='';
 try{
  const query=new URLSearchParams({client});
  if(props.mode==='catalog')query.set('first_recharge','1');
  if(webCatalog()&&desktopPage())query.set('alipay_page','1');
  const catalog=await request('/points/packs?'+query);
  if(!ownsRead())return;
  const previousFirstOffer=firstRechargeOffer.value;
  if(webCatalog()&&!android){
   const first=catalog.first_recharge?.offer;
   displayed.value=catalog.display??[...(first?[{...first,first_recharge:true}]:[]),...catalog.items];
   displayed.value=displayed.value?.filter(p=>!p.first_recharge||![...confirmedFirst.values()].includes(p.sku));
  }
  firstRechargeUsed.value=catalog.first_recharge_used;
  dailyPlan.value=catalog.daily_plan===true;
  const offered:Pack|undefined=catalog.first_recharge?.offer;
  // Only the legacy single-order field implied a first purchase. The tier
  // list can contain both first purchases and repeats, in either order.
  const legacy:Order|undefined=catalog.first_recharge?.pending_order;
  const originals:Order[]=(catalog.pending_first_orders ??
    (legacy?[{...legacy,first_recharge:legacy.first_recharge??true}]:[]))
    .filter((o:Order)=>!confirmedFirst.has(o.order_id));
  const held=(pack:Pack)=>originals.some(o=>o.sku===pack.sku);
  const offer=offered&&!held(offered)&&![...confirmedFirst.values()].includes(offered.sku)?offered:undefined;
  const firstOrders=originals.filter(o=>o.first_recharge===true);
  const incoming=firstOrders.find(o=>o.order_id===firstRechargePending.value?.order_id)??firstOrders[0];
  reconcileFirstRecharge(offer,incoming);
  if(catalog.first_recharge_used && !usedFirstRecharge.value){
   // The closed offer is absent from the catalog. Read its original directly,
   // independently of the visible history window.
   try{
    const result=await request('/points/first-recharge-record');
    if(!ownsRead())return;
    const original=result.order;
    if(original)usedFirstRecharge.value={
     sku:original.sku,revision:original.pack_revision??0,name:original.pack_name??original.sku,
     amount_minor:original.amount_minor,points:original.points,bonus_points:original.bonus_points??0,
     channel:original.channel==='test'?'test':'merchant',
    };
   }catch{/* Eligibility remains used even when its original receipt is unavailable. */}
  }
  pendingPacks.value=originals.filter(o=>o.order_id!==firstRechargePending.value?.order_id).map(order=>{
   const prior=pendingPacks.value.find(o=>o.order_id===order.order_id);
   if(!prior||!webPayment(prior))return order;
   // Only a result for the original order can clear a hold. A refreshed
   // price or a stale catalog must not change its terms or re-enable payment.
   return {...prior,payment_review_pending:prior.payment_review_pending||order.payment_review_pending||conflictingReply(prior,order)};
  });
  const active=qr.value?.order??paidOrder.value;
  if(active&&webPayment(active)){
   const original=firstRechargePending.value?.order_id===active.order_id?firstRechargePending.value:
    pendingPacks.value.find(o=>o.order_id===active.order_id);
   if(original?.payment_review_pending)notice.value=paymentResult(active,'awaiting_payment',true);
  }
  largePolicy.value=catalog.large_payment;
  if(largeConfirmation.value && largeConfirmation.value.revision!==largePolicy.value?.revision){
   largeConfirmation.value=undefined;
   notice.value='大额确认规则已更新，请再次核对。';
  }
  // When the featured slot is showing an original receipt, keep other
  // eligible first purchases selectable in the ordinary grid.
  const extras=offer&&firstRechargePending.value&&offer.sku!==firstRechargePending.value.sku?[offer]:[];
  packs.value=[...extras,...catalog.items].filter((pack:Pack)=>channels(pack).length &&
    !held(pack) && pack.sku!==firstRechargePending.value?.sku && !(pack.first_recharge&&[...confirmedFirst.values()].includes(pack.sku)));
  catalogReady.value=true;
  const quote=selected.value;
  const activeQuotes=firstRechargeOffer.value?[...packs.value,firstRechargeOffer.value]:packs.value;
  if(quote&&displayed.value&&(held(quote)||heldOrder(quote))){
   confirmOpen.value=false;
   largeConfirmation.value=undefined;
  }else if(quote&&!activeQuotes.some(pack=>pack.sku===quote.sku&&pack.revision===quote.revision&&pack.first_recharge===quote.first_recharge&&channel.value&&channels(pack).includes(channel.value)&&
   samePaymentOptions(quote,pack))){
   confirmOpen.value=false;
   largeConfirmation.value=undefined;
   selected.value=undefined;
   if(firstRechargePending.value&&quote.sku===previousFirstOffer?.sku)notice.value=displayed.value?'':'已有首充原单，可继续查询。';
   else if(firstRechargeUsed.value&&quote.sku===previousFirstOffer?.sku)notice.value='首充资格已使用。';
   else error.value='点数包已更新，请重新选择。';
  }
  if(props.mode==='catalog'){
   const saved=readSessionUi<SavedSelection|null>(account,savedSelectionSection,null);
   if(saved?.entry===currentNavigationEntry()){
    clearSessionUi(account,savedSelectionSection);
    const offer=activeQuotes.find(pack=>pack.sku===saved.sku&&pack.revision===saved.revision&&pack.first_recharge===saved.first&&channels(pack).length);
    if(!selected.value){
     if(offer)choose(offer);
     else{
      error.value='点数包已更新，请重新选择。';
      return;
     }
    }
   }
   const first=firstRechargeOffer.value ?? packs.value[0];
   if(!quote&&!selected.value&&!error.value&&!firstRechargePending.value&&first?.channel==='test'&&activeQuotes.every(pack=>pack.channel==='test'))choose(first);
  }
 }catch{
  if(ownsRead()){
   catalogReady.value=false;
   catalogError.value='点数包暂时无法读取，请重试。';
  }
 }
 finally{if(ownsRead())catalogLoading.value=false;}
}
async function loadHistory(next?:string,replace=false,windowToken=historyWindow.value?.window){
 if(historyLoading.value&&!replace)return;
 const {current}=viewSession(),read=++historyRequest;
 const ownsRead=()=>current()&&read===historyRequest;
 historyLoading.value=true;historyError.value='';
 try{
  const query=new URLSearchParams({limit:'20'});
  if(client==='h5')query.set('status','paid');
  if(props.mode==='history'&&windowToken)query.set('window',windowToken);
  if(next)query.set('cursor',next);
  const history=await request((props.mode==='history'?'/points/order-history':root)+'?'+query);
  if(!ownsRead())return;
  const items=client==='h5'?history.items.filter((o:Order)=>o.status==='paid'&&!o.apple_refunded&&!o.merchant_refund_minor&&!o.payment_review_pending):history.items;
  orders.value=next?[...orders.value,...items]:items;
  cursor.value=history.next_cursor;
  if(props.mode==='history')historyWindow.value=history;
  historyReady.value=true;
 }catch{
  if(!ownsRead())return;
  failedCursor.value=next;failedWindow.value=windowToken;
  historyError.value=next?'更早订单暂时无法读取。':'订单暂时无法读取。';
 }finally{if(ownsRead())historyLoading.value=false;}
}
async function loadWallet(){
 if(walletLoading.value)return false;
 const {current}=viewSession();
 walletLoading.value=true;walletError.value='';shortfall.value=undefined;
 try{
  const wallet=await request('/wallet/sources');
  if(!current())return false;
  const value=wallet.recharge_shortfall;
  if(typeof value!=='string'||!walletAmountSchema.safeParse(value).success)throw new Error('Invalid wallet shortfall');
  shortfall.value=walletAmountMicros(value);
  if(typeof wallet.available==='string'&&walletAmountSchema.safeParse(wallet.available).success)
   emit('balance',formatWalletAmount(wallet.available));
  if(client==='h5'&&wallet.mode==='sandbox'&&qr.value)dismissCode();
  return wallet;
 }catch{
  if(current())walletError.value='钱包暂时无法核对，请重新读取后再下单。';
  return false;
 }finally{if(current())walletLoading.value=false;}
}
function heldOrder(pack:Pack){
 const order=firstRechargePending.value?.sku===pack.sku?firstRechargePending.value:pendingPacks.value.find(o=>o.sku===pack.sku);
 // A test payment can only finish on an explicit payment click. The channel
 // still owns every merchant order, including one left over from another mode.
 if(order?.channel==='test'&&pack.channel==='test'&&order.order_id===pack.sandbox_order_id&&!order.payment_review_pending)return;
 return order;
}
function checkHeld(order:PendingRecharge){
 void run(async owner=>{
  const result:Order=await request(root+'/'+order.order_id);
  if(owner!==generation)return;
  if(result.order_id!==order.order_id||result.sku!==order.sku||conflictingReply(order,result)||result.payment_review_pending)
   return '上一笔支付正在核对，请稍后再试或联系客服。';
  if(result.status==='awaiting_payment'){
   if(webPayment(order)&&result.payment_client==='qr'&&result.payment_review_pending===false){
    if(firstRechargePending.value?.order_id===order.order_id)firstRechargePending.value=undefined;
    pendingPacks.value=pendingPacks.value.filter(o=>o.order_id!==order.order_id);
    await loadCatalog(true);
   }
   return '上一笔支付正在确认，请稍后再试。';
  }
  return paymentResult(order,result.status);
 });
}
function choose(pack:Pack){
 if(displayed.value){
  notice.value=error.value='';
  const held=heldOrder(pack);
  if(held){
   selected.value=pack;
   channel.value=channels(pack)[0];
   largeConfirmation.value=undefined;
   checkHeld(held);
   return;
  }
  const quote=pack.channel==='test'&&pack.sandbox_order_id?pack:
   [firstRechargeOffer.value,...packs.value].find(p=>p?.sku===pack.sku);
  if(!quote||!channels(quote).length){
   notice.value='当前暂无可用支付方式。';
   return;
  }
  pack=quote;
 }
 largeConfirmation.value=undefined;
 selected.value=pack;
 channel.value=channels(pack)[0];
 scan.value=client==='android'&&canScanPayment(client,pack.qr_channels,channel.value);
}
function rememberSelection(){
 const {account}=viewSession();
 const pack=selected.value;
 if(pack)writeSessionUi(account,savedSelectionSection,{entry:currentNavigationEntry(),sku:pack.sku,revision:pack.revision,first:pack.first_recharge});
 else clearSessionUi(account,savedSelectionSection);
}
function payMembership(order:Order){
 if(props.mode!=='membership'||order.kind!=='membership'||!webPayment(order))return;
 if(androidMembership&&playerPlatform?.membershipQr!==true)return;
 return run(owner=>order.status==='awaiting_payment'&&!order.payment_review_pending
  ?checkout(order,owner):Promise.resolve(paymentResult(order,order.status,order.payment_review_pending)));
}
defineExpose({rememberSelection,payMembership});
function openPackHelp(){
 if(busy.value)return;
 rememberSelection();
 navigate('support');
}
function closePaidReceipt(){
 receiptRequest++;
 paidOrder.value=undefined;
 paidReceipt.value={};
 receiptLoading.value=false;
}
function openPaidOrders(){
 closePaidReceipt();
 navigate('chargingOrders');
}
async function loadPaidReceipt(){
 const order=paidOrder.value;
 if(!order)return;
 const {current}=viewSession(),read=++receiptRequest;
 receiptLoading.value=true;
 paidReceipt.value.payerTotalMinor=undefined;
 const [details,wallet]=await Promise.allSettled([
  request(root+'/'+order.order_id),request('/wallet/sources'),
 ]);
 if(!current()||read!==receiptRequest)return;
 if(webPayment(order)&&(order.channel==='alipay'||props.mode==='membership')&&details.status==='rejected'){
  notice.value=paymentResult(order,'awaiting_payment',true);
  return;
 }
 if(webPayment(order)&&details.status==='fulfilled'){
  const detail:Order=details.value;
  if((props.mode==='membership'&&(detail?.kind!=='membership'||detail.sku!==order.sku||!detail.membership_expires_at))||detail?.order_id!==order.order_id||detail.status!=='paid'||detail.payment_review_pending||conflictingReply(order,detail)){
   notice.value=paymentResult(order,'awaiting_payment',true);
   return;
  }
  if(firstReceipt.value==='checking'&&firstRechargePending.value?.order_id===order.order_id){
   confirmedFirst.set(order.order_id,order.sku??detail.sku);
   firstReceipt.value='confirmed';
   firstRechargeUsed.value=true;
   displayed.value=displayed.value?.filter(p=>!p.first_recharge||p.sku!==detail.sku);
   firstRechargePending.value=undefined;
   firstRechargeOffer.value=undefined;
  }
 }
 const amount=(value:unknown)=>typeof value==='string'&&walletAmountSchema.safeParse(value).success?value:undefined;
 if(details.status==='fulfilled'&&details.value.order_id===order.order_id&&details.value.status==='paid'){
  const detail:Order=details.value;
  const price=detail.amount_minor;
  paidReceipt.value.amountMinor=typeof price==='number'&&Number.isSafeInteger(price)&&price>0?price:undefined;
  const payer=detail.payer_total_minor;
  if(webPayment(order)&&detail.channel===order.channel&&detail.payment_client==='qr'&&
    !detail.payment_review_pending&&!conflictingReply(order,detail)&&paidReceipt.value.amountMinor!==undefined&&
    typeof payer==='number'&&Number.isSafeInteger(payer)&&payer>=0&&payer<=paidReceipt.value.amountMinor)
   paidReceipt.value.payerTotalMinor=payer;
  if(props.mode==='membership'){
   paidReceipt.value.credited=String(detail.membership_rewards?.opening_points??0);
   paidReceipt.value.repaid='0';
   emit('activated');
  }else paidReceipt.value.credited=amount(detail.credited_points);
  if(props.mode!=='membership')paidReceipt.value.repaid=amount(detail.repaid_shortfall_points);
 }
 if(wallet.status==='fulfilled'){
  // The wallet API keeps permanent and expiring general electricity in
  // separate fields. The receipt displays the same total as WalletOverview.
  const permanent=amount(wallet.value.available);
  const timed=amount(wallet.value.timed_general_available ?? wallet.value.timed_general?.available ?? '0');
  if(permanent!==undefined&&timed!==undefined)
   paidReceipt.value.balance=walletAmountDecimal(walletAmountMicros(permanent)+walletAmountMicros(timed));
 }
 receiptLoading.value=false;
}
type OrderReply = Partial<OrderReference> & {payment_review_pending?:boolean};
function conflictingReply(order:OrderReference,reply:OrderReply & {kind?:string;status?:string;membership_expires_at?:string|null}){
 if(androidMembership){
  if(!androidOrder(reply)||reply.order_id!==order.order_id)return true;
  // The QR response carries only the order reference. Status/receipt reads
  // must match the original purchase, even if the catalog has changed.
  if(reply.kind==='qr' && reply.status===undefined)
   return (reply.amount_minor!==undefined&&reply.amount_minor!==order.amount_minor)||
     (reply.sku!==undefined&&reply.sku!==order.sku)||(reply.pack_revision!==undefined&&reply.pack_revision!==order.pack_revision);
  return reply.kind!=='membership'||reply.sku!==order.sku||reply.pack_revision!==order.pack_revision||
   reply.amount_minor!==order.amount_minor||reply.membership_duration_days!==order.membership_duration_days||
   (reply.status==='awaiting_payment'&&reply.payment_deadline!==order.payment_deadline)||
   (reply.status==='paid'&&!Number.isFinite(Date.parse(reply.membership_expires_at??'')));
 }
 return (order.channel==='alipay'&&(reply.channel!=='alipay'||reply.payment_client!=='qr'||
   reply.order_id!==order.order_id||!Number.isSafeInteger(reply.amount_minor)||!reply.amount_minor||reply.amount_minor<0))||
  (reply.order_id!==undefined&&reply.order_id!==order.order_id)||
  (reply.channel!==undefined&&reply.channel!==order.channel)||
  (order.amount_minor!==undefined&&reply.amount_minor!==undefined&&reply.amount_minor!==order.amount_minor)||
  (order.payment_client!==undefined&&reply.payment_client!==undefined&&reply.payment_client!==order.payment_client);
}
function paymentResult(order:OrderReference,status:string,reviewPending=false){
 const pending=firstRechargePending.value;
 const listed=pendingPacks.value.find(o=>o.order_id===order.order_id);
 if(listed){
  // A hold discovered while resuming or checking an order must also disable
  // its catalog button when the result sheet is dismissed.
  listed.payment_review_pending=reviewPending;
  if(!reviewPending&&['paid','closed','refunded'].includes(status))
   pendingPacks.value=pendingPacks.value.filter(o=>o!==listed);
 }else if(webPayment(order)&&(order.first_recharge||pending?.order_id===order.order_id)){
  // Keep the original queryable while its paid detail is being verified,
  // even if the sheet is dismissed or a stale catalog response arrives.
  firstReceipt.value=!reviewPending&&status==='paid'?'checking':undefined;
  if(reviewPending||status==='paid'||(status==='awaiting_payment'&&pending?.order_id===order.order_id)){
   firstRechargeOffer.value=undefined;
   firstRechargePending.value={...order,payment_review_pending:reviewPending};
  }else if((status==='closed'||status==='refunded')&&pending?.order_id===order.order_id)firstRechargePending.value=undefined;
 }else if(reviewPending&&displayed.value&&webPayment(order)&&order.sku){
  pendingPacks.value.push({...order,sku:order.sku,pack_name:null,status,payment_review_pending:true});
 }
 if(displayed.value&&selected.value?.sku===order.sku&&!reviewPending&&['closed','paid','refunded'].includes(status))selected.value=undefined;
 const qrMatches=qr.value?.order.order_id===order.order_id;
 if(qrMatches&&status!=='awaiting_payment')qr.value=undefined;
 if(reviewPending){
  if(webPayment(order)&&paidOrder.value?.order_id===order.order_id)closePaidReceipt();
  if(useResultSheet.value){
   if(qrMatches)qr.value=undefined;
   paymentIssue.value={kind:'pending',order};
  }
  return '原付款待核对，可稍后再查询。';
 }
 const pendingChanged=(listed||order.first_recharge)&&['paid','closed','refunded'].includes(status);
 if(props.mode==='catalog'&&(pendingChanged||(status==='paid'&&order.channel!=='test'&&!firstRechargeUsed.value)))
  void loadCatalog(true);
 if(useResultSheet.value){
  if(status==='paid'){
   paidOrder.value=order;
   paidReceipt.value={};
   void loadPaidReceipt();
   if(webPayment(order))return '';
  }
  else if(status==='closed')paymentIssue.value={kind:'closed',order};
  else if(status==='awaiting_payment'&&!qrMatches)paymentIssue.value={kind:'pending',order};
 }
 return statuses[status]??'支付结果暂未确认。';
}
// The checkout contract also permits a bare paid status. Confirm that
// response against the original order before showing a payment receipt.
async function originalResult(order:OrderReference,reply:OrderReply & {status:string},current:()=>boolean){
 const bare=androidMembership&&reply.order_id===undefined&&Object.keys(reply).every(key=>key==='status');
 if(reply.payment_review_pending||(!bare&&conflictingReply(order,reply)))return paymentResult(order,'awaiting_payment',true);
 if(reply.order_id===undefined){
  reply=await request(root+'/'+order.order_id);
  if(!current())return;
 }
 if(reply.order_id!==order.order_id||conflictingReply(order,reply)||!Object.hasOwn(statuses,reply.status))
  return paymentResult(order,'awaiting_payment',true);
 // A first order restored from the catalog may only have an ID and channel.
 const matched={...order,amount_minor:order.amount_minor??reply.amount_minor,payment_client:order.payment_client??reply.payment_client};
 return paymentResult(matched,reply.status,reply.payment_review_pending);
}
async function sync(order:OrderReference,shown?:PaymentCode){
 const {current}=viewSession();
 const path=root+'/'+order.order_id;
 if(order.channel==='apple')await recoverReceipts(current);
 if(!current())return '';
 const result=await (order.channel==='test'?request(path):request(path+'/sync','POST'));
 const active=()=>current()&&(!shown||qr.value===shown);
 if(!active())return;
 if(webPayment(order))return originalResult(order,result,active);
 return paymentResult(order,result.status,result.payment_review_pending);
}
const appleRequest=(id:string,receipt:string)=>request('/points/apple-receipts/'+id,'POST',{receipt});
function viewSession(owner=generation){
 const session=businessClient();
 return {account:session?.account.account_id??'',current:()=>owner===generation&&app.authenticated&&!!session&&businessClient()===session};
}
function cancelled(order:OrderReference){
 if(client==='h5')return '';
 if(useResultSheet.value)paymentIssue.value={kind:'cancelled',order};
 return '已取消付款，可从原订单继续。';
}
async function checkout(order:OrderReference,owner:number,pack?:Pack){
 const path=root+'/'+order.order_id;
 const {account,current}=viewSession(owner);
 try {
  if(order.channel==='test'){
   let reply:Order;
   try{reply=await request(path+'/pay-sandbox','POST');}
   catch(cause){
    if(!current()||client!=='h5')throw cause;
    // A lost reply may follow a committed grant. Only read this order.
    reply=await request(path);
    if(reply.order_id!==order.order_id||reply.channel!=='test'||reply.sku!==order.sku||
       reply.payment_review_pending||reply.status!=='paid')throw cause;
   }
   if(!current())return '';
   if(client==='h5'&&conflictingReply(order,reply))return paymentResult(order,'awaiting_payment',true);
   const {status}=reply;
   const result=paymentResult(order,status);
   return status==='paid'?'模拟支付已确认。':result;
  }
  const ali=webPayment(order)&&order.channel==='alipay';
  if(ali&&!desktopPage())return paymentResult(order,'awaiting_payment',true);
  let action:(Checkout|AlipayPage) & OrderReply;
  try{action=await request(path+'/checkout'+(ali?desktopQuery:''),'POST');}
  catch(cause){
   if(!current())return '';
   if(!androidMembership||(cause as {code?:string}).code!=='connection_error')throw cause;
   paymentIssue.value={kind:'pending',order,retryCode:true};
   return '暂时无法获取原订单付款码。';
  }
  if(!current())return '';
  if('status'in action){
   if(webPayment(order))return await originalResult(order,action,current);
   return paymentResult(order,action.status);
  }
  if(webPayment(order)&&(action.payment_review_pending||conflictingReply(order,action)))
   return paymentResult(order,'awaiting_payment',true);
  if(android&&(action.kind!=='qr'||action.order_id!==order.order_id||!androidOrder(action)||
     !action.url||!Number.isFinite(Date.parse(action.expires_at))||
     (androidMembership&&(Date.parse(action.expires_at)!==Date.parse(order.payment_deadline??'')||Date.parse(action.expires_at)<=Date.now()))))throw Error('checkout_mismatch');
  if(action.kind==='alipay_page'){
   if(!ali||!desktopPage()||!validAlipayPage(action,order.order_id,order.amount_minor))
    return paymentResult(order,'awaiting_payment',true);
   qr.value={url:action.url,expires:action.expires_at,channel:'alipay',order,pack,alipayPage:true};
   return '';
  }
  if(ali||((pack||(webPayment(order)&&order.payment_client==='qr'))&&action.kind!=='qr'))throw Error('checkout_mismatch');
  if(action.kind==='storekit'){
   const unfinished=(await storekit.unfinished()).items.find(item=>item.order===order.order_id);
   if(!current())return '';
   const result=unfinished?{...unfinished,state:'verified' as const}:await storekit.buy(action);
   if(!current())return '';
   if(result.state!=='verified'){
    if(result.state==='cancelled')return cancelled(order);
    if(useResultSheet.value)paymentIssue.value={kind:'pending',order};
    return 'App Store 正在处理付款。';
   }
   const confirmed=await confirmStoreKitReceipt({order:order.order_id,...result},account,current,appleRequest);
   if(!current())return '';
   const message=storeKitCheckoutNotice(confirmed,'支付已确认，电量已到账。');
   if(confirmed?.finished){
    paymentResult(order,confirmed.status);
    return message;
   }
   recoveryNotice.value=message;
   if(useResultSheet.value)paymentIssue.value={kind:'pending',order};
   return '';
  }
  if(action.kind==='qr'){
   qr.value={url:action.url,expires:action.expires_at,channel:order.channel,order,pack};
   return '';
  }
  const outcome=await openCheckout(order.channel,action);
  if(!current())return '';
  if(outcome==='cancelled')return cancelled(order);
  if(action.kind==='redirect')return '请在支付渠道完成付款。';
  return sync(order);
 }catch(cause){
  if(!current())return '';
  const code=(cause as {code?:string}).code?.toLowerCase();
  if(client==='h5'&&order.channel==='test'){
   void loadCatalog(true);
   return '支付结果未确认，请稍后重试。';
  }
  if(code==='payment_order_closed')return paymentResult(order,'closed');
  if(code==='payment_refunded')return paymentResult(order,'refunded');
  if(code==='first_recharge_used'){
   if(props.mode==='catalog')void loadCatalog(true);
   return '首充资格已使用。可继续查询原订单的支付结果。';
  }
  if(webPayment(order))return paymentResult(order,'awaiting_payment',true);
  if(!useResultSheet.value)throw cause;
  paymentIssue.value={kind:'pending',order};
  return '支付结果暂未确认。';
 }
}
async function observeQr(){
 const shown=qr.value;
 if(!shown||shown.reviewing||readingQr===shown||busy.value)return;
 const {current}=viewSession();
 readingQr=shown;
 try{
  const order:Order=await request(root+'/'+shown.order.order_id);
  // Passive reads observe the callback's result without querying the merchant.
  if(!current()||qr.value!==shown)return;
  const conflict=webPayment(shown.order)&&(order.order_id!==shown.order.order_id||conflictingReply(shown.order,order));
  if(!conflict&&order.status==='awaiting_payment'&&!order.payment_review_pending)return;
  const applyRead=()=>paymentResult(shown.order,order.status,conflict||order.payment_review_pending);
  if(busy.value&&webPayment(shown.order)){
   // The manual sync owns the write lock, not this already completed read.
   // Removing this QR also invalidates the sync's view before it returns.
   notice.value=applyRead();
  }else await run(async()=>applyRead());
 }catch{/* Keep the code and the explicit check available after a failed read. */}
 finally{if(readingQr===shown)readingQr=undefined;}
}
async function checkOrder(order:OrderReference,shown?:PaymentCode){
 const {current}=viewSession();
 try { return await sync(order,shown); }
 catch(cause){
  if(!current()||(shown&&qr.value!==shown))return;
  if(webPayment(order))return paymentResult(order,'awaiting_payment',true);
  if(!useResultSheet.value)throw cause;
  qr.value=undefined;
  paymentIssue.value={kind:'pending',order};
  return '暂时无法确认原订单，请稍后核对。';
 }
}
async function checkReturnedOrder(id:string){
 const {current}=viewSession();
 const order:Order=await request(root+'/'+id);
 if(!current())return '';
 if(android&&!androidOrder(order))return '请在原支付渠道核对这笔订单。';
 if((android||client==='h5')&&order.order_id!==id)throw Error('order_mismatch');
 if(order.kind==='membership')throw new Error('这笔订单属于会员，请在会员分段查看。');
 if((webPayment(order)&&order.payment_review_pending)||['paid','closed','refunded'].includes(order.status))
  return paymentResult(order,order.status,order.payment_review_pending);
 return checkOrder(order);
}
function resolvePaymentIssue(retryCode=false){
 const issue=paymentIssue.value;
 if(!issue||busy.value)return;
 if(issue.kind==='closed'){
  paymentIssue.value=undefined;
  if(props.mode==='catalog')void loadCatalog();
  else navigate('charging');
  return;
 }
 void run(owner=>issue.kind==='cancelled'||(retryCode&&issue.retryCode)?checkout(issue.order,owner):checkOrder(issue.order));
}
async function run(action:(owner:number)=>Promise<string|undefined>){
 if(busy.value)return;
 const owner=generation,{current}=viewSession(owner);
 let refresh=true;
 busy.value=true;error.value=notice.value='';
 paymentIssue.value=undefined;
 try{
  const result=await action(owner);
  refresh=result!==undefined;
  if(current()&&result!==undefined)notice.value=result;
 }catch(cause){
  if(current()){
   const code=(cause as {code?:string}).code?.toLowerCase();
   if(code==='first_recharge_order_pending'||code==='first_recharge_used'){
    confirmOpen.value=false;
    largeConfirmation.value=undefined;
    selected.value=undefined;
    notice.value=code==='first_recharge_order_pending'?'上一笔支付正在确认，请稍后再试。':'首充资格已使用。';
    void loadCatalog(true);
    return;
   }
   const changed=code==='offer_changed'||code==='quote_changed';
   if(changed){confirmOpen.value=false;largeConfirmation.value=undefined;selected.value=undefined;void loadCatalog();}
   if(code==='large_payment_confirmation_required'){largeConfirmation.value=undefined;void loadCatalog();}
   error.value=code==='large_payment_confirmation_required'?'大额确认规则已更新，请再次核对。':changed?'点数包已更新，请重新选择。':code==='payment_code_expired'||code==='payment_code_expiring'
    ?'付款码已过期或即将到期，请先查询原订单。'
    :operationError(cause,'支付结果未确认，请稍后重试或联系客服。');
  }
 }finally{
  if(current()){
   busy.value=false;
   if(refresh&&props.mode!=='membership'){
    if(props.mode!=='catalog')void loadHistory(undefined,true);
    if(props.mode!=='history')void loadWallet();
   }
  }
 }
}
const attempts=new Map<string,string>();
function savedAttempt(key:string){
 try{return sessionStorage.getItem(key)??attempts.get(key);}
 catch{return attempts.get(key);}
}
function forgetAttempt(key:string,value:string){
 if(attempts.get(key)===value)attempts.delete(key);
 try{
  if(sessionStorage.getItem(key)===value)sessionStorage.removeItem(key);
 }catch{/* Replaying the same request is safe. */}
}
const rejectedOrders=new Set(['offer_changed','quote_changed','large_payment_confirmation_required',
 'first_recharge_order_pending','first_recharge_used']);
function startRecharge(){
 const pack=selected.value,threshold=largePolicy.value?.threshold_minor;
 const held=displayed.value&&pack&&heldOrder(pack);
 if(held)return checkHeld(held);
 if(!webCatalog()&&pack?.channel==='test'&&shortfallCap.value===0&&(threshold==null||pack.amount_minor<threshold)){
  buy();
  return;
 }
 confirmOpen.value=true;
}
function buy(largeConfirmed=false){
 const pack=selected.value,method=channel.value,cap=shortfallCap.value;
 if(displayed.value&&pack&&heldOrder(pack))return;
 if(android&&(!scanPack.value||method!=='wechat'))return;
 if(!pack||!method||!client||!catalogReady.value||cap===undefined||walletLoading.value)return;
 const packForScan=scanPack.value;
 if(packForScan&&(method!=='wechat'&&method!=='alipay'||!offers(method)))return;
 const ali=!!packForScan&&method==='alipay';
 if(ali&&!desktopPage())return;
 const policy=largePolicy.value;
 const large=policy?.threshold_minor!=null&&pack.amount_minor>=policy.threshold_minor;
 const accepted=largeConfirmed?largeConfirmation.value:undefined;
 if(largeConfirmed&&(!accepted||!large||accepted.revision!==policy?.revision||accepted.shortfallCap!==cap)){
  largeConfirmation.value=undefined;
  notice.value='支付条件已更新，请核对后重新确认。';
  return;
 }
 if(large&&!accepted){
  largeConfirmation.value={revision:policy.revision,shortfallCap:cap};
  return;
 }

 const payment=packForScan ? {channel:method,client:'qr'} :
  method==='test'?undefined:{channel:method,client:canScanPayment(client,pack.qr_channels,method)&&(scan.value||pack.qr_only_channels?.includes(method))?'qr':client};
 const {account,current}=viewSession();
 if(!account)return;
 void run(async owner=>{
  const wallet=await loadWallet();
  if(!current())return;
  if(webCatalog()&&(!catalogReady.value||selected.value!==pack||channel.value!==method))return;
  if(!wallet){
   largeConfirmation.value=undefined;
   if(props.mode==='catalog'&&pack.channel==='test')confirmOpen.value=true;
   return;
  }
  if(webCatalog()&&!android&&wallet.mode&&wallet.mode!==(method==='test'?'sandbox':'merchant'))
   throw {code:'offer_changed'};
  if(cap!==shortfallCap.value){
   largeConfirmation.value=undefined;
   if(props.mode==='catalog'&&pack.channel==='test')confirmOpen.value=true;
   notice.value='退款差额已更新，请核对后重新确认。';
   return;
  }
  if(ali&&!desktopPage())return;
  const body={sku:pack.sku,expected_revision:pack.revision,payment,
   ...(pack.channel==='test'&&pack.regular_bonus_points!==undefined&&{expected_first_recharge:pack.first_recharge}),
   ...(walletAmountMicros(String(cap))>0n&&{recharge_shortfall_cap:cap}),...(accepted&&{large_payment_revision:accepted.revision})};
  // A lost creation reply has no order ID. Keep the original key and complete
  // payload together, independent of a later wallet or catalog refresh.
  const slot=webCatalog()&&pack.channel==='merchant'?'xyuno:wechat-order:'+JSON.stringify([account,pack.sku]):undefined;
  const guardedQr=slot&&(payment?.channel==='wechat'||ali)&&payment?.client==='qr';
  const pending=slot&&savedAttempt(slot);
  const signature=JSON.stringify(android?[body,pack.amount_minor,pack.points,pack.bonus_points]:body);
  let previous:string|undefined;
  if(pending){
   const attempt=JSON.parse(pending);
   if(!guardedQr||attempt?.signature!==signature||typeof attempt.id!=='string'||!attempt.id){
    largeConfirmation.value=undefined;
    notice.value='上次下单结果未确认，支付条件已变化。请稍后重试或联系客服。';
    return;
   }
   previous=attempt.id;
  }
  const key=guardedQr?slot:'xyuno:points-order:'+JSON.stringify([account,pack.sku,pack.revision,payment??null,cap,pack.first_recharge]);
  const id=previous??(guardedQr?undefined:savedAttempt(key))??uid();
  const value=guardedQr?JSON.stringify({id,signature}):id;
  attempts.set(key,value);
  try{sessionStorage.setItem(key,value);}catch{/* Keep the retry key in memory. */}
  let order:Order;
  try{
   const original=client==='h5'&&method==='test'&&pack.sandbox_order_id;
   order=original?await request(root+'/'+original):await request(root+(ali?desktopQuery:''),'POST',body,id);
   if(original&&(order.order_id!==original||order.payment_review_pending||order.kind==='membership'||
     order.points!==pack.points||order.bonus_points!==pack.bonus_points||order.first_recharge!==pack.first_recharge))
    throw {code:'offer_changed'};
   if(android&&(!order||!androidOrder(order)))throw Error('order_mismatch');
   if(guardedQr&&!order?.order_id)throw Error('missing_order');
   if(webCatalog()&&method==='test'&&(!order?.order_id||order.channel!=='test'||order.sku!==pack.sku||
      order.pack_revision!==pack.revision||order.amount_minor!==pack.amount_minor))throw Error('order_mismatch');
  }catch(cause){
   const code=(cause as {code?:string}).code?.toLowerCase();
   if((guardedQr||method==='test')&&code&&rejectedOrders.has(code))forgetAttempt(key,value);
   throw cause;
  }
  forgetAttempt(key,value);
  if(!current())return '';
  confirmOpen.value=false;
  largeConfirmation.value=undefined;
  if(!displayed.value||!guardedQr)selected.value=undefined;
  const expected:OrderReference=guardedQr?{sku:pack.sku,order_id:order.order_id,first_recharge:order.first_recharge,
   channel:method,payment_client:'qr',amount_minor:pack.amount_minor}:order;
  if(method==='test'&&pack.sandbox_order_id&&order.status!=='awaiting_payment')return paymentResult(order,order.status);
  if(!guardedQr&&order.first_recharge&&order.status==='awaiting_payment'){
   firstRechargeOffer.value=undefined;
   firstRechargePending.value=expected;
   if(pack.regular_bonus_points!==undefined)void loadCatalog(true);
  }
  if(guardedQr){
   if(conflictingReply(expected,order)||order.sku!==pack.sku||order.payment_review_pending||
      (packForScan&&order.amount_minor===undefined)||(order.pack_revision!==undefined&&order.pack_revision!==pack.revision))
    return paymentResult(expected,'awaiting_payment',true);
   if(order.status!=='awaiting_payment')return paymentResult(expected,order.status);
  }
  const result=await checkout(expected,owner,packForScan);
  // A catalog read during issuance would classify our own in-flight create
  // as unknown. Read the final original after the channel lease is released.
  if(current()&&displayed.value&&guardedQr&&qr.value?.order.order_id===order.order_id)
   void loadCatalog(true);
  return result;
 });
}
function followFirstRecharge(continuePayment=false){
 const pending=firstRechargePending.value;
 if(!pending||(android&&!androidOrder(pending))||(continuePayment&&(!catalogReady.value||firstQueryOnly.value)))return;
 void run(owner=>continuePayment?checkout(pending,owner):checkOrder(pending));
}
function continueOrder(order:Order){
 return (!android||androidOrder(order)) && (order.channel!=='alipay'||desktopPage()) && !(webPayment(order)&&order.payment_review_pending) && order.kind!=='legacy'&&order.status==='awaiting_payment'&&(order.channel==='test'||canContinuePayment(client,order.payment_client));
}
watch(channel,value=>{scan.value=client==='android'&&canScanPayment(client,selected.value?.qr_channels,value);});
async function recoverReceipts(current:()=>boolean){
 const {account}=viewSession();
 if(!account)return;
 const result=await recoverStoreKitReceipts(account,current,appleRequest);
 if(current())recoveryNotice.value=storeKitRecoveryNotice(result);
 return result;
}
async function recover(){
 if(client!=='ios'||!app.authenticated||busy.value)return;
 const {current}=viewSession();
 busy.value=true;
 try{
  const result=await recoverReceipts(current);
  if(!current()||!result)return;
  if(result.recovered||result.pending){
   if(props.mode!=='catalog')void loadHistory(undefined,true);
   if(props.mode!=='history')void loadWallet();
   if(props.mode==='catalog')void loadCatalog();
  }
 }catch{if(current())recoveryNotice.value=storeKitPendingNotice;}
 finally{if(current())busy.value=false;}
}
function refresh(){
 if(props.mode==='membership')return;
 if(props.mode!=='history'){void loadCatalog();void loadWallet();}
 if(props.mode!=='catalog')void loadHistory();
 void recover();
}
watch(()=>[app.key,app.authenticated,app.route.id],async()=>{
 const owner=++generation;
 confirmOpen.value=false;
 largeConfirmation.value=undefined;
 largePolicy.value=undefined;
 firstReceipt.value=undefined;
 firstRechargeUsed.value=firstRechargeOffer.value=firstRechargePending.value=usedFirstRecharge.value=undefined;
 pendingPacks.value=[];displayed.value=undefined;confirmedFirst.clear();dailyPlan.value=false;
 closePaidReceipt();
 paymentIssue.value=undefined;
 historyWindow.value=undefined;failedWindow.value=undefined;
 packs.value=[];orders.value=[];selected.value=undefined;qr.value=undefined;cursor.value=null;
 attempts.clear();catalogReady.value=historyReady.value=busy.value=false;
 catalogLoading.value=historyLoading.value=walletLoading.value=false;
 error.value=notice.value=recoveryNotice.value=catalogError.value=historyError.value=walletError.value='';
 shortfall.value=failedCursor.value=undefined;
 if(!app.authenticated||props.mode==='membership')return;
 if(props.mode!=='history'){void loadCatalog();void loadWallet();}
 if(props.mode!=='catalog')void loadHistory();
 const returning=app.route.id;
 if(returning)await run(()=>checkReturnedOrder(returning));
 if(owner===generation)await recover();
},{immediate:true});
function closeConfirmation(){
 if(busy.value)return;
 confirmOpen.value=false;
 largeConfirmation.value=undefined;
 if(!props.mode)selected.value=undefined;
}
const shanghai=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'short'});
const historyTime=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'short'});
const historyDate=(value:string)=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium'}).format(new Date(value));
function legacyPoints(value:string){
 if(!/^\d+$/.test(value))return '待核对';
 const amount=BigInt(value),fraction=(amount%1_000_000n).toString().padStart(6,'0').replace(/0+$/,'');
 return (amount/1_000_000n).toLocaleString('zh-CN')+(fraction?'.'+fraction:'');
}
const money=(value:number)=>'¥'+(value/100).toFixed(2);
function pendingSnapshot(order:PendingRecharge){
 return [order.amount_minor!=null&&money(order.amount_minor),order.points!=null&&'到账 '+order.points+' 电量',
  order.bonus_points!=null&&'含赠送 '+order.bonus_points].filter(Boolean).join(' · ');
}
const foreground=()=>{
 if(document.hidden||!app.authenticated||busy.value)return;
 refresh();
};
const restored=(event:PageTransitionEvent)=>{if(event.persisted)foreground();};
onMounted(()=>{
 window.addEventListener('pageshow',restored);
 window.addEventListener('xyuno-storekit-update',foreground);
 document.addEventListener('visibilitychange',foreground);
});
onBeforeUnmount(()=>{
 generation++;
 window.removeEventListener('pageshow',restored);
 window.removeEventListener('xyuno-storekit-update',foreground);
 document.removeEventListener('visibilitychange',foreground);
});
</script>

<template>
 <section class="stack" :class="{ 'commerce-purchase': mode, 'commerce-purchase--catalog': mode === 'catalog' }" :style="{ '--commerce-settlement-height': settlementHeight + 'px' }"  :aria-label="mode === 'history' ? '充电记录' : '购买电量'">
  <p v-if="error && !confirmOpen" role="alert">{{ error }}</p>
  <p v-if="notice && !confirmOpen && !paidOrder && !paymentIssue && !qr" role="status">{{ notice }}</p>
  <p v-if="recoveryNotice" role="status">{{ recoveryNotice }}</p>
  <button v-if="catalogError" type="button" class="button quiet" :disabled="busy || catalogLoading" @click="refresh">重试套餐</button>
  <template v-if="mode !== 'history' && mode !== 'membership'">
  <article v-for="pending in mode==='catalog' && client!=='h5' && catalogReady ? pendingPacks : []" :key="pending.order_id" class="product-card glass">
   <h3>{{ pending.payment_review_pending?'原付款待核对':pending.first_recharge?'首充原单待支付':'本档原单待支付' }}</h3>
   <p>{{ pendingSnapshot(pending) }}</p>
   <p class="muted">原订单 {{ pending.order_id }}</p>
   <p v-if="android && !androidOrder(pending)" class="muted">请在原支付渠道核对这笔订单。</p>
   <button v-if="continueOrder(pending)" type="button" class="button" :disabled="busy" @click="run(owner=>checkout(pending,owner))">继续支付原订单</button>
   <button v-if="webPayment(pending)" type="button" class="button quiet" :disabled="busy" @click="run(()=>checkOrder(pending))">查询原订单</button>
  </article>
  <article v-if="mode === 'catalog' && (featured || firstRechargeUsed || (!catalogReady && firstRechargePending) || (!displayed && (firstRechargeUsed !== undefined || webFirstPending)))"
   class="commerce-first-recharge" :class="{ 'glass commerce-card stack': !featured && !usedFirstRecharge }" aria-label="首充专享">
   <button v-if="featured && (catalogReady || !firstRechargePending)" type="button" class="glass product-card commerce-pack commerce-pack--first"
    :disabled="busy || !catalogReady" :aria-pressed="firstRechargeSelected" @click="choose(featured)">
    <span class="commerce-first-heading">
     <span class="commerce-first-badge">{{ isDoubleRecharge(featured) ? '首充双倍' : '首充专享' }}</span>
     <span class="muted">每档限 1 次</span>
    </span>
    <span v-if="firstRechargeSelected" class="commerce-pack-selected">已选</span>
    <span class="commerce-first-row">
     <span class="commerce-pack-orb" aria-hidden="true"><Zap :size="22" /></span>
     <span class="commerce-first-info">
      <span class="commerce-pack-amount"><strong>{{ featured.points.toLocaleString('zh-CN') }}</strong> <span>电量</span></span>
      <span class="commerce-pack-rate">
       <template v-if="isDoubleRecharge(featured)">相当于 {{ featured.amount_minor / 100 }} 元买到 {{ featured.amount_minor / 50 }} 元 · </template>{{ pointsPerYuan(featured) }} 电量/元
      </span>
      <span class="commerce-first-note">{{ packDescription(featured) }}</span>
      <span v-if="conditionalGift(featured)" class="commerce-first-note">本档仅首笔到账享首赠</span>
      <span v-if="featured.regular_bonus_points" class="commerce-first-note">复充送 {{ featured.regular_bonus_points }}，与首充不叠加</span>
     </span>
    </span>
    <span class="commerce-pack-price commerce-first-price">
     <span><strong>{{ compactPrice(featured.amount_minor) }}</strong> <small>一次付清</small></span>
     <span class="commerce-first-pick">选它</span>
    </span>
   </button>
   <div v-else-if="firstRechargeUsed && usedFirstRecharge && !webFirstPending" class="glass product-card commerce-pack commerce-pack--first commerce-pack--used">
    <div class="commerce-first-heading"><span class="commerce-first-badge">{{ isDoubleRecharge(usedFirstRecharge) ? '首充双倍' : '首充专享' }}</span><span>首充资格已使用</span></div>
    <div class="commerce-first-row">
     <span class="commerce-pack-orb" aria-hidden="true"><Zap :size="22" /></span>
     <div class="commerce-first-info">
      <span class="commerce-pack-amount"><strong>{{ usedFirstRecharge.points.toLocaleString('zh-CN') }}</strong> 电量</span>
      <span class="commerce-pack-rate">原首充订单 · {{ pointsPerYuan(usedFirstRecharge) }} 电量/元</span>
      <span class="commerce-first-note">本档首充奖励已使用</span>
     </div>
    </div>
    <div class="commerce-pack-price commerce-first-price"><span><strong>{{ compactPrice(usedFirstRecharge.amount_minor) }}</strong> <small>原单金额</small></span><span>已使用</span></div>
   </div>
   <template v-else>
    <h2>首充专享</h2>
   <p v-if="firstRechargeUsed">首充资格已使用</p>
   <template v-if="firstRechargePending && (client!=='h5' || !catalogReady)">
    <p>{{ firstQueryOnly ? '首充原付款待核对' : '首充原单待支付或核对' }}</p>
    <p v-if="firstRechargePending.amount_minor!=null || firstRechargePending.points!=null">{{ pendingSnapshot(firstRechargePending) }}</p>
    <p class="muted">原订单 {{ firstRechargePending.order_id }}</p>
    <p v-if="android && !androidOrder(firstRechargePending)" class="muted">请在原支付渠道核对这笔订单。</p>
    <div v-else class="toolbar">
     <button v-if="client!=='h5' && !firstRechargeUsed && !firstQueryOnly && (firstRechargePending.channel!=='alipay'||desktopPage()) && (firstRechargePending.channel === 'test' || canContinuePayment(client,firstRechargePending.payment_client))"
      type="button" class="button primary" :disabled="busy || !catalogReady" @click="followFirstRecharge(true)">继续支付原订单</button>
     <button type="button" class="button quiet" :disabled="busy" @click="client==='h5' ? checkHeld(firstRechargePending) : followFirstRecharge()">查询原订单</button>
    </div>
   </template>
    <p v-else-if="!firstRechargeUsed">当前没有可选的首充档位。</p>
   </template>
  </article>
  <div v-if="mode === 'catalog'" class="commerce-charge-section-heading">
   <h2>选择档位</h2>
   <span v-if="grid.length" class="muted">每元到账电量</span>
  </div>
  <h2 v-else>点数包</h2>
  <p v-if="catalogLoading" role="status">正在读取点数包…</p>
  <p v-if="catalogError" role="alert">{{ catalogError }}</p>
  <p v-if="catalogReady && !grid.length && !featured">支付暂未开放，暂时没有可购买的电量包。</p>
  <div v-if="mode === 'catalog'" class="product-grid commerce-pack-grid">
   <button v-for="pack in grid" :key="pack.sku" class="glass product-card commerce-pack" :disabled="busy || !catalogReady"
    :aria-pressed="selected?.sku === pack.sku" @click="choose(pack)">
    <span v-if="selected?.sku === pack.sku" class="commerce-pack-selected">已选</span>
    <span class="commerce-pack-copy">
     <span class="commerce-pack-orb" aria-hidden="true"><Zap :size="17" /></span>
     <span class="commerce-pack-amount"><strong>{{ pack.points.toLocaleString('zh-CN') }}</strong> <span>电量</span></span>
     <span class="commerce-pack-rate">{{ pointsPerYuan(pack) }} 电量/元</span>
     <small v-if="packDescription(pack)" class="commerce-pack-description">{{ packDescription(pack) }}</small>
     <small v-if="conditionalGift(pack)" class="commerce-pack-description">本档仅首笔到账享首赠</small>
     <small v-if="pack.first_recharge && pack.regular_bonus_points" class="commerce-pack-description">复充送 {{ pack.regular_bonus_points }}，与首充不叠加</small>
    </span>
    <strong class="commerce-pack-price">{{ compactPrice(pack.amount_minor) }}</strong>
   </button>
  </div>
  <div v-else class="product-grid">
   <article v-for="pack in packs" :key="pack.sku" class="product-card glass">
    <h3>{{ pointPackDisplayName(pack.name) }}</h3>
    <p>合计 {{ pack.points }} 电量 · {{ packDescription(pack) }}</p>
    <p>¥{{ (pack.amount_minor/100).toFixed(2) }}</p>
    <button type="button" class="button primary" :disabled="busy || !catalogReady" @click="choose(pack)">选择此档</button>
   </article>
  </div>
  <div v-if="mode === 'catalog'" class="commerce-pack-help">
   <p>充值电量和充值赠电永久有效。<template v-if="dailyPlan">会员开通或续费赠电永久有效，消费时优先使用限时通用电量。</template></p>
   <p v-if="dailyPlan">普通用户和会员签到领取的电量均在下一个北京时间 04:00 到期。普通用户 FREE 次数每日 04:00 自动刷新，付费会员使用 FREE 免签到、不限次。</p>
   <p>支付遇到问题？ <a href="#support" @click.exact.prevent="openPackHelp">联系我们</a></p>
  </div>
  <CommerceSettlement v-if="mode === 'catalog' && selected" class="commerce-charge-settlement" @measure="settlementHeight = $event">
   <div class="commerce-charge-total">
    <span class="commerce-pack-rate">{{ selected.first_recharge || firstRechargeSelected ? (isDoubleRecharge(selected) ? '首充 · 双倍到账' : '首充合计') : '合计' }}</span>
    <div class="commerce-charge-total-line">
     <strong>{{ compactPrice(selected.amount_minor) }}</strong>
     <span>{{ conditionalGift(selected) ? '首笔到账' : '到账' }} {{ selected.points.toLocaleString('zh-CN') }} 电量</span>
    </div>
    <small v-if="selected.channel === 'test'" class="muted">模拟充值，不扣款</small>
   </div>
   <button v-if="android && !scanPack" class="button primary" disabled>当前不可支付</button>
   <button v-else class="button primary" :disabled="busy || !catalogReady || (selected.channel === 'test' && walletLoading)" @click="startRecharge">立即充电</button>
  </CommerceSettlement>
  </template>
  <CommerceSheet v-if="orderSummary && !largeConfirmation" centered label="您的订单" :close-disabled="busy"
   @close="qr ? dismissCode() : closeConfirmation()">
   <section class="wechat-order">
    <h2 tabindex="-1" autofocus>您的订单</h2>
    <div class="wechat-summary">
     <div class="wechat-item">
      <span class="wechat-energy" aria-hidden="true"><Zap :size="19" /></span>
      <strong>{{ conditionalGift(orderSummary) ? '电量充值' : pointPackDisplayName(orderSummary.name) }}</strong>
     </div>
     <div class="wechat-price num">
      <span>¥</span><strong>{{ (orderSummary.amount_minor / 100).toFixed(2) }}</strong>
      <span class="wechat-quantity">/ {{ conditionalGift(orderSummary) ? '首充 ' : '' }}{{ orderSummary.points.toLocaleString('zh-CN') }} 电量</span>
     </div>
     <small v-if="conditionalGift(orderSummary)">本档仅首笔到账享首赠，其他每笔到账 {{ repeatPoints(orderSummary).toLocaleString('zh-CN') }} 电量。</small>
     <small v-else-if="orderSummary.bonus_points">含赠送 {{ orderSummary.bonus_points.toLocaleString('zh-CN') }} 电量</small>
    </div>
    <template v-if="!qr">
     <p v-if="testPack" class="muted">本单使用测试支付，点击任一方式直接到账，不会实际扣款。</p>
     <p v-if="error" role="alert">{{ error }}</p>
     <p v-if="notice" role="status">{{ notice }}</p>
     <p v-if="hasShortfallCap">本次充值最多补足 {{ shortfallCap }} 电量的退款差额，剩余电量到账。</p>
     <p v-if="walletLoading" role="status">正在核对钱包与退款差额…</p>
     <template v-if="walletError">
      <p role="alert">{{ walletError }}</p>
      <button type="button" class="button quiet" :disabled="busy" @click="loadWallet">重新读取钱包</button>
     </template>
    </template>
    <div class="wechat-channels">
     <button type="button" class="button alipay-preview"
      :disabled="!offers('alipay') || busy || (!qr && (!catalogReady || walletLoading || shortfallCap === undefined))" @click="payScan('alipay')">
      <span aria-hidden="true">支</span>支付宝<small v-if="!offers('alipay')">{{ qr ? '原单已选微信' : '暂未开通' }}</small>
     </button>
     <button type="button" class="button primary wechat-pay"
      :disabled="!offers('wechat') || busy || (!qr && (!catalogReady || walletLoading || shortfallCap === undefined))" @click="payScan('wechat')">
      <svg aria-hidden="true" width="23" height="23" viewBox="0 0 32 32" fill="currentColor">
       <path d="M29.7 10.5C30.5 12.1 31 13.7 31 15.6 31 22.5 24.3 28 16 28a19 19 0 0 1-5-.7L5 30l1.1-5.1C3 22.7 1 19.4 1 15.6 1 8.6 7.7 3 16 3c5.4 0 10.1 2.3 12.8 6L14 15.4a1.6 1.6 0 0 1-1.5-.1l-5.7-3.1a.48.48 0 0 0-.6.7l5 7.3c.7 1 1.8 1.2 2.9.5z"/>
      </svg>
      微信支付<small v-if="!offers('wechat')">{{ qr ? '原单已选支付宝' : '暂未开通' }}</small>
     </button>
    </div>
   </section>
  </CommerceSheet>
  <component :is="mode ? CommerceSheet : 'div'" v-else-if="selected && (!mode || confirmOpen) && !largeConfirmation" label="确认购买" :close-disabled="mode ? busy : undefined" @close="closeConfirmation">
  <form class="stack" :class="mode ? 'commerce-confirmation' : 'product-card glass'" @submit.prevent="buy()">
   <p v-if="confirmOpen && error" role="alert">{{ error }}</p>
   <p v-if="confirmOpen && notice" role="status">{{ notice }}</p>
   <h3 :autofocus="mode === 'catalog'" :tabindex="mode === 'catalog' ? -1 : undefined">确认购买 {{ pointPackDisplayName(selected.name) }}</h3>
   <p v-if="selected.channel==='test'" class="muted">本单使用测试支付，不会扣取真实款项。</p>
   <p>¥{{ (selected.amount_minor/100).toFixed(2) }} · 合计 {{ selected.points }} 电量 · {{ packDescription(selected) }}</p>
   <p v-if="hasShortfallCap">本次充值最多补足 {{ shortfallCap }} 电量的退款差额，剩余电量到账。</p>
   <p v-if="walletLoading" role="status">正在核对钱包与退款差额…</p>
   <template v-if="walletError">
    <p role="alert">{{ walletError }}</p>
    <button type="button" class="button quiet" :disabled="busy" @click="loadWallet">重新读取钱包</button>
   </template>
   <label class="field">支付方式
    <select v-model="channel" :disabled="busy">
     <option v-for="item in channels(selected)" :key="item" :value="item">{{ channelLabel(item) }}</option>
    </select>
   </label>
   <label v-if="canScanPayment(client,selected.qr_channels,channel)">
    <input v-model="scan" type="checkbox" :disabled="busy || !!(channel && channel!=='test' && selected.qr_only_channels?.includes(channel))">使用扫码支付
   </label>
   <button type="submit" class="button primary" :disabled="busy || !catalogReady || shortfallCap === undefined">确认下单</button>
   <button type="button" class="button quiet" :disabled="busy" @click="closeConfirmation">取消</button>
  </form>
  </component>
  <CommerceSheet v-if="selected && largeConfirmation" centered label="大额支付确认" :close-disabled="busy" @close="closeConfirmation">
    <div class="stack commerce-confirmation">
      <h3 tabindex="-1" autofocus>确认这一笔</h3>
      <p>金额较大，请再次核对后支付。</p>
      <dl class="commerce-receipt">
        <div><dt>档位</dt><dd>{{ pointPackDisplayName(selected.name) }}</dd></div>
        <div><dt>到账</dt><dd>{{ selected.points }} 电量</dd></div>
        <div><dt>合计</dt><dd>{{ money(selected.amount_minor) }}</dd></div>
      </dl>
      <p v-if="largeConfirmation.shortfallCap">本次最多用 {{ largeConfirmation.shortfallCap }} 电量补足退款差额。</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="notice" role="status">{{ notice }}</p>
      <button class="button primary" type="button" :disabled="busy || !catalogReady || walletLoading" @click="buy(true)">确认支付</button>
      <button class="button quiet" type="button" :disabled="busy" @click="closeConfirmation">再想想</button>
    </div>
  </CommerceSheet>
  <CommerceSheet v-if="paidOrder && webPayment(paidOrder) && receiptLoading" centered label="核对原订单" @close="closePaidReceipt">
   <p role="status">正在核对原单入账和钱包余额…</p>
  </CommerceSheet>
  <CommerceSheet v-else-if="paidOrder" centered label="支付成功" @close="closePaidReceipt">
   <span class="commerce-result-icon" data-tone="success" aria-hidden="true"><Check :size="25" /></span>
   <h2>{{ mode==='membership'?'月卡支付成功':'支付成功' }}</h2>
   <div v-if="availableIncrease !== undefined" class="commerce-result-amount" aria-live="polite">
    <strong>{{ availableIncrease === '0' ? availableIncrease : '+' + availableIncrease }}</strong>
    <p>本次增加的可用电量</p>
   </div>
   <p v-if="paidOrder.channel === 'test' || availableIncrease === undefined" role="status">
    {{ notice || '已确认到账。' }}
   </p>
   <dl v-if="paidReceipt.amountMinor !== undefined || paidReceipt.credited !== undefined || paidReceipt.balance !== undefined" class="commerce-receipt">
    <div v-if="paidOrder.channel !== 'test' && paidReceipt.amountMinor !== undefined">
     <dt>{{ webPayment(paidOrder) && paidReceipt.payerTotalMinor===undefined ? '订单金额' : '实付' }}</dt>
     <dd>{{ money(paidReceipt.payerTotalMinor ?? paidReceipt.amountMinor) }}</dd>
    </div>
    <div v-if="paidReceipt.credited !== undefined"><dt>原单入账</dt><dd>{{ points(paidReceipt.credited) }} 电量</dd></div>
    <div v-if="positive(paidReceipt.repaid)"><dt>用于补差</dt><dd>{{ points(paidReceipt.repaid) }} 电量</dd></div>
    <div v-if="paidReceipt.balance !== undefined"><dt>当前可用余额</dt><dd>{{ points(paidReceipt.balance) }} 电量</dd></div>
   </dl>
   <p v-if="receiptLoading" role="status">正在读取原单入账和钱包余额…</p>
   <template v-else-if="paidReceipt.amountMinor === undefined || availableIncrease === undefined || paidReceipt.balance === undefined">
    <p role="status">入账明细或钱包余额暂时无法读取。</p>
    <button class="button quiet" type="button" @click="loadPaidReceipt">重试读取</button>
   </template>
   <button class="button primary" type="button" @click="openPaidOrders">查看充值记录</button>
   <button class="button quiet" type="button" @click="closePaidReceipt">完成</button>
  </CommerceSheet>
  <CommerceSheet v-if="paymentIssue" centered :label="issueCopy[paymentIssue.kind].title" @close="paymentIssue=undefined">
   <span class="commerce-result-icon" :data-tone="paymentIssue.kind" aria-hidden="true">
    <Clock3 v-if="paymentIssue.kind === 'pending'" :size="25" /><CircleAlert v-else :size="25" />
   </span>
   <h2>{{ paymentIssue.kind === 'closed' ? '这一笔没有完成' : issueCopy[paymentIssue.kind].title }}</h2>
   <p role="status">{{ issueCopy[paymentIssue.kind].text }}{{ paymentIssue.kind==='pending' && webPayment(paymentIssue.order) ? ' 如已退款或记录有误，请联系客服。' : '' }}</p>
   <button class="button primary" type="button" :disabled="busy" @click="resolvePaymentIssue()">{{ issueCopy[paymentIssue.kind].action }}</button>
   <button v-if="paymentIssue.retryCode" class="button quiet" type="button" :disabled="busy" @click="resolvePaymentIssue(true)">重新获取原付款码</button>
   <button class="button quiet" type="button" @click="paymentIssue=undefined">稍后再说</button>
  </CommerceSheet>
  <component :is="mode ? CommerceSheet : 'div'" v-if="qr && !qr.reviewing" :key="qr.order.order_id"
   centered :label="qr.pack ? '扫码确认' : '订单付款码'" @close="dismissCode">
    <PaymentQr :url="qr.url" :expires="qr.expires" :channel="paymentNames[qr.channel]" :embedded="!!mode" :busy="busy" :notice="notice"
     :alipay-page="qr.alipayPage" :wechat-amount="qr.pack ? money(qr.pack.amount_minor) : (qr.channel==='alipay'||mode==='membership') && qr.order.amount_minor ? money(qr.order.amount_minor) : undefined"
     @check="run(() => checkOrder(qr!.order,webPayment(qr!.order) ? qr : undefined))" @close="leaveCode" @poll="observeQr" />
  </component>
  <section v-if="mode !== 'catalog' && mode !== 'membership'" class="stack commerce-history" :class="{ 'commerce-history--compact': mode === 'history' }" :aria-label="mode === 'history' ? '充值与会员订单' : '充值订单'">
   <h2 v-if="mode !== 'history'">充值订单</h2>
   <p v-if="historyLoading" role="status">正在读取订单…</p>
   <p v-if="historyReady && !orders.length && !historyLoading && !historyError">{{ mode === 'history' ? '此时间段暂无充值或会员订单。' : '暂无订单。' }}</p>
   <div v-if="orders.length" class="glass commerce-card recharge-order-list">
    <article v-for="order in orders" :key="(order.kind??'points') + order.order_id" class="recharge-order">
     <div class="recharge-order-content">
      <div class="recharge-order-heading">
       <span class="recharge-order-icon" aria-hidden="true"><CreditCard v-if="order.kind === 'membership'" :size="16" /><Zap v-else :size="16" /></span>
       <div class="recharge-order-title">
        <h3 v-if="mode === 'history' && order.kind !== 'membership' && order.kind !== 'legacy' && order.amount_minor != null">
         {{ compactPrice(order.amount_minor) }} 档<span v-if="hasHistoryCredit(order)"> · {{ points(order.credited_points) }} 电量</span>
        </h3>
        <h3 v-else>{{ order.kind === 'membership' ? order.pack_name ?? order.sku : pointPackDisplayName(order.pack_name ?? order.sku) }}</h3>
        <p v-if="mode === 'history'" class="muted recharge-order-meta">
         <time v-if="order.created_at" :datetime="order.created_at">{{ historyTime.format(new Date(order.created_at)) }}</time>
         <span>{{ order.kind === 'legacy' ? '历史充值' : channelLabel(order.channel) }}</span>
        </p>
       </div>
       <p class="recharge-order-status">
        {{ historyStatus(order) }}
       </p>
      </div>
      <div class="recharge-order-data">
       <p v-if="mode !== 'history' && order.kind === 'legacy' && order.legacy_snapshot?.points">套餐 {{ legacyPoints(order.legacy_snapshot.points) }} 电量</p>
       <p v-else-if="mode !== 'history' && order.kind === 'legacy' && order.legacy_snapshot?.price">原价 {{ legacyPoints(order.legacy_snapshot.price) }} 电量</p>
       <p v-if="mode !== 'history' && order.membership_rewards">开通赠电 {{ order.membership_rewards.opening_points.toLocaleString('zh-CN') }} · 发放净额 {{ formatWalletAmount(order.membership_rewards.net_points) }}</p>
       <p v-if="mode !== 'history' && order.kind === 'membership' && order.membership_expires_at">原单权益到期 {{ shanghai.format(new Date(order.membership_expires_at)) }}</p>
       <p v-if="mode && positive(order.repaid_shortfall_points)">原单用于补差 {{ points(order.repaid_shortfall_points) }} 电量</p>
       <p v-if="mode && refundedCash(order)">现金实退 {{ money(refundedCash(order)!) }}</p>
       <p v-if="mode && positive(order.reclaimed_principal_points)">账本已收回本金 {{ points(order.reclaimed_principal_points) }} 电量</p>
       <p v-if="mode && order.refund_accounting_pending">退款本金待核对</p>
       <button v-if="mode !== 'history' && order.kind === 'membership' && (order.status === 'awaiting_payment' || order.membership_rewards) && merchantPayments(app.capabilities)"
         type="button" class="button quiet" @click="navigate({page:'charging',tab:'membership',id:order.order_id})">查看原会员订单</button>
       <button v-if="client!=='h5' && order.kind !== 'membership' && order.kind !== 'legacy' && continueOrder(order)" type="button" class="button quiet" :disabled="busy" @click="run(owner => checkout(order,owner))">继续支付原订单</button>
       <button v-if="client!=='h5' && (!android||androidOrder(order)) && order.kind !== 'membership' && order.kind !== 'legacy' && (((order.channel==='alipay'||webPayment(order)) && order.payment_review_pending) || (order.channel!=='test' && order.status==='awaiting_payment'))" type="button" class="button quiet" :disabled="busy" @click="run(() => checkOrder(order))">查询支付结果</button>
      </div>
     </div>
    </article>
   </div>
   <section v-if="mode === 'history' && (historyWindow || historyError)" class="glass commerce-card recharge-order-earlier">
    <span class="recharge-order-icon" aria-hidden="true"><ReceiptText :size="19" /></span>
    <h2>更早的记录</h2>
    <p v-if="historyWindow" class="muted">
     {{ historyDate(historyWindow.from) }} 至 {{ historyDate(historyWindow.through) }} · 共 {{ historyWindow.total }} 笔
    </p>
    <p v-if="historyError" role="alert">{{ historyError }}</p>
    <button v-if="historyError" type="button" class="button quiet" @click="loadHistory(failedCursor,false,failedWindow)">重试读取订单</button>
    <button v-else-if="cursor" type="button" class="button quiet" :disabled="historyLoading" @click="loadHistory(cursor)">更多本时段订单</button>
    <button v-else-if="historyWindow?.earlier_window" type="button" class="button quiet" :disabled="historyLoading" @click="loadHistory(undefined,true,historyWindow.earlier_window)">更早六个月</button>
    <p v-else-if="!historyLoading" class="muted">没有更早的记录。</p>
   </section>
   <template v-else-if="mode !== 'history'">
    <p v-if="historyError" role="alert">{{ historyError }}</p>
    <button v-if="historyError" type="button" class="button quiet" @click="loadHistory(failedCursor,false,failedWindow)">重试读取订单</button>
    <button v-else-if="cursor" type="button" class="button quiet" :disabled="historyLoading" @click="loadHistory(cursor)">更早订单</button>
   </template>
  </section>
  <button v-if="!mode" type="button" class="button quiet" @click="navigate('wallet')">返回钱包</button>
 </section>
</template>

<style scoped>
.recharge-order-summary, .recharge-order-meta {
 display: flex;
 flex-wrap: wrap;
 gap: 2px 8px;
}
.recharge-order-summary {
 margin-block-start: 4px;
 font-size: var(--text-13);
}
.recharge-order-meta span { white-space: nowrap; }
.commerce-history:not(.commerce-history--compact) :is(.recharge-order-content, .recharge-order-heading) { display: contents; }
.commerce-history--compact { gap: 14px; }
.commerce-history--compact .recharge-order {
 display: block;
 padding: 0;
}
.recharge-order-heading {
 display: grid;
 grid-template-columns: auto minmax(0, 1fr) minmax(0, max-content);
 align-items: center;
 gap: 8px 10px;
 min-height: 64px;
 padding-block: 10px;
}
.commerce-history--compact .recharge-order-icon {
 width: 34px;
 height: 34px;
 margin: 0;
 box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 8%, transparent);
}
.commerce-history--compact .recharge-order-title h3 { font-weight: 500; }
.commerce-history--compact .recharge-order-title .muted { margin-block-start: 3px; }
.commerce-history--compact .recharge-order-meta {
 gap: 2px 5px;
}
.commerce-history--compact .recharge-order-meta span::before {
 content: '·';
 margin-inline-end: 5px;
}
.commerce-history--compact .recharge-order-status {
 align-self: center;
 max-width: 7em;
 color: var(--muted);
 text-align: end;
}
.commerce-history--compact .recharge-order-data:empty { display: none; }
.commerce-history--compact .recharge-order-data {
 padding-block-end: 12px;
 padding-inline-start: 44px;
}
.recharge-order-earlier {
 display: grid;
 justify-items: center;
 gap: 8px;
 text-align: center;
 padding-block: 20px;
}
.recharge-order-earlier :is(h2,p) { margin: 0; }
.recharge-order-earlier h2 { font-size: var(--text-15); font-weight: 500; }
.recharge-order-earlier p { font-size: var(--text-12); }
.commerce-history--compact .recharge-order-earlier .recharge-order-icon {
 width: 42px;
 height: 42px;
 margin-block-end: 4px;
}
@media (max-width: 350px) {
 .recharge-order-heading { gap: 6px 8px; }
 .commerce-history--compact .recharge-order-icon { width: 28px; height: 28px; }
 .commerce-history--compact .recharge-order-data { padding-inline-start: 36px; }
}
</style>
