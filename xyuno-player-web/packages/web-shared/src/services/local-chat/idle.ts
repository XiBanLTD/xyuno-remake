import type { Delivery } from './delivery';
// All tabs share this lease, including browsers without Web Locks. Store
// only the recovery proof and branch identifiers, never the result body.
export type IdleResult = Delivery & {due:number};
type Lease = {id:string; until:number; stale?:boolean; result?:IdleResult};
type Activity = {writes:Lease[]; idle?:Lease};
export type Idle = {
  id:string; due:number; controller:AbortController; uncertain?:boolean; until?:number; wait?:number;
  result?:IdleResult; restoring?:boolean; watchdog?:ReturnType<typeof setTimeout>;
  busy?:boolean; blockedUntil?:number; recheck?:boolean;
};
const activityKey=(owner:string)=>[owner,'idle-activity'];

// Consume only these locally generated write IDs. When recovering, this
// shares the transaction that takes away the old writer's right to publish.
export function releaseWrites(tx:IDBTransaction,owner:string,ids:string[]) {
  const store=tx.objectStore('profiles'), key=activityKey(owner), request=store.get(key);
  request.onsuccess=()=>{
    const state:Activity|undefined=request.result;
    if (!state) return;
    const writes=state.writes.filter(write=>!ids.includes(write.id));
    if (writes.length===state.writes.length) return;
    if (!writes.length && !state.idle) store.delete(key);
    else store.put({...state,writes},key);
  };
}

const change=(db:IDBDatabase,owner:string,update:(a:Activity)=>void) =>
  new Promise<void>((resolve,reject)=>{
    const tx=db.transaction('profiles','readwrite'), store=tx.objectStore('profiles');
    tx.oncomplete=()=>resolve();
    tx.onabort=()=>reject(new Error('设备会话已变化。'));
    const key=activityKey(owner), request=store.get(key);
    request.onsuccess=()=>{
      const state:Activity=request.result || {writes:[]};
      state.writes=state.writes.filter(i=>i.until>Date.now());
      // Expired receipts must retire their matching room schedule atomically.
      if (state.idle && !state.idle.result && state.idle.until<=Date.now()) delete state.idle;
      update(state);
      if (!state.writes.length && !state.idle) store.delete(key);
      else store.put(state,key);
    };
  });

export async function foreground(db:IDBDatabase,owner:string) {
  const id=crypto.randomUUID();
  await change(db,owner,a=>{
    a.writes.push({id,until:Date.now()+300000});
    if (a.idle) a.idle.stale=true;
  });
  // A notification only accelerates cancellation. It never grants ownership.
  try {
    const channel=new BroadcastChannel('xyuno:idle:'+owner);
    channel.postMessage('yield');
    channel.close();
  } catch { /* IDB and the server still enforce the fence. */ }
  const release=()=>change(db,owner,a=>{ a.writes=a.writes.filter(i=>i.id!==id); });
  return Object.assign(release,{id});
}

export async function claimIdle(db:IDBDatabase,owner:string,idle:Idle) {
  let claimed=false, blockedUntil:number|undefined;
  await change(db,owner,a=>{
    if (a.idle || idle.controller.signal.aborted) return;
    if (a.writes.length) {
      // Only this transaction can prove foreground was the sole blocker.
      blockedUntil=a.writes.reduce((last,write)=>Math.max(last,write.until),0);
      return;
    }
    a.idle={id:idle.id,until:Date.now()+260000};
    claimed=true;
  });
  idle.blockedUntil=blockedUntil;
  return claimed;
}

export function finishIdle(db:IDBDatabase,owner:string,idle:Idle) {
  return change(db,owner,a=>{
    if (a.idle?.id!==idle.id) return;
    // Ambiguous disconnect: block automatic re-entry across pages while
    // the existing job/gateway deadline runs out. Never block the player.
    if (idle.uncertain) {
      a.idle.stale=true;
      a.idle.until=Math.max(Date.now()+260000,idle.until || 0,a.idle.result ? a.idle.result.created+420000 : 0);
    } else delete a.idle;
  });
}

export function idleResult(db:IDBDatabase,owner:string) {
  return new Promise<IdleResult|undefined>((resolve,reject)=>{
    const request=db.transaction('profiles').objectStore('profiles').get(activityKey(owner));
    request.onsuccess=()=>resolve(request.result?.idle?.result);
    request.onerror=()=>reject(request.error);
  });
}

