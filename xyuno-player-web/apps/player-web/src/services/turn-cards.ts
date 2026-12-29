import { playerPlatform } from '../../../../packages/web-shared/src/services/player-platform';
import { Capacitor } from '@capacitor/core';
import { turnCardId } from './commerce-contract';
import { z } from 'zod';
import { app, businessClient } from '../../../../packages/web-shared/src/store';

import { localConversationFetch } from './local-chat/conversation-route';

const cardSchema=z.object({
  card_id:turnCardId,work_id:z.string(),model_route:z.string(),rate_version:z.string(),
  initial_turns:z.number().int(),available_turns:z.number().int(),held_turns:z.number().int(),
  used_turns:z.number().int(),expires_at:z.iso.datetime({offset:true}),expired:z.boolean(),
});
const entrySchema=z.object({
  turn_id:z.uuid(),phase:z.enum(['held','settled','released','reversed']),
  held_at:z.iso.datetime({offset:true}),finished_at:z.iso.datetime({offset:true}).nullable(),
  reversed_at:z.iso.datetime({offset:true}).nullable(),
});
const page={next_cursor:turnCardId.nullable()};
const workSchema=z.object({id:z.string(),name:z.string(),kind:z.string(),cover_url:z.string().nullable()});
const root='/api/v1/chat-turn-cards';
export type HeldTurnCard=z.infer<typeof cardSchema>;
export const turnCardMessages:Record<string,string>={
  TURN_CARD_UNAVAILABLE:'这张电卡当前不可用，请返回卡夹查看。',
  TURN_CARD_MISMATCH:'这张电卡仅限绑定作品和指定模型使用。',
  TURN_CARD_EXPIRED:'这张电卡已到期，请返回卡夹选择其他电卡。',
  TURN_CARD_EXHAUSTED:'这张电卡暂无可用轮次，请返回卡夹查看。',
  TURN_CARD_QUOTE_CHANGED:'电卡报价已更新，请重新确认。',
};
export function turnCardStatus(card:HeldTurnCard) {
  if (card.expired || Date.parse(card.expires_at)<=Date.now()) return '已到期';
  if (card.available_turns>0) return '剩 '+card.available_turns+' 轮';
  return card.held_turns>0?'轮次占用中':'已用尽';
}
export const turnCardAvailable=()=>!!playerPlatform || !Capacitor.isNativePlatform();
export const cardDate=(value:string)=>new Intl.DateTimeFormat('zh-CN',{
  timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',
}).format(new Date(value));
export function cardModel(route:string) {
  return app.configurations.find(model=>model.id===route)?.name ?? route;
}
async function read(path:string,signal?:AbortSignal,base=root) {
  const owner=app.key;
  if (!businessClient() || !turnCardAvailable()) throw new Error('TURN_CARD_UNAVAILABLE');
  const response=await localConversationFetch(owner)(base+path,{signal});
  if (owner!==app.key) throw new Error('TURN_CARD_UNAVAILABLE');
  if (!response.ok) {
    const error=await response.json().catch(()=>({}));
    throw Object.assign(new Error(error.code??error.error??'TURN_CARD_UNAVAILABLE'),{status:response.status});
  }
  return response.json();
}
export async function walletTurnCards(after?:string|null,signal?:AbortSignal) {
 const owner=app.key;
 const response=await localConversationFetch(owner)('/api/v1/wallet/sources?view=turn_cards&limit=20'+(after?'&cursor='+encodeURIComponent(after):''),{signal});
 if(owner!==app.key || !response.ok)throw new Error('TURN_CARD_UNAVAILABLE');
 return z.object({items:z.array(cardSchema.extend({work:workSchema.nullable()})),next_cursor:z.string().nullable(),
   total:z.number().int().nonnegative(),holding_limit:z.number().int().nullable()}).parse(await response.json());
}
export async function listHeldTurnCards(after?:string|null,signal?:AbortSignal) {
  return z.object({items:z.array(cardSchema),...page}).parse(await read('?limit=20'+(after?'&cursor='+after:''),signal));
}
export async function heldTurnCardUses(id:string,after?:string|null,signal?:AbortSignal,view?:'day',wallet=false) {
  const query=new URLSearchParams({limit:'10'});
  if (view&&!wallet) query.set('view',view);
  if (after) query.set('cursor',after);
  return z.object({card:cardSchema,items:z.array(entrySchema),next_cursor:(view||wallet?z.string():turnCardId).nullable()})
    .parse(wallet ? await read('?view=turn_card_history&card_id='+turnCardId.parse(id)+'&'+query,signal,'/api/v1/wallet/sources') : await read('/'+turnCardId.parse(id)+'/uses?'+query,signal));
}
export async function heldTurnCardWorks(cards:HeldTurnCard[]) {
  if (!cards.length) return [];
  const query=new URLSearchParams();
  for (const id of new Set(cards.map(card=>card.work_id))) query.append('ids',id);
  const response=await businessClient()?.read('/catalog/works/status?'+query);
  return z.object({items:z.array(z.object({id:z.string(),name:z.string(),kind:z.string()}))}).parse(response).items;
}

// Keep only the active session's last complete card-list snapshot in memory.
type WalletCardPage=Awaited<ReturnType<typeof walletTurnCards>>;
let walletCardSnapshot:{owner:string;page:WalletCardPage}|undefined;
export function cachedWalletCards(owner:string){
 if(walletCardSnapshot?.owner!==owner)walletCardSnapshot=undefined;
 return walletCardSnapshot?.page;
}
export function rememberWalletCards(owner:string,page:WalletCardPage,more=false){
 if(owner!==app.key)return;
 const previous=cachedWalletCards(owner);
 walletCardSnapshot={owner,page:more&&previous?{...page,items:[...previous.items,...page.items]}:page};
}
export function clearWalletCards(){walletCardSnapshot=undefined;}
