import { playerPlatform } from '../../../../packages/web-shared/src/services/player-platform';
import { Capacitor, registerPlugin } from '@capacitor/core';

export const paymentNames = { alipay: '支付宝', wechat: '微信支付', apple:'App Store' };
export type PaymentChannel = keyof typeof paymentNames;
export type PaymentClient = 'android' | 'h5' | 'ios';
export function paymentClient(): PaymentClient | undefined {
  if (playerPlatform) return 'android';
  if (!Capacitor.isNativePlatform()) return 'h5';
  if (Capacitor.getPlatform() === 'ios') return 'ios';
  if (Capacitor.getPlatform() === 'android') return 'android';
}

type NativeAction = {kind:'alipay-app';order:string} | {
  kind:'wechat-app';appid:string;partnerid:string;prepayid:string;package:string;noncestr:string;timestamp:string;sign:string
};
export type Checkout = {kind:'storekit';product:string;order:string;amount:number} | NativeAction | {kind:'redirect';url:string} | {kind:'qr';url:string;expires_at:string} | {status:'paid'};
type CloudOffer = {state:'offer';id:string;price:string;name:string;description:string};
export type CloudPurchaseClient = {
  offer():Promise<CloudOffer|{state:'recovered'}>;
  buy(offer:string):Promise<{state:'cancelled'|'pending'|'verified'}>;
  recover(history:boolean):Promise<{recovered:number}>;
};
export const storekit=registerPlugin<{
  buy(args:{product:string;order:string;amount:number}):Promise<{state:'cancelled'|'pending'}|{state:'verified';id:string;receipt:string}>;
  unfinished():Promise<{items:{order:string;id:string;receipt:string}[]}>;
  finish(args:{order:string;id:string;account:string}):Promise<{finished:boolean}>;
  cloudAvailable():Promise<{available:boolean}>;
  cloudOffer(args:{account:string}):Promise<Awaited<ReturnType<CloudPurchaseClient['offer']>>>;
  buyCloud(args:{account:string;offer:string}):Promise<Awaited<ReturnType<CloudPurchaseClient['buy']>>>;
  recoverCloud(args:{account:string;history:boolean}):Promise<{recovered:number}>;
}>('PlayerStoreKit');

type StoreKitReceipt = {order:string;id:string;receipt:string};
type ReceiptResult = {status:'paid'|'refunded';kind:'points'|'membership'};
type StoreKitConfirmation = ReceiptResult & {finished:boolean};
type ReceiptRequest = (order:string,receipt:string)=>Promise<ReceiptResult>;
type StoreKitRecovery = {recovered:boolean;pending:boolean;refunded:boolean};
export const storeKitPendingNotice='有待核验的 App Store 交易。';
const storeKitRefundNotice='原订单已退款。';

export function storeKitCheckoutNotice(result:StoreKitConfirmation|undefined,paidNotice:string) {
  if(result?.status==='refunded')return storeKitRefundNotice+(result.finished?'':storeKitPendingNotice);
  return result?.finished?paidNotice:storeKitPendingNotice;
}

export function storeKitRecoveryNotice({recovered,pending,refunded}:StoreKitRecovery) {
  const refund=refunded?'有 App Store 原订单已退款。':'';
  if(recovered&&pending)return refund+'部分 App Store 交易已完成，仍有待核验的 App Store 交易。';
  if(pending)return refund+storeKitPendingNotice;
  return refund+(recovered?'App Store 交易已完成。':'');
}

export async function confirmStoreKitReceipt(transaction:StoreKitReceipt,account:string,current:()=>boolean,request:ReceiptRequest):Promise<StoreKitConfirmation|undefined> {
  if(!account||!current())return;
  const result=await request(transaction.order,transaction.receipt);
  if(!current()||(result.status!=='paid'&&result.status!=='refunded')||
    (result.kind!=='points'&&result.kind!=='membership'))return;
  const finish=await storekit.finish({order:transaction.order,id:transaction.id,account}).catch(()=>undefined);
  if(!current())return;
  if(!finish)return {...result,finished:false};
  if(finish.finished)return {...result,finished:true};
  const queue=await storekit.unfinished().catch(()=>undefined);
  if(!current())return;
  return {...result,finished:!!queue&&!queue.items.some(item=>item.id===transaction.id&&item.order===transaction.order)};
}

export async function recoverStoreKitReceipts(account:string,current:()=>boolean,request:ReceiptRequest):Promise<StoreKitRecovery> {
  const empty={recovered:false,pending:false,refunded:false};
  if(!account||!current())return empty;
  const recovery={...empty};
  const {items}=await storekit.unfinished();
  for(const transaction of items){
    if(!current())return empty;
    try{
      const result=await confirmStoreKitReceipt(transaction,account,current,request);
      if(result?.finished)recovery.recovered=true;
      else recovery.pending=true;
      if(result?.status==='refunded')recovery.refunded=true;
    }catch(cause){
      // StoreKit is installation-wide. A receipt belonging to another player stays unfinished.
      const error=cause as {code?:string;message?:string};
      if((error.code??error.message)?.toUpperCase()!=='NOT_FOUND')recovery.pending=true;
    }
  }
  return current()?recovery:empty;
}

export function canScanPayment(client:PaymentClient|undefined,channels:readonly string[]|undefined,channel:string|undefined) {
  return (client==='h5'||client==='android')&&!!channel&&!!channels?.includes(channel);
}

export function canContinuePayment(client:PaymentClient|undefined,orderedClient:string|undefined) {
  return !!client&&(client===orderedClient||(orderedClient==='qr'&&(client==='h5'||client==='android')));
}

export async function cloudPurchaseClient(account:string):Promise<CloudPurchaseClient|undefined> {
  if (paymentClient()!=='ios' || !Capacitor.isPluginAvailable('PlayerStoreKit')) return;
  const capability=await storekit.cloudAvailable().catch(()=>undefined);
  if (!capability?.available) return;
  return {
    offer:()=>storekit.cloudOffer({account}),
    buy:offer=>storekit.buyCloud({account,offer}),
    recover:history=>storekit.recoverCloud({account,history}),
  };
}
const bridge = registerPlugin<{start(action:NativeAction):Promise<{cancelled?:boolean}|undefined>}>('PlayerPayment');

export async function openCheckout(channel:PaymentChannel, action:Checkout) {
  if ('status' in action) return;
  if (action.kind === 'redirect' && paymentClient() === 'h5') {
    const target = new URL(action.url);
    const expected = channel === 'alipay' ? 'https://openapi.alipay.com' : 'https://wx.tenpay.com';
    if (target.origin !== expected || target.username || target.password) throw new Error('支付跳转地址无效');
    window.location.assign(target.href);
    return;
  }
  if (paymentClient() === 'android' && action.kind === (channel === 'alipay' ? 'alipay-app' : 'wechat-app')) {
    return (await bridge.start(action as NativeAction))?.cancelled===true?'cancelled':undefined;
  }
  throw new Error('请从下单时选择的客户端继续支付');
}
