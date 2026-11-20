import type { Principal } from './bootstrap.js';
export type ObjectValue = Record<string, any>;
export class JournalConstraintError extends Error {constructor(readonly constraint:'fingerprint'|'sn_busy'){super(constraint);}}
export interface SynchronizationAccessRows {
 owners(creator?:string):Promise<ObjectValue[]>;owner(sn:string,code:string):Promise<ObjectValue|undefined>;insertOwner(actor:string,sn:string,code:string):Promise<void>;deleteOwner(sn:string,code:string):Promise<void>;
 app(id:unknown):Promise<ObjectValue|undefined>;account(id:string):Promise<ObjectValue|undefined>;plan(id:string):Promise<ObjectValue|undefined>;
 routes(id:string):Promise<ObjectValue[]>;voiceRoutes(id:string):Promise<ObjectValue[]>;
 writeRoute(id:string,sn:string,code:string,version:number):Promise<void>;removeConflictingVoiceRoutes(id:string,voice:string,sn:string,code:string):Promise<void>;writeVoiceRoute(id:string,voice:string,sn:string,code:string,version:number):Promise<void>;
 unpublishOtherSns(id:string,sns:string[]):Promise<void>;writeRelease(id:string,version:number,config:string):Promise<void>;
}
export interface SynchronizationAccessRepository extends SynchronizationAccessRows {transaction<T>(lock:boolean,action:(rows:SynchronizationAccessRows)=>Promise<T>):Promise<T>;}
export interface AdmissionLock {run<T>(action:()=>Promise<T>):Promise<T>;background<T>(action:()=>T):T;}
export interface OperationRow { id:string;fingerprint:string;action:string;sn:string;app_code:string;actor_id:string;status:string;result:string|null;created_at:string; }
export interface UpstreamJournal {
 operation(id:unknown):Promise<OperationRow|null>;
 reserve(row:Omit<OperationRow,'created_at'|'result'>):Promise<{operation_id:string;status:string;replayed:true;result:unknown}|null>;
 finish(id:string,status:string,result:ObjectValue):Promise<void>; markUncertain(id:string):Promise<void>;
 running(sn:string):Promise<boolean>; reconcile(id:string,previous:string|null,result:ObjectValue):Promise<boolean>;
 get(kind:string,identity:string):Promise<{data:ObjectValue;checked_at:string}|null>;
 put(kind:string,identity:string,data:ObjectValue):Promise<void>; forget(sn:string,code:string):Promise<void>; recover():Promise<void>;
}
export interface SyncStore {
 saveDraft(sn:string,code:string,fields:ObjectValue,actor:string,revision:number|bigint):Promise<ObjectValue|null>;
 draft(sn:string,code:string):Promise<ObjectValue|null>; claim(sn:string,code:string,revision:number|bigint):Promise<void>;
 finishDraft(sn:string,code:string,revision:number|bigint,state:string,message:string):Promise<void>; deleteDraft(sn:string,code:string):Promise<void>;
 createJob(id:string,actor:string,target:string):Promise<void>; job(actor:Principal,id?:string):Promise<ObjectValue|null>;
 uncertain(target:string):Promise<boolean>; finishJob(id:string,state:string,message:string):Promise<void>; progress(id:string,message:string):Promise<void>;
 recover():Promise<void>; withVoiceGuard<T>(fields:ObjectValue,action:()=>Promise<T>):Promise<T>;
}
export interface DraftRows {voice(code:string):Promise<ObjectValue|undefined>;draft(sn:string,code:string):Promise<ObjectValue|null>;writeDraft(sn:string,code:string,fields:string,actor:string,revision:number|bigint):Promise<void>;audit(actor:string,code:string,sn:string):Promise<void>;}
export interface SyncStoreRepository extends Omit<SyncStore,'saveDraft'|'claim'|'withVoiceGuard'> {transaction<T>(action:(rows:DraftRows)=>Promise<T>):Promise<T>;claimChanged(sn:string,code:string,revision:number|bigint):Promise<boolean>;}
export interface SynchronizationAccess {
 requireApp(actor:Principal,sn:string,code:unknown,write:boolean):Promise<void>;
 owners(actor:Principal):Promise<ObjectValue[]>; recordApp(actor:Principal,sn:string,code:unknown):Promise<void>; removeApp(sn:string,code:string):Promise<void>;
 application(actor:Principal,id:unknown):Promise<ObjectValue>; activeActor(actor:Principal):Promise<void>; activeDealer(id:string):Promise<Principal>;
 recordRoute(id:string,sn:string,code:string,version:number):Promise<void>; recordVoiceRoute(id:string,voice:string,sn:string,code:string,version:number):Promise<void>;
 publishRelease(app:ObjectValue,sns:string[]):Promise<void>;
}
export interface ResourceManager { post(path:string,data:ObjectValue,write?:boolean):Promise<ObjectValue>; }
export interface SynchronizationConfiguration { pairs:{sn:string;license:string}[]; sku:string;appCode:string;customVariable:string;clean(value:unknown):unknown; }
