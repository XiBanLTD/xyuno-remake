import { digest, MEMORY_VERSION, readMemorySources } from '../../../../contracts/runtime/device-memory.mjs';
import { operation, selectWindow } from '../../../../contracts/runtime/device-window.mjs';
import type { GatewayApi } from '../api';

type Row = Record<string,any>;
type Get = (ref:string)=>Promise<any>;
const missingMessage = '本机会话材料缺失，请重新打开或从备份恢复。';
export const missing = () => new Error(missingMessage);
// Only an absent lookup can mean a concurrent commit retired this reference.
// A bad digest or malformed record must still fail integrity checks.
export class AbsentMaterial extends Error {
  constructor() { super(missingMessage); }
}

// Never send ciphertext or player input for the one-time memory proof.
export async function upgradeMemory(api:GatewayApi,owner:string,id:string,current:Row,get:Get,signal?:AbortSignal) {
  const {visited}=await readMemorySources(current.head,async hash=>{
    const page=current.pages?.[hash] ?? await get('page:'+hash);
    if (!page || await digest(JSON.stringify(page))!==hash) throw missing();
    return page;
  });
  const delta=await api.request<Row>('/api/v1/local-chat','POST',{
    owner,method:'GET',path:'/conversations/'+id+'/view?candidates=latest',reopen:true,
    protocol:3,indexOnly:true,rebind:true,snapshot:current.snapshot,pages:Object.fromEntries(visited),
  },undefined,signal);
  if (!delta.snapshot || delta.changes?.memoryVersion!==MEMORY_VERSION) throw missing();
  const retired=new Set<string>(delta.retired);
  const checked=await readMemorySources(delta.changes,async hash=>{
    if (retired.has(hash)) throw missing();
    if (visited.has(hash)) return visited.get(hash)!;
    const page=delta.pages?.[hash];
    if (!page || await digest(JSON.stringify(page))!==hash) throw missing();
    return page;
  });
  if ([...retired].some(hash=>!visited.has(hash)) ||
      Object.keys(delta.pages).some(hash=>visited.has(hash) || !checked.visited.has(hash))) throw missing();
  return delta;
}

// A legacy device already has the sealed full work. Send it once on its
// own, never the plaintext screen cache or the rest of the conversation.
export async function upgradeWork(api:GatewayApi,owner:string,id:string,current:Row,get:Get,signal?:AbortSignal) {
  const ref=current.head.attached.work;
  const patch=await api.request<Row>('/api/v1/local-chat','POST',{
    owner,method:'GET',path:'/conversations/'+id+'/view?candidates=latest',reopen:true,
    protocol:3,indexOnly:true,projectWork:true,snapshot:current.snapshot,parts:await verifyParts([ref],get),
  },undefined,signal);
  await verifyProjection(current.head,patch);
  return patch;
}

export async function verifyProjection(head:Row,patch:Row) {
  const {attached}=patch.changes || {};
  if (!patch.snapshot || !attached?.chatWork || attached.work!==head.attached.work ||
      patch.changes.revision!==head.revision) throw missing();
  await verifyParts([attached.chatWork],async ref=>patch.parts?.[ref]);
}

export async function verifyParts(refs:string[], get:Get) {
  const parts:Row = {};
  for (let i=0;i<refs.length;i+=128) {
    const entries=await Promise.all(refs.slice(i,i+128).map(async ref=>{
      const bytes=await get(ref);
      if (bytes === undefined) throw new AbsentMaterial();
      if (typeof bytes!=='string' || await digest(bytes)!==ref) throw missing();
      return [ref,bytes];
    }));
    Object.assign(parts,Object.fromEntries(entries));
  }
  return parts;
}

// Backups are independently verified from the authenticated roots, including
// inactive branches, historical prompts and records outside the first screen.
export async function verifyArchive(head:Row,entry:Row) {
  const pages:Row={}, refs=new Set<string>(Object.values(head.attached || {}));
  async function visit(p:Row):Promise<void> {
    const node=entry.pages?.[p.hash];
    if (!node || await digest(JSON.stringify(node))!==p.hash) throw missing();
    pages[p.hash]=node;
    if (p.level) await Promise.all(node.children.map(visit));
    else for (const m of node.rows) refs.add(m.ref);
  }
  for (const peaks of Object.values(head.roots) as Row[][]) await Promise.all(peaks.map(visit));
  return {pages,parts:await verifyParts([...refs],async ref=>entry.parts?.[ref])};
}

