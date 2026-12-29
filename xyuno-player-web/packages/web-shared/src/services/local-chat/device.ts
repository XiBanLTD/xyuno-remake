import { readDirectory } from './directory';
import { combineAbortSignals } from '../abort-signals';
import { playerPlatform } from '../player-platform';
import { BackupTrace, backupIssue } from './backup-diagnostics';
import { transferArchive, type BackupProgress, type AskSource } from './backup-transfer';
import { characterNameOf } from '../../../../contracts/runtime/character-contract.mjs';
import { acknowledge, applied, begin, control, currentEpoch, deliveryPath, deliveryProof, forget, marker, pending, requestStop, sourceOf, type Delivery } from './delivery';
import { beforeIdleSend, claimIdle, fenceIdle, finishIdle, foreground, idleResult, idleRetry, retireIdle, nextMaintenance, type Idle } from './idle';
import { markReply } from '../reply-timing';
import { needsRebind } from '../../../../contracts/runtime/device-memory.mjs';
import { AbsentMaterial, exchange, mergeReply, missing, updateParts, upgradeMemory, upgradeWork, verifyArchive, verifyParts, verifyProjection } from './material';
import type { GatewayApi } from '../api';

type Row = Record<string, any>;
type Hook = (frame: Row) => void | Promise<void>;
const maxBackupBytes=128*1024*1024;
const tooLarge=()=>new Error('备份超过 128 MiB，无法处理。');
const invalidHeader=()=>new Error('无法识别备份文件，请选择完整的 .xybackup 文件。');
const stores = ['directory', 'rooms', 'profiles', 'parts'];
let connection: Promise<IDBDatabase> | undefined;
function open() {
  if (playerPlatform) return Promise.resolve(playerPlatform.storage.database());
  return connection ||= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('xyuno-device-chat', 2);
    request.onupgradeneeded = () => {
      for (const name of stores) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
    };
    request.onerror = () => reject(new Error('无法打开本机记录，请检查浏览器存储权限。'));
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); connection = undefined; };
      resolve(request.result);
    };
  }).catch(error => { connection = undefined; throw error; });
}

function read<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function backupSource(file: File, owner: string, ask?:AskSource) {
  try {
    const prefix = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    if (prefix.length !== 12 || new TextDecoder().decode(prefix.slice(0, 8)) !== 'XYBACK01')
      throw invalidHeader();
    const length = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength).getUint32(8);
    if (length <= 0 || length+12 > 2048 || file.size < 12 + length + 28) throw invalidHeader();
    const header = JSON.parse(new TextDecoder().decode(
      new Uint8Array(await file.slice(12, 12 + length).arrayBuffer()),
    ));
    if (header?.version !== 1 || ![1, 2, 3].includes(header.keyVersion) ||
        typeof header.owner !== 'string' || !header.owner ||
        (header.keyVersion!==3 && file.size<12+length+88)) throw invalidHeader();
    if (header.owner===owner) return;
    if (!ask || typeof header.id!=='string' || !header.id) throw invalidHeader();
    return {source:header.owner,archive:header.id,ask};
  } catch { throw invalidHeader(); }
}

export function localPath(path: string) {
  return /^\/(conversations|profile|assist\/reply-hints)(?:\/|\?|$)/.test(path);
}

function references(index: Row): string[] {
  return Object.values(index).flatMap(rows => Array.isArray(rows) ? rows.map(row => row.ref) : []);
}

function lookup(db:IDBDatabase,owner:string,id:string) {
  let group:IDBObjectStore|undefined;
  return (ref:string)=>{
    if (!group) {
      group=db.transaction('parts').objectStore('parts');
      // Share only synchronous reads. After an await the transaction may be inactive.
      queueMicrotask(()=>{group=undefined;});
    }
    return read(group.get([owner,id,ref]));
  };
}

export class DeviceChat {
  // Display hints only. A product code never grants permission to spend.
  private catalog = new Set<string>();
  setModelCatalog(ids: Iterable<string>) {
    this.catalog = new Set(ids);
  }

  onMemoryNotice?: (id:string,message:string)=>void;
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private recoveryTimer?:ReturnType<typeof setTimeout>;
  private stopped=false;
  private paused=false;
  private upgrading?:IDBDatabase;
  private isolatedStage=false;
  async intend() { return foreground(this.upgrading ?? await open(),this.owner); }
  // Before cutover, settle only the outstanding operation on its original
  // connection. No other writes, maintenance or new generation may start.
  static async settleLegacy(db:IDBDatabase,api:GatewayApi,owner:string,item?:Delivery,isolatedStage=false) {
    const client=new DeviceChat(api,owner);
    client.upgrading=db;
    client.isolatedStage=isolatedStage;
    try {
      if (!item) await client.importLock(()=>client.finishImages(db));
      else await client.recover(item.room,item.key);
    } finally { client.dispose(); }
  }
  private running = new Set<AbortController>();
  constructor(private api: GatewayApi, readonly owner: string) {
    window.addEventListener('pagehide',this.pause);
    window.addEventListener('pageshow',this.resume);
    window.addEventListener('offline',this.pause);
    window.addEventListener('online',this.resume);
  }

