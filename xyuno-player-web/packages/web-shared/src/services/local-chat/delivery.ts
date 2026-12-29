import { releaseWrites } from './idle';
import { playerPlatform } from '../player-platform';
import { digest } from '../../../../contracts/runtime/device-memory.mjs';
import type { GatewayApi } from '../api';

type Row=Record<string,any>;
export type Delivery={
  room:string; key:string; proof:string; login:string; source:string; path:string;
  writeIds?:[string,string];
  revision:number; anchor?:string; quote?:Row; created:number; epoch:string; saved?:string; stop?:boolean;
};
export const deliveryPath=(path:string)=>/^\/conversations\/[\w-]+\/(turns|candidates)$/.test(path);
export const marker=(owner:string,id:string)=>[owner,'delivery',id];
export const sourceOf=(room:Row,profile?:string,confirmed?:string)=>digest(JSON.stringify([
  room.snapshot,room.screen.conversation.revision,room.screen.messages.items.at(-1)?.id,
  room.screen.candidates?.items?.map((row:Row)=>row.id),profile,confirmed,
]));
export function pending(db:IDBDatabase,owner:string,id:string) {
  return new Promise<Delivery|undefined>((resolve,reject)=>{
    const r=db.transaction('profiles').objectStore('profiles').get(marker(owner,id));
    r.onsuccess=()=>resolve(r.result);
    r.onerror=()=>reject(r.error);
  });
}

// A stale process id must never be reused to register a new reply. Reading it
// overlaps the local login and branch proofs, never a generation or recovery.
export async function currentEpoch(api:GatewayApi,signal?:AbortSignal):Promise<string> {
  const cap=await api.request<Row>('/api/v1/local-chat/operations','GET',undefined,undefined,signal)
    .catch(()=>undefined);
  if (signal?.aborted) throw Object.assign(new Error('操作已停止。'),{code:'cancelled'});
  if (cap?.delivery!==2 || typeof cap.epoch!=='string' || !cap.epoch.trim())
    throw Object.assign(new Error(playerPlatform ? '无法确认聊天服务状态，本次未发送。请检查网络或更新应用。' : '无法确认聊天服务状态，本次未发送。请刷新后再试。'),{code:'delivery_unavailable'});
  return cap.epoch;
}

export const deliveryProof=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');

export async function begin(db:IDBDatabase,api:GatewayApi,owner:string,id:string,path:string,
  key:string,current:Row,profile:string|undefined,value:Row,processId:string|Promise<string>,confirmed?:string,
  writeIds?:Delivery['writeIds']):Promise<Delivery> {
  const proof=deliveryProof();
  const [epoch,login,source]=await Promise.all([processId,api.deliveryLogin(),sourceOf(current,profile,confirmed)]);
  const item:Delivery={room:id,key,path,proof,epoch,created:Date.now(),login,source,revision:value.expected_revision,
    ...(writeIds && {writeIds}),
    anchor:value.replace_message_id || current.screen.messages.items.at(-1)?.id,
    quote:value.chat_quote && JSON.parse(JSON.stringify(value.chat_quote))};
  await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction(['profiles','rooms'],'readwrite',{durability:'strict'});
    const profiles=tx.objectStore('profiles'), slot=marker(owner,id);
    const prior=profiles.get(slot), original=tx.objectStore('rooms').get([owner,id]), traits=profiles.get(owner);
    const projection=profiles.get([owner,'confirmed']);
    let busy=false;
    tx.oncomplete=()=>resolve();
    tx.onabort=()=>reject(new Error(busy ? '本轮仍在处理中，请查询原结果。' : '本机状态已变化或空间不足，本次请求尚未发送。'));
    projection.onsuccess=()=>{
      busy=!prior.result?.saved && prior.result?.login===item.login && prior.result.created>Date.now()-420000;
      if (busy || !api.sessionCurrent() || original.result?.snapshot!==current.snapshot ||
          traits.result!==profile || projection.result!==confirmed || current.screen.conversation.revision!==item.revision) return tx.abort();
      profiles.put(item,slot);
    };
  });
  return item;
}

export function forget(db:IDBDatabase,owner:string,item:Delivery) {
  return new Promise<void>((resolve,reject)=>{
    const tx=db.transaction('profiles','readwrite');
    const profiles=tx.objectStore('profiles'), slot=marker(owner,item.room), r=profiles.get(slot);
    tx.oncomplete=()=>resolve();
    tx.onabort=()=>reject(new Error('无法更新本机请求状态。'));
    r.onsuccess=()=>{if (r.result?.key===item.key && r.result.proof===item.proof) profiles.delete(slot);};
  });
}

export async function control(api:GatewayApi,item:Delivery,action:string,signal?:AbortSignal,version?:string) {
  if (await api.deliveryLogin()!==item.login) throw new Error('登录状态已变化。');
  return api.request<Row>('/api/v1/local-chat/operations','POST',
    {key:item.key,proof:item.proof,action,epoch:item.epoch,version},undefined,signal);
}

// The same transaction that mutates the room also consumes its one-use delivery.
// All tabs, including those without Web Locks, contend on this record.
export function applied(tx:IDBTransaction,owner:string,item:Delivery,version:string,current:()=>boolean,recovered=false) {
  const profiles=tx.objectStore('profiles'), slot=marker(owner,item.room);
  const importing=profiles.get([owner,'pendingImport']);
  const request=profiles.get(slot);
  request.onsuccess=()=>{
    const row:Delivery|undefined=request.result;
    if (importing.result?.ids?.includes(item.room) || !current() || !version || row?.proof!==item.proof || row.key!==item.key ||
        row.login!==item.login || row.source!==item.source || row.saved) return tx.abort();
    if (recovered && Array.isArray(row.writeIds) && row.writeIds.length===2)
      releaseWrites(tx,owner,row.writeIds);
    profiles.put({...row,saved:version},slot);
  };
}
export async function acknowledge(db:IDBDatabase,api:GatewayApi,owner:string,item:Delivery) {
  if (!item.saved) return;
  const receipt=await control(api,item,'ack',undefined,item.saved);
  if (['saved','expired','lost','unknown'].includes(receipt.state)) await forget(db,owner,item);
}
export async function requestStop(db:IDBDatabase,owner:string,item:Delivery) {
  await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction('profiles','readwrite');
    const profiles=tx.objectStore('profiles'), slot=marker(owner,item.room), r=profiles.get(slot);
    tx.oncomplete=()=>resolve();
    tx.onabort=()=>reject(new Error('停止尚未确认，请查询结果。'));
    r.onsuccess=()=>{
      if (r.result?.proof===item.proof && !r.result.saved) profiles.put({...r.result,stop:true},slot);
    };
  });
}