// Retire the old schedule together with its lease. Otherwise a reload after
// expiry can enqueue the very same /close under a fresh idempotency key.
export function retireIdle(db:IDBDatabase,owner:string,item:IdleResult) {
  return new Promise<void>((resolve,reject)=>{
    const tx=db.transaction(['profiles','rooms','directory'],'readwrite',{durability:'strict'});
    tx.oncomplete=()=>resolve();
    tx.onabort=()=>reject(new Error('无法清理旧整理任务。'));
    const profiles=tx.objectStore('profiles'), key=activityKey(owner), request=profiles.get(key);
    request.onsuccess=()=>{
      const state:Activity|undefined=request.result;
      if (!state?.idle || state.idle.id!==item.key || state.idle.result?.proof!==item.proof) return;
      delete state.idle;
      if (state.writes.length) profiles.put(state,key);
      else profiles.delete(key);
      const roomKey=[owner,item.room], rooms=tx.objectStore('rooms'), directory=tx.objectStore('directory');
      const room=rooms.get(roomKey), row=directory.get(roomKey);
      row.onsuccess=()=>{
        const old=room.result;
        if (old?.maintenance!==item.due || old.screen?.conversation?.revision!==item.revision ||
            row.result?.maintenance!==item.due || row.result?.revision!==item.revision) return;
        const next=old.summaryOnly ? old.idleDue : undefined;
        rooms.put({...old,maintenance:next,memoryGrant:undefined,memoryUntil:undefined,
          summaryOnly:undefined,idleDue:undefined},roomKey);
        directory.put({...row.result,maintenance:next,memoryUntil:undefined},roomKey);
      };
    };
  });
}

// This check must share the transaction publishing the room and profile.
export function fenceIdle(tx:IDBTransaction,owner:string,idle:Idle,valid:()=>boolean,stage?:'send'|'save') {
  const profiles=tx.objectStore('profiles'), request=profiles.get(activityKey(owner));
  request.onsuccess=()=>{
    const state:Activity|undefined=request.result;
    if (!state?.idle || state.idle.id!==idle.id || (!idle.restoring && state.idle.stale) ||
        state.idle.until<=Date.now() || state.writes.some(w=>w.until>Date.now()) ||
        idle.controller.signal.aborted || !valid()) return tx.abort();
    if (!idle.result) return;
    // The proof lives with the background lease, never in a player's turn slot.
    if (stage==='send') {
      state.idle.result=idle.result;
      state.idle.until=idle.result.created+420000;
      profiles.put(state,activityKey(owner));
    } else if (idle.restoring || stage==='save') {
      if (state.idle.result?.proof!==idle.result.proof) return tx.abort();
      if (stage==='save') profiles.delete(activityKey(owner));
    }
  };
  if (idle.restoring && idle.result) {
    const turn=profiles.get([owner,'delivery',idle.result.room]);
    turn.onsuccess=()=>{
      if (turn.result && !turn.result.saved && turn.result.created>Date.now()-420000) tx.abort();
    };
  }
  const pending=profiles.getKey([owner,'pendingImport']);
  pending.onsuccess=()=>{ if (pending.result) tx.abort(); };
}

export function nextMaintenance(path:string,reply:Record<string,any>,prior?:Record<string,any>) {
  if (path.endsWith('/close')) {
    // An eager summary cannot consume the original idle deadline.
    return {maintenance:prior?.summaryOnly ? prior.idleDue : reply.maintenance,memoryUntil:undefined};
  }
  const source=reply.maintenance ? reply : prior;
  const schedule={maintenance:source?.maintenance,summaryOnly:source?.summaryOnly,idleDue:source?.idleDue,
    memoryUntil:source?.memoryUntil};
  const window=reply.maintenanceWindow;
  if (reply.maintenance && window) {
    // A recovered packet may have waited in the server's delivery buffer.
    const elapsed=Math.max(0,(reply.readAt ?? window.at)-window.at);
    const now=Date.now();
    schedule.maintenance=now+Math.max(0,window.wait-elapsed);
    schedule.memoryUntil=now+Math.max(0,window.remaining-elapsed);
    if (reply.idleDue) schedule.idleDue=now+Math.max(0,reply.idleDue-window.at-elapsed);
  }
  return schedule;
}

// Only shorten the old backoff when the client can prove no work was sent.
// Neither these estimates nor a timer wakeup can authorize memory writes.
export function idleRetry(idle:Idle,attempt:number) {
  if (attempt===4 && idle.blockedUntil!==undefined && idle.until!==undefined &&
      idle.uncertain===undefined && !idle.controller.signal.aborted && Math.max(Date.now(),idle.blockedUntil)<idle.until)
    return {at:idle.blockedUntil};
  if (attempt>=4) return;
  const left=(idle.until ?? 0)-Date.now();
  if (idle.uncertain) return Math.max(265000,left+1);
  if (idle.wait!==undefined) return idle.wait;
  const delay=[15000,45000,120000,265000][attempt];
  if (idle.until===undefined) return delay;
  if (idle.busy && left>500) return Math.min(delay,Math.floor(left/2));
}

export function beforeIdleSend(db:IDBDatabase,owner:string,idle:Idle,valid:()=>boolean) {
  return new Promise<void>((resolve,reject)=>{
    const tx=db.transaction('profiles',idle.result ? 'readwrite' : 'readonly');
    tx.oncomplete=()=>{
      if (idle.recheck && (!valid() || idle.controller.signal.aborted || Date.now()>=(idle.until ?? 0)))
        return reject(new Error('后台整理已延后。'));
      idle.uncertain=true;
      resolve();
    };
    tx.onabort=()=>{ idle.busy=true; reject(new Error('后台整理已延后。')); };
    fenceIdle(tx,owner,idle,valid,'send');
  });
}