  private pause=()=>{
    this.paused=true;
    clearTimeout(this.recoveryTimer);
    this.recoveryTimer=undefined;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const controller of this.running) controller.abort();
  };
  private resume=()=>{
    if (!this.paused) return;
    this.paused=false;
    if (!this.upgrading && !this.stopped && this.api.sessionCurrent()) void this.directory().catch(()=>{});
  };
  dispose() {
    this.stopped=true;
    this.pause();
    window.removeEventListener('pagehide',this.pause);
    window.removeEventListener('pageshow',this.resume);
    window.removeEventListener('offline',this.pause);
    window.removeEventListener('online',this.resume);
  }

  // Never acquire a foreground write lease or submit another /close. A cold
  // start, an online event and an interrupted live response all use this path.
  private resumeMaintenance(db:IDBDatabase,delay=0) {
    if (this.recoveryTimer!==undefined || this.stopped || this.paused || this.upgrading) return;
    this.recoveryTimer=setTimeout(async()=>{
      const controller=new AbortController();
      this.running.add(controller);
      let retry=false;
      let item:Awaited<ReturnType<typeof idleResult>>;
      try {
        if (!this.api.sessionCurrent()) return;
        item=await idleResult(db,this.owner);
        if (!item) return;
        const idle:Idle={id:item.key,due:item.due,controller,result:item,restoring:true,uncertain:false};
        const drop=()=>retireIdle(db,this.owner,idle.result!);
        if (item.created+420000<=Date.now() || item.login!==await this.api.deliveryLogin()) return await drop();
        const signal=controller.signal;
        const status=await control(this.api,item,'status',signal);
        if (['queued','running','unknown'].includes(status.state)) { retry=true; return; }
        if (status.state!=='ready') return await drop();
        const reply=await control(this.api,item,'take',signal,status.version);
        if (reply.delivery?.version!==status.version) { retry=true; return; }
        if (reply.notDue) {
          const room=await read(db.transaction('rooms').objectStore('rooms').get([this.owner,item.room]));
          await finishIdle(db,this.owner,idle);
          if (room?.maintenance!==item.due || room?.screen?.conversation?.revision!==item.revision) return;
          this.maintenance(item.room,item.due,undefined,item.revision,0,Math.max(50,reply.notDue.wait));
        } else {
          await this.request(item.path,'POST',undefined,item.key,signal,undefined,idle,{item,reply});
        }
        void control(this.api,item,'ack',undefined,status.version).catch(()=>{});
      } catch(error) {
        const e=error as Row;
        if (e.code==='delivery_conflict' || e.code==='not_found' || e.status===403 || e.code==='idle_terminal') {
          // Only release the exact lease observed by this recovery, never a successor.
          if (item) await retireIdle(db,this.owner,item).catch(()=>{retry=true;});
        } else retry=true;
      } finally {
        this.running.delete(controller);
        this.recoveryTimer=undefined;
        if (retry) this.resumeMaintenance(db,2000);
      }
    },delay);
  }

  private maintenance(id:string,due?:number,until?:number,revision?:number,
      attempt:number|'expiry'|'unknown'=0,delay=50) {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    if (!due || this.paused || this.stopped || !navigator.onLine || !this.api.sessionCurrent()) return;
    const timer=setTimeout(async ()=>{
      if (this.timers.get(id)!==timer) return;
      this.timers.delete(id);
      const recheck=attempt==='expiry';
      if (recheck && (Date.now()>=(until ?? 0) || !navigator.onLine || !this.api.sessionCurrent())) return;
      const controller=new AbortController();
      this.running.add(controller);
      const idle:Idle={id:crypto.randomUUID(),due,controller,until,recheck};
      let channel:BroadcastChannel|undefined, claimed=false, db:IDBDatabase|undefined;
      try {
        db=await open();
        try {
          channel=new BroadcastChannel('xyuno:idle:'+this.owner);
          channel.onmessage=()=>controller.abort();
        } catch { /* The IDB transaction still fences stale work. */ }
        const turn=await pending(db,this.owner,id);
        if (turn && !turn.saved && turn.created>Date.now()-420000 && turn.login===await this.api.deliveryLogin()) {
          idle.busy=true;
          throw new Error('busy');
        }
        claimed=await claimIdle(db,this.owner,idle);
        if (!claimed) {
          if (await idleResult(db,this.owner)) this.resumeMaintenance(db);
          idle.busy=true;
          throw new Error('busy');
        }
        const room=await read(db.transaction('rooms').objectStore('rooms').get([this.owner,id]));
        if (!room || room.maintenance!==due) return;
        if (recheck && (room.screen.conversation.revision!==revision || this.timers.has(id))) return;
        await this.request('/conversations/'+id+'/close','POST',
          {expected_revision:room.screen.conversation.revision},idle.id,controller.signal,undefined,idle);
      } catch (error) {
        if ([401,403].includes((error as Row)?.status)) return;
        // No immediate replay of a lost response. Keep the original deadline
        // and watermark on disk. Bounded retries re-read current ownership.
        if (idle.uncertain===undefined && controller.signal.aborted) idle.busy=true;
        if (idle.result && idle.uncertain) return; // recover the original key only
        if (typeof attempt!=='number' || this.timers.has(id)) return;
        const retry=idleRetry(idle,attempt);
        if (typeof retry==='object')
          this.maintenance(id,due,until,revision,'expiry',Math.max(0,retry.at-Date.now()));
        else if (retry!==undefined)
          this.maintenance(id,due,idle.until,revision,idle.uncertain ? 'unknown' : attempt+1,retry);
      } finally {
        clearTimeout(idle.watchdog);
        channel?.close();
        this.running.delete(controller);
        if (db && claimed) {
          await finishIdle(db,this.owner,idle).catch(()=>{});
          if (idle.result && idle.uncertain) this.resumeMaintenance(db,500);
        }
      }
    },Math.max(delay,due-Date.now()));
    this.timers.set(id,timer);
  }

  async ledgerRoleName(id: string) {
    const db = await open();
    const room = await read(db.transaction('rooms').objectStore('rooms').get([this.owner, id]));
    const conv = room?.screen?.conversation;
    return conv?.kind === 'character' && conv.work_snapshot ? characterNameOf(conv.work_snapshot) : '';
  }

  recoveryNotice = '';

  async directory() {
    const db = await open();
    const warning = '部分会话的本机资料不完整，已保留原记录。请检查备份。';
    let { rows, incomplete } = await readDirectory(db, this.owner);
    if (rows.some(row=>row.pendingImport)) {
      // An interrupted acknowledgement must not block unrelated local rooms.
      try { await this.importLock(()=>this.finishImages(db)); }
      catch (error) {
        this.recoveryNotice=error instanceof Error ? error.message : '图片恢复未完成，请重试。';
        window.dispatchEvent(new Event('xyuno-backup-warning'));
      }
      ({ rows, incomplete } = await readDirectory(db, this.owner));
      rows = rows.filter(row => !row.pendingImport);
    }
    const receipt=await idleResult(db,this.owner);
    if (receipt) this.resumeMaintenance(db);
    for (const row of rows) {
      if (!row.productCode && !this.catalog.has(row.model)) delete row.model;
      if (receipt && receipt.room===row.id && receipt.revision===row.revision && receipt.due===row.maintenance) {
        clearTimeout(this.timers.get(row.id));
        this.timers.delete(row.id);
      } else this.maintenance(row.id, row.maintenance,row.memoryUntil,row.revision);
    }
    // A damaged display field must not cancel pending maintenance for that room.
    const visible = rows.filter(row => row.work_snapshot?.content && row.persona_snapshot);
    if (this.recoveryNotice === warning) this.recoveryNotice = '';
    if (incomplete || visible.length !== rows.length) this.recoveryNotice ||= warning;
    return visible;
  }

  private async reopen(id:string, entry:Row, profile?:string, signal?:AbortSignal): Promise<Row> {
    const path = '/conversations/'+id+'/view?candidates=latest';
    const base = {owner:this.owner, method:'GET', path, reopen:true};
    const request = (extra:Row) => this.api.request<Row>('/api/v1/local-chat','POST',
      {...base,protocol:3,snapshot:entry.snapshot,...extra},undefined,signal);
    if (!/^v[23]\./.test(entry.snapshot)) {
      const upgraded=await request({profile});
      return {...upgraded,head:upgraded.changes};
    }
    const db=await open(), get=lookup(db,this.owner,id);
    const auth=await request({indexOnly:true});
    let room:Row;
    if (entry.snapshot.startsWith('v2.')) {
      const parts=await verifyParts(references(auth.index),ref=>entry.parts ? entry.parts[ref] : get(ref));
      const converted=await request({parts:Object.fromEntries(auth.upgrade.map((ref:string)=>[ref,parts[ref]]))});
      room={...mergeReply(converted),pages:converted.pages,parts:{...parts,...converted.parts},newParts:converted.parts};
    } else {
      const verified=await verifyArchive(auth.changes,entry);
      room={head:auth.changes,snapshot:entry.snapshot,...verified};
      if (needsRebind(room.head)) {
        const patch=await upgradeMemory(this.api,this.owner,id,room,get,signal);
        for (const hash of patch.retired) delete room.pages[hash];
        Object.assign(room.pages,patch.pages);
        room.head=patch.changes;
        room.snapshot=patch.snapshot;
      }
    }
    const opened=await exchange(this.api,room,base,get,profile,undefined,signal);
    if (opened.projection) {
      await verifyProjection(room.head,opened.projection);
      Object.assign(room.parts,opened.projection.parts);
      room.head=opened.projection.changes;
      room.snapshot=opened.projection.snapshot;
    }
    return {...room,...opened};
  }

  private async joinScreen(reply:Row, current:Row | undefined, signal?:AbortSignal) {
    if (!current) return;
    const screen=reply.screen, prior=current.screen, {delta}=reply;
    const id=prior.conversation.id;
    screen.conversation={...prior.conversation,...screen.conversation};
    screen.summary ??= prior.summary;
    const cached=new Map<string,Row>();
    if (!delta.reset) for (const m of prior.messages.items)
      if (!delta.cut || m.seq<delta.cut) cached.set(m.id,m);
    for (const m of screen.messages.items) cached.set(m.id,m);
    const items=[...cached.values()].sort((a,b)=>a.seq-b.seq).slice(-50);
    if (items.length!==Math.min(50,delta.count)) {
      const path='/conversations/'+id+'/messages?latest=true&limit=50';
      const merged={...reply,...mergeReply(reply,current)};
      const page=await exchange(this.api,merged,{owner:this.owner,method:'GET',path},
        lookup(this.upgrading ?? await open(),this.owner,id),undefined,undefined,signal);
      screen.messages=page.result;
    } else screen.messages={items,next_after_seq:null,next_before_seq:delta.count>50?items[0].seq:null};
    const last=screen.messages.items.at(-1);
    reply.directory.recent_messages=last ? [{id:last.id,seq:last.seq,role:last.role,content:last.content,
      created_at:last.created_at,request_id:last.request_id}] : [];
    screen.candidates ??= {items:[]};
    // Edits to settings, memories and shares do not change the active
    // candidate list. Re-use it only if its anchor is still on this branch.
    const anchor = screen.messages.items.at(-2);
    if (current && !screen.candidates.items.length && anchor?.role === 'user' &&
        current.screen?.messages.items.at(-2)?.id === anchor.id && current.screen.candidates)
      screen.candidates = current.screen.candidates;
    if (!screen.conversation.last_task && current?.screen?.conversation.last_task)
      screen.conversation.last_task = current.screen.conversation.last_task;
  }

  private backup(action:string, payload:Row={}) {
    return this.api.request<Row>('/api/v1/local-chat/backup','POST',{owner:this.owner,action,...payload});
  }
  private importLock<T>(run:()=>Promise<T>) {
    return navigator.locks ? navigator.locks.request('xyuno:import:'+this.owner,run) : run();
  }

  // Only staged rooms have a pendingImport tag. No network request is made
  // inside an IndexedDB transaction. A lost response replays the same grants.
  private async finishImages(db:IDBDatabase,firstAttempt=false) {
    const owner=this.owner, key=[owner,'pendingImport'];
    const batch=await read(db.transaction('profiles').objectStore('profiles').get(key));
    if (!batch) return;
    this.recoveryNotice='';
    let failure:unknown;
    try {
      if (batch.tickets.length) {
        const result=await this.backup('attach',{tickets:batch.tickets,retry:!firstAttempt,restoreImages:batch.restoreImages});
        if (result.attached!==true) throw new Error();
      }
    } catch (error) {
      // Rejection of a replay says nothing about an earlier lost response.
      const {code,status}=error as {code?:string,status?:number};
      const rejected=firstAttempt && (code==='backup_asset_unavailable' || code==='backup_asset_rejected' ||
        [401,403,429].includes(status ?? 0));
      const expired=code==='backup_asset_expired' && (!this.isolatedStage || status===409);
      if (!rejected && !expired)
        throw new Error('图片授权尚未确认。本批聊天已暂存，请用原账号在图片服务恢复后重新打开会话列表。');
      failure=error;
    }
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction(stores,'readwrite',{durability:'strict'});
      tx.oncomplete=()=>resolve();
      tx.onabort=()=>reject(new Error('图片恢复未完成，请检查本机空间后重新打开。'));
      const profiles=tx.objectStore('profiles'), directory=tx.objectStore('directory');
      const current=profiles.get(key);
      current.onsuccess=()=>{
        if (current.result?.id!==batch.id) return;
        for (const id of batch.ids) {
          const roomKey=[owner,id], request=directory.get(roomKey);
          request.onsuccess=()=>{
            if (request.result?.pendingImport!==batch.id) return tx.abort();
            if (failure) {
              directory.delete(roomKey);
              tx.objectStore('rooms').delete(roomKey);
              tx.objectStore('parts').delete(IDBKeyRange.bound([...roomKey,''],[...roomKey,'\uffff']));
            } else {
              const {pendingImport,...row}=request.result;
              directory.put(row,roomKey);
            }
          };
        }
        if (!failure && batch.profile) {
          const existing=profiles.getKey(owner);
          existing.onsuccess=()=>{
            if (!existing.result) {
              profiles.add(batch.profile,owner);
              profiles.delete([owner,'confirmed']);
            }
          };
        }
        profiles.delete(key);
      };
    });
    // Only a verified expiry can reach here during private cutover. Its
    // rollback has committed. The caller rechecks the batch and the seal.
    if (failure && !this.isolatedStage) throw failure;
  }

  async archive() {
    const db = await open();
    const tx = db.transaction(stores);
    const range = IDBKeyRange.bound([this.owner, ''], [this.owner, '\uffff']);
    const rooms = tx.objectStore('rooms');
    const parts = tx.objectStore('parts');
    const [keys, rows, profile, partKeys, bytes, directory,pending] = await Promise.all([
      read(rooms.getAllKeys(range)), read(rooms.getAll(range)), read(tx.objectStore('profiles').get(this.owner)),
      read(parts.getAllKeys(range)),read(parts.getAll(range)), read(tx.objectStore('directory').getAllKeys(range)),
      read(tx.objectStore('profiles').getKey([this.owner,'pendingImport'])),
    ]);
    if (pending) throw new Error('图片恢复尚未完成，请联网重新打开会话列表后再导出。');
    const sealed = new Map<string,Row>(), pages = new Map<string,Row>();
    partKeys.forEach((key,i) => {
      const [,id,ref] = key as string[];
      if (ref.startsWith('seq:')) return;
      if (ref.startsWith('page:')) {
        if (!pages.has(id)) pages.set(id,{});
        pages.get(id)![ref.slice(5)]=bytes[i];
        return;
      }
      if (!sealed.has(id)) sealed.set(id,{});
      sealed.get(id)![ref] = bytes[i];
    });
    if ((playerPlatform ? JSON.stringify(keys)!==JSON.stringify(directory) : indexedDB.cmp(keys,directory)!==0) || rows.some(row=>!row?.snapshot)) throw missing();
    const ids=new Set(keys.map(key=>(key as string[])[1]));
    if (partKeys.some(key=>!ids.has((key as string[])[1]))) throw missing();
    if (!keys.length) throw new Error('本机还没有会话。');
    // Omit the local plaintext directory, titles, message previews and login credentials.
    const entries = rows.map((row, i) => {
      const id = (keys[i] as string[])[1], parts = sealed.get(id);
      if (row.index && references(row.index).some(ref=>!parts?.[ref])) throw missing();
      return {id,snapshot:row.snapshot,parts:parts ?? {},pages:pages.get(id)};
    });
    for (const [i,row] of rows.entries()) {
      if (!row.snapshot?.startsWith('v3.')) {
        const converted=await this.reopen(entries[i].id,entries[i],profile);
        entries[i].snapshot=converted.snapshot;
        entries[i].parts=converted.parts;
        entries[i].pages=converted.pages;
        row.head=converted.head;
      }
      if (!row.head) throw missing();
      const verified=await verifyArchive(row.head,entries[i]);
      Object.assign(entries[i],verified);
    }
    if (new Blob([JSON.stringify(entries)]).size>maxBackupBytes) throw tooLarge();
    const {file}=await this.backup('export',{entries,profile});
    const chunks:BlobPart[]=[];
    for (let i=0;i<file.length;i+=65536)
      chunks.push(Uint8Array.from(atob(file.slice(i,i+65536)),c=>c.charCodeAt(0)));
    return new Blob(chunks,{type:'application/octet-stream'});
  }

  async importArchive(file:File, current:()=>boolean,
    approve:(added:number,skipped:number,main:boolean)=>boolean,
    progress:BackupProgress = ()=>{}, ask?:AskSource) {
    const trace = new BackupTrace(this.owner,file.size);
    try {
      const result = await this.restoreArchive(file,current,approve,progress,trace,ask);
      trace.finish(result ? '成功' : '取消');
      return result;
    } catch (error) {
      trace.finish(backupIssue(error));
      throw error;
    }
  }

  private async restoreArchive(file:File, current:()=>boolean,
    approve:(added:number,skipped:number,main:boolean)=>boolean,
    progress:BackupProgress, trace:BackupTrace, ask?:AskSource) {
    if (file.size>maxBackupBytes) throw Object.assign(tooLarge(),{code:'backup_size'});
    const invalid = new Error('请选择当前账号导出的 .xybackup 加密备份。');
    const foreign=await backupSource(file,this.owner,ask).catch(error=>{
      throw Object.assign(error,{code:'backup_header_invalid'});
    });
    const data=await transferArchive(this.api,this.owner,file,current,progress,playerPlatform?.uploadBackupPart,foreign,trace);
    if (!data || !current()) return;
    trace.stage='会话校验';
    if (!Array.isArray(data.entries) || !data.entries.length) throw invalid;
    const seen=new Set<string>();
    const db = await open(), owner = this.owner;
    await this.importLock(()=>this.finishImages(db));
    const additions = new Map<string, Row>();
    for (const entry of data.entries) {
      progress('正在校验会话 '+(seen.size+1)+' / '+data.entries.length,Math.floor(100*seen.size/data.entries.length));
      if (!entry || typeof entry.id !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(entry.id) ||
          typeof entry.snapshot !== 'string' || !entry.snapshot.startsWith('v3.')) throw invalid;
      const { id } = entry;
      if (!current()) return;
      if (seen.has(id)) throw invalid;
      seen.add(id);
      // The server authenticates the sealed state for this account and derives
      // the display data from it in memory. Do not trust JSON from a file.
      const reply = await this.reopen(id,entry,data.profile);
      if (reply.directory?.id !== id || reply.screen?.conversation?.id !== id) throw invalid;
      if (!await read(db.transaction('rooms').objectStore('rooms').getKey([owner,id])))
        additions.set(id,reply);
    }
    let count = 0;
    const total=seen.size;
    if (!current()) return;
    if (!additions.size) return {count,skipped:total};
    if (!approve(additions.size,total-additions.size,!!data.main) || !current()) return;
    trace.stage='本机写入';
    progress('正在写入本机');
    return this.importLock(async()=>{
      const ids:string[]=[], tickets:string[]=[], batch=crypto.randomUUID();
      const staged=[...additions.keys()].some(id=>Object.hasOwn(data.images || {},id));
      // Re-authenticate after the dialog, including changes in another tab.
      await this.backup('verify',{profile:data.profile});
      if (!current()) return;
      await new Promise<void>((resolve,reject) => {
        const tx = db.transaction(stores,'readwrite',{durability:'strict'});
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(new Error('导入失败，请检查设备空间。'));
        const rooms = tx.objectStore('rooms'), directory = tx.objectStore('directory');
        const profiles=tx.objectStore('profiles');
        const prior=profiles.getKey([owner,'pendingImport']);
        prior.onsuccess=()=>{ if (prior.result) tx.abort(); };
        for (const [id,row] of additions) {
          const key = [owner,id], check = rooms.getKey(key);
          check.onsuccess = () => {
            if (!current()) return tx.abort();
            if (check.result) return;
            updateParts(tx,key,row);
            rooms.add({...mergeReply(row),head:row.head,productCode:true},key);
            directory.add({...row.directory,productCode:true,...(staged && {pendingImport:batch})},key);
            ids.push(id);
            if (Object.hasOwn(data.images || {},id)) tickets.push(data.images[id]);
            count++;
          };
        }
        if (data.profile || staged) {
          const check = profiles.getKey(owner);
          check.onsuccess = () => {
            if (!current()) return tx.abort();
            if (count && staged) {
              profiles.add({id:batch,ids,tickets,restoreImages:data.restoreImages,profile:data.profile},[owner,'pendingImport']);
            } else if (count && !check.result) {
              profiles.add(data.profile,owner);
              profiles.delete([owner,'confirmed']);
            }
          };
        }
      });
      if (staged && count) {
        trace.stage='图片恢复';
        progress('正在恢复聊天图片');
        await this.finishImages(db,true);
      }
      return {count,skipped:total-count};
    });
  }

  async eraseAfterDeactivation() {
    // The native response handler retires the verified account before allowing
    // this success to reach the page. The bridge exposes no account erase API.
    if (playerPlatform) { this.dispose(); return; }
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    const db = await open();
    await new Promise<void>((resolve,reject) => {
      const tx = db.transaction(stores,'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      const range = IDBKeyRange.bound([this.owner,''],[this.owner,'\uffff']);
      tx.objectStore('directory').delete(range);
      tx.objectStore('rooms').delete(range);
      tx.objectStore('parts').delete(range);
      tx.objectStore('profiles').delete([this.owner,'pendingImport']);
      tx.objectStore('profiles').delete([this.owner,'idle-activity']);
      tx.objectStore('profiles').delete(IDBKeyRange.bound(marker(this.owner,''),marker(this.owner,'\uffff')));
      tx.objectStore('profiles').delete(this.owner);
      tx.objectStore('profiles').delete([this.owner,'confirmed']);
    });
  }

  async exportRooms() {
    const result = [];
    for (const row of await this.directory()) {
      const path = '/conversations/' + row.id;
      const view = await this.request(path + '/view?candidates=latest');
      const memories = (await this.request(path + '/memories')).items;
      const messages = [];
      let after = 0;
      do {
        const page = await this.request(path + '/messages?limit=100&after_seq=' + after);
        messages.push(...page.items);
        after = page.next_after_seq;
      } while (after);
      result.push({ ...view.conversation, summary:view.summary, memories, recent_messages:messages });
    }
    return result;
  }

  async deliveries() {
    const db=await open(), login=await this.api.deliveryLogin();
    const range=IDBKeyRange.bound(marker(this.owner,''),marker(this.owner,'\uffff'));
    const items:Delivery[]=await read(db.transaction('profiles').objectStore('profiles').getAll(range));
    const keys=new Map<string,string>();
    for (const item of items) {
      if (item.login!==login) continue;
      if (item.saved) this.confirm(db,item);
      else keys.set(item.room,item.key);
    }
    return keys;
  }

  private confirm(db:IDBDatabase,item:Delivery) {
    // Leave the committed receipt on disk when offline. Never retry generation.
    void acknowledge(db,this.api,this.owner,item).catch(()=>{});
  }

  // Read only the last committed display while the original delivery is pending.
  // Opening a room through request() can also resolve a legacy model over the network.
  async pendingScreen(room: string, key: string) {
    const db = await open();
    const tx = db.transaction(['rooms', 'profiles'], 'readonly');
    const profiles = tx.objectStore('profiles');
    const [stored, item, importing] = await Promise.all([
      read(tx.objectStore('rooms').get([this.owner, room])),
      read<Delivery | undefined>(profiles.get(marker(this.owner, room))),
      read(profiles.get([this.owner, 'pendingImport'])),
    ]);
    if (!item || item.key !== key || item.saved || item.login !== await this.api.deliveryLogin() ||
        this.stopped || !this.api.sessionCurrent()) return;
    const screen = stored?.screen;
    if (importing?.ids.includes(room) || screen?.conversation?.id !== room ||
        screen.conversation.revision !== item.revision || !screen.messages?.items)
      throw new Error('暂时无法读取本机聊天记录。');
    return screen;
  }

  async operation(room:string,key:string,action:'status'|'stop',signal?:AbortSignal) {
    const db=await open(), item=await pending(db,this.owner,room);
    if (item?.key!==key || item.login!==await this.api.deliveryLogin()) return;
    if (action==='stop') await requestStop(db,this.owner,item);
    return control(this.api,item,action,signal);
  }

  async recover(room:string,key:string,signal?:AbortSignal):Promise<Row|undefined> {
    const db=this.upgrading ?? await open(), item=await pending(db,this.owner,room);
    if (item?.key!==key) return;
    if (item.login!==await this.api.deliveryLogin()) return {state:'lost'};
    if (item.saved) { this.confirm(db,item); return {state:'saved'}; }
    const status=await control(this.api,item,item.stop ? 'stop' : 'status',signal).catch(error=>{
      if (error.status!==403) throw error;
      return {state:'revoked'} as Row;
    });
    if (status.state==='ready') {
      const reply=await control(this.api,item,'take',signal,status.version);
      if (!this.api.sessionCurrent() || item.login!==await this.api.deliveryLogin()) return {state:'lost'};
      if (reply.delivery?.version!==status.version) return {state:'queued'};
      if (reply.maintenanceWindow) reply.readAt=status.serverNow;
      try {
        const task=await this.request(item.path,'POST',undefined,key,signal,undefined,undefined,{item,reply});
        return {...status,state:task?.status==='failed' && !reply.snapshot ? 'failed' : 'saved',task};
      } catch (error) {
        const latest=await pending(db,this.owner,room);
        if (latest?.key!==key || latest.saved) {
          const row=await read(db.transaction('rooms').objectStore('rooms').get([this.owner,room]));
          return {state:row?.snapshot===reply.snapshot ? 'saved' : 'conflict'};
        }
        if ((error as Row).code==='delivery_paused') return {...status,state:'queued'};
        if ((error as Row).code!=='delivery_conflict') throw error;
        status.state='conflict';
      }
    }
    if (status.state==='unknown' && Date.now()-item.created>420000) status.state='lost';
    if (!['queued','running','unknown'].includes(status.state)) await forget(db,this.owner,item);
    return status;
  }

  async request(path: string, method = 'GET', value?: Row, key?: string, signal?: AbortSignal, hook?: Hook,
      idle?:Idle, recovered?:{item:Delivery;reply:Row}, intentId?:string): Promise<any> {
    const [, kind, id] = path.split('?')[0].split('/');
    const room = kind === 'conversations';
    if (room && !id && method === 'GET') return { items:await this.directory(), next_cursor:null };
    const lockName='xyuno:chat:' + this.owner;
    let delivery=idle ? undefined : recovered?.item, sent=!!recovered;
    let readingSnapshot: string | undefined;
    const currentLogin=()=>!this.stopped && !this.paused && this.api.sessionCurrent();
    const run = async (locked=false, phase:'request'|'upgrade'|'resume'='request'):Promise<any> => {
      const db = this.upgrading ?? await open();
      const owner = this.owner;
      const tx = db.transaction(['rooms', 'profiles']);
      if (idle) fenceIdle(tx,owner,idle,currentLogin);
      const [stored, profile, confirmed,pending] = await Promise.all([
        room && id ? read(tx.objectStore('rooms').get([owner, id])) : undefined,
        read(tx.objectStore('profiles').get(owner)), read(tx.objectStore('profiles').get([owner,'confirmed'])),
        room && id ? read(tx.objectStore('profiles').get([owner,'pendingImport'])) : undefined,
      ]);
      if (pending?.ids.includes(id)) throw new Error('会话图片正在恢复，请稍后重新打开。');
      if (idle && stored?.maintenance!==idle.due) {
        if (recovered) throw Object.assign(new Error('本机进度已变化。'),{code:'delivery_conflict'});
        return;
      }
      if (idle && !currentLogin()) throw new Error('后台整理已暂停。');
      if (idle?.recheck && (!stored.memoryGrant || stored.memoryUntil!==idle.until || Date.now()>=(idle.until ?? 0) ||
          stored.screen.conversation.revision!==value?.expected_revision || this.timers.has(id))) return;
      if (idle && idle.due>Date.now()) {
        idle.wait=idle.due-Date.now();
        throw new Error('尚未到整理时间。');
      }
      let current = stored;
      const conversation = current?.screen?.conversation;
      // Older local screens may contain internal route names. Resolve them from
      // the sealed room when opening it, without requiring a current offer.
      const opening = method === 'GET' && path.endsWith('/view?candidates=latest');
      if (!recovered && conversation && current.snapshot.startsWith('v3.') &&
          (!conversation.model || (opening && !current.productCode && !this.catalog.has(conversation.model)))) {
        const timeout = AbortSignal.timeout(5000);
        const lookup = signal ? combineAbortSignals([signal, timeout]) : undefined;
        try {
          const resolved=await this.api.request<Row>('/api/v1/local-chat','POST',{
            owner,protocol:3,method:'GET',path:'/conversations/'+id+'/view?candidates=latest',
            snapshot:current.snapshot,modelOnly:true,
          },undefined,lookup?.signal ?? timeout);
          conversation.model = typeof resolved?.model === 'string' && resolved.model.trim()
            ? resolved.model : 'retired';
        } catch (error) {
          // Keep old history readable offline. Never hide auth or material errors,
          // change the saved room, or fall back to the default paid/free choice.
          const code = (error as {code?: string})?.code;
          if (!opening || signal?.aborted || !(code === 'connection_error' ||
              (code === 'cancelled' && timeout.aborted))) throw error;
          conversation.model = 'retired';
        } finally {
          lookup?.dispose();
        }
      }
      if (room && id && !current) throw Object.assign(new Error('这台设备上没有该会话。'), {status:404, code:'not_found'});
      if (signal?.aborted) throw Object.assign(new Error('操作已停止。'), {code:'cancelled'});
      if (method === 'GET' && current && path.endsWith('/view?candidates=latest') && current.screen)
        return current.screen;
      if (room && id && method === 'POST' && path.endsWith('/read')) {
        const last = current.screen.messages.items.at(-1);
        if (!last || last.id !== value?.message_id) return {};
        const tx = db.transaction('directory', 'readwrite');
        const list = tx.objectStore('directory');
        const row = await read(list.get([owner, id]));
        if (row?.recent_messages?.at(-1)?.id === last.id)
          await read(list.put({ ...row, unread:false, readSeq:last.seq }, [owner, id]));
        return {through_seq:last.seq};
      }
      if (recovered && (this.paused || this.stopped || !this.api.sessionCurrent()))
        throw Object.assign(new Error('接收已暂停，恢复后继续查询原回复。'),{code:'delivery_paused'});
      if (recovered && (recovered.item.room!==id ||
          recovered.item.source!==await sourceOf(current,profile,confirmed) ||
          recovered.item.revision!==current.screen?.conversation.revision))
        throw Object.assign(new Error('本机分支已变化，保留当前进度。'),{code:'delivery_conflict'});
      const legacy=current && !current.snapshot.startsWith('v3.');
      if (method==='GET' && current && !legacy) {
        if (path.endsWith('/state') && current.state) return current.state;
        if (path.endsWith('/saves') && current.saves) return current.saves;
      }
      const notice=method==='GET' && path.endsWith('/work-preview?notice=1');
      const project=!recovered && current && !legacy && !current.head.attached.chatWork &&
        !!current.screen?.conversation.work_snapshot.content.presentation?.showcase;
      if (!recovered && current && (legacy || !notice && (project || needsRebind(current.head)))) {
        // Re-read under the same lock as writes when two tabs open an old room.
        if (idle && phase!=='upgrade') {
          // A cached /state does not prove the signed head is current.
          // Upgrade once under the write lock, then release it before close.
          if (phase==='resume') throw missing();
          const upgrade=()=>run(true,'upgrade');
          if (navigator.locks) await navigator.locks.request(lockName,{signal},upgrade);
          else await upgrade();
          return run(false,'resume');
        }
        if (!locked && navigator.locks) return navigator.locks.request(lockName,{signal},()=>run(true));
        // Upgrade separately under the original account key. Never attach
        // a legacy snapshot to a generation request.
        let converted:Row={};
        if (legacy) {
          converted=await this.reopen(id,current,profile,signal);
          current={...mergeReply(converted),head:converted.head,maintenance:stored.maintenance};
        } else {
          const get=lookup(db,owner,id);
          if (needsRebind(current.head)) {
            converted=await upgradeMemory(this.api,owner,id,current,get,signal);
            current={...current,head:converted.changes,snapshot:converted.snapshot};
          }
          if (project) {
            const patch=await upgradeWork(this.api,owner,id,current,get,signal);
            converted.parts=patch.parts;
            current={...current,head:patch.changes,snapshot:patch.snapshot};
          }
        }
        if (idle && (current.snapshot===stored.snapshot || !current.snapshot.startsWith('v3.') ||
            needsRebind(current.head) || project && !current.head.attached.chatWork)) throw missing();
        await new Promise<void>((resolve,reject) => {
          const write = db.transaction(idle ? ['rooms','parts','profiles'] : ['rooms','parts'],'readwrite',{durability:'strict'});
          if (idle) fenceIdle(write,owner,idle,currentLogin);
          write.oncomplete = () => resolve();
          write.onabort = () => reject(new Error('本机会话已更新，请重新打开。'));
          const rooms = write.objectStore('rooms'), check = rooms.get([owner,id]);
          check.onsuccess = () => {
            if (check.result?.snapshot !== stored.snapshot || idle && check.result.maintenance!==idle.due) return write.abort();
            updateParts(write,[owner,id],legacy && stored.index ? {...converted,parts:converted.newParts} : converted);
            rooms.put(current,[owner,id]);
          };
        });
        const saved=await read(db.transaction('rooms').objectStore('rooms').get([owner,id]));
        if (saved?.snapshot!==current.snapshot) throw missing();
      }
      if (phase==='upgrade') return;
      if (method==='GET' && current) {
        if (path.endsWith('/state') && current.state) return current.state;
        if (path.endsWith('/saves') && current.saves) return current.saves;
      }
      markReply(key,'lock');
      if (!recovered && current && method==='POST' && path.endsWith('/summaries') && !value?.chat_quote) {
        const conv=current.screen.conversation;
        const models=await this.api.request<Row>('/api/v1/models?configuration_id='+encodeURIComponent(conv.configuration_id || ''),'GET',undefined,undefined,signal);
        const q=models.items.find((m:Row)=>m.id===conv.model)?.chat_quote;
        if (!q?.available || !currentLogin()) throw new Error('当前模型暂不可用，请刷新后重试。');
        const choices=value?.memory_block_id ? [['regenerate','重建']] : [['short','短记忆'],['long','长记忆'],['summary','摘要']];
        const costs=choices.map(([id,label])=>({label,price:q.prices?.[id] ?? q.max_charge}));
        if (costs.some(x=>x.price) && !window.confirm('每项成功保存后扣电，'+costs.map(x=>x.label+' '+x.price/1000000+' 电量').join('、')+'。继续整理吗？'))
          throw new Error('已取消整理，未扣电。');
        value={...value,chat_quote:{model:q.model,revision:q.revision,max_charge:q.max_charge,rule_version:2,purpose_revision:q.purpose_revision}};
      }
      if (!recovered && method==='POST' && deliveryPath(path) && key && value && current) {
        // Capture the two leases from this invocation, never all writes for a room or key.
        const ordinary=path.endsWith('/turns') && value.input?.text && !value.audio && !value.replace_message_id;
        delivery=await begin(db,this.api,owner,id,path,key,current,profile,value,currentEpoch(this.api,signal),confirmed,
          ordinary && intentId ? [intentId,release.id] : undefined);
        signal?.throwIfAborted();
      }
      if (idle && !recovered && current && key && path.endsWith('/close')) {
        const cap=await this.api.request<Row>('/api/v1/local-chat/operations','GET',undefined,undefined,signal);
        if (cap.idleDelivery===2 && cap.epoch) {
          idle.result={room:id,key,path,due:idle.due,proof:deliveryProof(),epoch:cap.epoch,created:Date.now(),
            login:await this.api.deliveryLogin(),source:await sourceOf(current,profile,confirmed),
            revision:current.screen.conversation.revision};
        }
      }
      const receipt=delivery || idle?.result;
      const base={owner,path,method,value,...(receipt && {delivery:2,epoch:receipt.epoch,proof:receipt.proof}),...(idle && current.memoryGrant ? {memoryGrant:current.memoryGrant,idleWindow:1} : {}),...(idle && current.summaryOnly ? {summaryOnly:true} : {})};
      if (room && current && method==='GET' && !notice) readingSnapshot=current.snapshot;
      const reply = recovered ? recovered.reply : current
        ? await exchange(this.api,current,base,lookup(db,owner,id),profile,key,signal,hook,confirmed,
            idle ? async()=>{
              await beforeIdleSend(db,owner,idle,currentLogin);
              // A silent transport can outlast the result TTL. Race the live
              // response only after the proof is durable, never resubmit.
              if (idle.result) {
                clearTimeout(idle.watchdog);
                idle.watchdog=setTimeout(()=>this.resumeMaintenance(db),15000);
              }
            } : delivery ? async()=>{
              signal?.throwIfAborted();
              if (!currentLogin()) throw new Error('登录已变化。');
              sent=true;
            } : readingSnapshot ? async()=>{readingSnapshot=undefined;} : undefined, idle ? ()=>{idle.uncertain=undefined;} : delivery ? ()=>{sent=false;} : undefined)
        : await this.api.request<Row>('/api/v1/local-chat','POST',{...base,protocol:3,profile:room ? undefined : profile,hasProjection:!!confirmed},key,signal,hook);
      if (method === 'GET' || (!room && !reply.profile && !reply.confirmed)) return reply.result;
      if (reply.shareOnly===true && method==='POST' && path==='/conversations/'+id+'/shares')
        return reply.result;
      if (recovered && reply.reuseWork) reply.result.work_snapshot=current.screen.conversation.work_snapshot;
      if (delivery && !currentLogin()) throw new Error('请重新查询原结果。');
      // A failed replacement with no committed changes returns only the
      // task. There is no new snapshot to save or timer to replace.
      if (room && path.endsWith('/turns') && reply.result?.status==='failed' &&
          !reply.snapshot && !reply.memoryWritten && !reply.directory && !reply.screen &&
          !reply.profile && !reply.confirmed) {
        // No room mutation was produced. Do not acknowledge an unsaved version.
        if (delivery) await forget(db,owner,delivery);
        return reply.result;
      }
      if (delivery && !reply.delivery?.version) throw new Error('请重新查询原结果。');
      if (idle) {
        if (idle.result && !recovered && reply.delivery?.version && reply.notDue)
          void control(this.api,idle.result,'ack',undefined,reply.delivery.version).catch(()=>{});
        if (reply.notDue) {
          idle.uncertain=false;
          idle.wait=Math.max(50,reply.notDue.wait);
          idle.until=Date.now()+reply.notDue.remaining;
          throw new Error('尚未到整理时间。');
        }
        idle.uncertain = !['completed','failed','cancelled'].includes(reply.result?.status) ||
          ['provider_result_unknown','request_state_unknown','inference_timeout','inference_unavailable','state_unknown'].includes(reply.result?.error?.code);
        // Save earlier successful blocks even if a later item failed. A
        // balance rejection must not schedule another purchase.
        const partial=reply.result?.status==='failed' && reply.snapshot &&
          (reply.memoryWritten || reply.result.error?.code==='insufficient_balance');
        if (reply.result?.status!=='completed' && !partial) {
          if (idle.result && reply.delivery?.version)
            void control(this.api,idle.result,'ack',undefined,reply.delivery.version).catch(()=>{});
          throw Object.assign(new Error('后台整理未完成。'),{code:'idle_terminal'});
        }
        if (idle.result) {
          idle.uncertain=true;
          if (!reply.delivery?.version) throw new Error('后台结果缺少版本。');
        }
      }
      if (room && reply.snapshot && reply.screen) {
        await this.joinScreen(reply,current,signal);
      }
      const roomId = id || reply.directory?.id;
      const schedule=nextMaintenance(path,reply,current);
      const due=schedule.maintenance;
      // Snapshot, first screen, directory and extracted profile commit together.
      // A second tab must never overwrite a newer branch or a deletion.
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(stores, 'readwrite', {durability:'strict'});
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(new Error('无法保存本机记录，请检查设备空间并刷新后重试。'));
        if (idle) fenceIdle(tx,owner,idle,currentLogin,'save');
        if (delivery) applied(tx,owner,delivery,reply.delivery.version,currentLogin,!!recovered);
        if (delivery || idle || reply.profile || reply.confirmed) {
          const profiles = tx.objectStore('profiles');
          if (delivery || idle?.result) {
            const projection=profiles.get([owner,'confirmed']);
            projection.onsuccess=()=>{if (projection.result!==confirmed) tx.abort();};
          }
          const check = profiles.get(owner);
          check.onsuccess = () => {
            if (check.result !== profile) return tx.abort();
            if (reply.profile) profiles.put(reply.profile, owner);
            if ((delivery || idle) && !reply.profile && !reply.confirmed) return;
            if (reply.confirmed) profiles.put(reply.confirmed,[owner,'confirmed']);
            else profiles.delete([owner,'confirmed']);
          };
        }
        if (!room) return;
        const key = [owner, roomId];
        const rooms = tx.objectStore('rooms'), directory = tx.objectStore('directory');
        const latest = rooms.get(key);
        latest.onsuccess = () => {
          if (latest.result?.snapshot !== current?.snapshot) return tx.abort();
          if (idle && (latest.result?.maintenance!==idle.due || !currentLogin() ||
              latest.result?.screen?.conversation.revision!==current.screen.conversation.revision ||
              latest.result?.screen?.messages.items.at(-1)?.id!==current.screen.messages.items.at(-1)?.id)) return tx.abort();
          if (reply.directory && reply.snapshot && reply.screen) {
            updateParts(tx,key,reply);
            const memoryGrant=reply.memoryGrant ?? (!idle && !reply.maintenance ? current?.memoryGrant : undefined);
            rooms.put({ ...mergeReply(reply,current), ...schedule, memoryGrant, productCode:true }, key);
            const previous = directory.get(key);
            previous.onsuccess = () => {
              const readSeq = previous.result?.readSeq || 0;
              const unread = (reply.delta && !reply.delta.changed.length && !reply.delta.reset && !reply.delta.cut ? previous.result?.unread : reply.directory.unread) && (reply.directory.recent_messages?.at(-1)?.seq || 0) > readSeq;
              directory.put({ ...reply.directory, productCode:true, maintenance:due, memoryUntil:schedule.memoryUntil, readSeq, unread }, key);
            };
          } else if (reply.result?.deleted && method === 'DELETE' && path === '/conversations/' + roomId) {
            tx.objectStore('parts').delete(IDBKeyRange.bound([...key,''],[...key,'\uffff']));
            rooms.delete(key);
            tx.objectStore('profiles').delete(marker(owner,roomId));
            directory.delete(key);
          } else tx.abort();
        };
      });
      if (idle?.result && !recovered)
        void control(this.api,idle.result,'ack',undefined,reply.delivery.version).catch(()=>{});
      markReply(key,'save');
      if (delivery && !this.upgrading) this.confirm(db,{...delivery,saved:reply.delivery.version});
      if (idle && reply.result?.error?.code==='insufficient_balance' && currentLogin())
        this.onMemoryNotice?.(roomId,'可用电量不足，本次记忆未全部整理。已完成的项目已保留。');
      if (room && !this.upgrading) this.maintenance(roomId, reply.directory ? due : undefined,schedule.memoryUntil,reply.directory?.revision);
      return reply.result;
    };
    if (idle) {
      try { return await run(); }
      catch (error) {
        // Only an unanswered submission needs the receipt. A rejected request
        // has no recoverable packet, and must not occupy the background lease.
        const {status,code}=error as Row;
        if (!recovered && idle.result && (idle.uncertain===undefined ||
            (status>=400 && status<500 && !['device_request_processed','invalid_response'].includes(code)))) {
          idle.uncertain=false;
        }
        throw error;
      }
    }
    if (method==='GET') {
      try { return await run(); }
      catch (error) {
        // Reads do not hold the writer lock. A branch change can retire pages
        // between reading the header and opening the parts transaction.
        // Restart at most once, only before dispatch and on a newer snapshot.
        if (!(error instanceof AbsentMaterial) || !readingSnapshot || recovered || !currentLogin()) throw error;
        const db=this.upgrading ?? await open();
        const latest=await read(db.transaction('rooms').objectStore('rooms').get([this.owner,id]));
        if (signal?.aborted) throw Object.assign(new Error('操作已停止。'),{code:'cancelled'});
        if (!currentLogin() || !latest?.snapshot || latest.snapshot===readingSnapshot) throw error;
        return run();
      }
    }
    const write=()=>navigator.locks ? navigator.locks.request(lockName,{signal},()=>run(true)) : run();
    // A private migration copy has no live foreground or idle writer.
    // A temporary foreground lease would survive an interrupted cutover.
    if (path.endsWith('/read') || (this.isolatedStage && recovered)) return write();
    const release=await this.intend();
    try { return await write(); }
    catch (error) {
      if (!delivery || recovered) throw error;
      const {code,status}=error as Row;
      if (!sent || (status>=400 && status<500 && !['device_request_processed','invalid_response'].includes(code))) {
        await forget(await open(),this.owner,delivery);
        throw error;
      }
      throw Object.assign(new Error('正在核对原回复，请勿重复发送。'),{code:'task_submission_unknown',deliveryKey:delivery.key});
    } finally { await release().catch(()=>{}); }
  }
}