export function mergeReply(reply:Row,current?:Row) {
  const head={...current?.head,...reply.changes,roots:{...current?.head?.roots,...reply.changes?.roots}};
  let saves=reply.saves ?? current?.saves;
  if (!reply.saves && saves && reply.delta) {
    const old=(current?.head.roots.messages || []).reduce((n:number,m:Row)=>n+(m.users || 0),0);
    saves={...saves,items:saves.items.map((item:Row)=>({...item,later_turns:item.later_turns+reply.delta.users-old}))};
  }
  return {snapshot:reply.snapshot,head,notice:reply.notice ?? current?.notice,screen:reply.screen,state:reply.state ?? current?.state,saves};
}

export function updateParts(tx:IDBTransaction,key:string[],reply:Row) {
  const store=tx.objectStore('parts');
  for (const ref of reply.retired || []) {
    store.delete([...key,ref]);
    store.delete([...key,'page:'+ref]);
  }
  for (const [ref,bytes] of Object.entries(reply.parts || {})) store.put(bytes,[...key,ref]);
  for (const [ref,node] of Object.entries(reply.pages || {}) as [string,Row][]) {
    store.put(node,[...key,'page:'+ref]);
    for (const m of node.rows || []) if (m.role && m.seq) store.put(m.seq,[...key,'seq:'+m.id]);
  }
}

// Supplementation is only possible before acceptance. Never replay a write,
// a stream, or the submitted input after losing an HTTP response.
export async function exchange(api:GatewayApi, current:Row, base:Row, get:Get, profile?:string,
  key?:string, signal?:AbortSignal, hook?:(frame:Row)=>void|Promise<void>,confirmed?:string,
  beforeSend?:()=>Promise<void>, awaitingParts?:()=>void) {
  const {path,method,value,owner}=base;
  if (method==='GET' && path.endsWith('/work-preview?notice=1'))
    return api.request<Row>('/api/v1/local-chat','POST',{...base,protocol:3,snapshot:current.notice},key,signal);
  const op=operation(path,method,value);
  const head={...current.head};
  const seek:Row={};
  for (const id of [op.cut,value?.message_id,...(value?.message_ids || []),...(value?.source_message_ids || [])]) {
    if (typeof id==='string') seek[id]=await get('seq:'+id);
  }
  const pages:Row={}, parts:Row={};
  const load=async (hash:string)=>{
    const node=current.pages?.[hash] ?? await get('page:'+hash);
    if (node === undefined) throw new AbsentMaterial();
    if (!node) throw missing();
    pages[hash]=node;
    return node;
  };
  const bytes=async (ref:string)=>current.parts?.[ref] ?? await get(ref);
  const collect=async ()=>{
    const {selected}=await selectWindow(head,{...base,seek},load);
    const refs=[...selected.keys()].filter(ref=>!parts[ref]);
    Object.assign(parts,await verifyParts(refs,bytes));
  };
  const wantsProfile=op.context && (head.injectProfile || op.op==='close' && head.extractProfile);
  const prepare=op.context && head.memory && head.roots.conversation_memory_blocks.length && !head.capacity;
  if (!prepare) await collect();
  let body:Row={...base,seek,protocol:3,snapshot:current.snapshot,pages,parts,hasProfile:!!profile,
    hasProjection:!!confirmed,...(wantsProfile ? (confirmed && op.op!=='close' ? {confirmed} : {profile}) : {})};
  // Supplements omit the original value. Keep the decision on the original operation.
  const trackActivity=op.resay && value?.chat_quote?.model==='hachimi4argon';
  for (;;) {
    if (beforeSend) await beforeSend();
    const reply=await api.request<Row>('/api/v1/local-chat','POST',body,key,signal,hook,trackActivity);
    if (!reply.supplement) {
      if (reply.reuseWork) reply.result.work_snapshot=current.screen.conversation.work_snapshot;
      return reply;
    }
    const {supplement,need}=reply;
    // Only a positive pre-dispatch response can clear the sent flag. A
    // transport error on any subsequent POST is still an unknown outcome.
    if (typeof supplement==='string' && need && typeof need==='object') awaitingParts?.();
    const next:Row={owner,method,path,protocol:3,supplement};
    try {
      const sentPages=new Set(Object.keys(pages)),sentParts=new Set(Object.keys(parts));
      if (need.profile) next.profile=profile;
      if (need.capacity!==undefined || need.extractProfile!==undefined || need.recentMessages!==undefined) {
        Object.assign(head,need);
        await collect();
      }
      for (const hash of need.pages || []) await load(hash);
      if (need.parts) Object.assign(parts,await verifyParts(need.parts,bytes));
      next.pages=Object.fromEntries(Object.entries(pages).filter(([ref])=>!sentPages.has(ref)));
      next.parts=Object.fromEntries(Object.entries(parts).filter(([ref])=>!sentParts.has(ref)));
      signal?.throwIfAborted();
      body=next;
    } catch (error) {
      void api.request('/api/v1/local-chat','POST',{owner,method,path,protocol:3,supplement,cancel:true},key).catch(()=>{});
      throw error;
    }
  }
}
