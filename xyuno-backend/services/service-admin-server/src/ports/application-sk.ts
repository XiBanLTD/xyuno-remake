import type {Principal} from './bootstrap.js';
/** Optional narrowing of the paged access listing; every field is an exact or substring match applied in SQL, so total and pages describe the same rows. */
export type AccessFilter={q?:string;disabled?:boolean;role?:string;dealerId?:string;appId?:string;ids?:string[]};
export type AccessCollection='accounts'|'applications'|'devices';
export type AccessPage={after:string|null;limit:number;filter?:AccessFilter};
export type AppRow={id:string;dealer_id:string;name:string;config:string;disabled:number;deleted_at:number;version:number};
export type DeviceRow={id:string;dealer_id:string;app_id:string;name:string;overrides:string;disabled:number;expires_at:number;request_quota:number;assignment_version:number;deleted:boolean;legacy?:number};
export type PlanRow={dealer_id:string;disabled:number;expires_at:number;max_apps:number;concurrency:number;concurrency_max:number;concurrency_editable:number|boolean;owner_role:string;[key:string]:unknown};
export type Configuration={id:string;voice:string;available:boolean;upstream_routes:Record<string,unknown>[]};
export interface ApplicationSyncPort {
 withAdmission<T>(work:()=>Promise<T>):Promise<T>;
 active():boolean;
 start(body:{action:'provision';app_id:string},actor:Principal):Promise<unknown>;
}
export interface RuntimeRouteConfiguration {
 appId:string; bySn:Record<string,{license:string}>; deviceCode:string; conversationVariable:string;
 uploadFormat?:string;uploadRate?:number;downloadFormat?:string;downloadRate?:number;
}
export interface ApplicationSkStore {
 app(id:unknown):Promise<AppRow|undefined>; device(id:unknown):Promise<DeviceRow|undefined>;
 plan(id:unknown):Promise<PlanRow|undefined>;
 appCount(dealer:string):Promise<number>;deviceCount(app:string):Promise<number>;
 voice(code:string):Promise<{pending:boolean;creator_id:string|null;state:string|null}>;pending(app:string):Promise<boolean>;
 insertApp(row:AppRow):Promise<void>;updateApp(row:AppRow):Promise<void>;
 insertDevice(row:DeviceRow):Promise<void>;updateDevice(row:DeviceRow):Promise<void>;
 deleteDevice(id:string,now:number):Promise<void>;
 key(id:string):Promise<{id:string;digest:string;ciphertext:Uint8Array|null}|undefined>;
 issue(id:string,key:{keyId:string;digest:string;ciphertext:Uint8Array},expiry:number):Promise<void>;
 audit(actor:string,action:string,target:string):Promise<void>;
 routes(app:string,voice:boolean):Promise<Record<string,unknown>[]>;
 /** Without `page` the rows come back in physical order (the Python control plane contract). With `page`: ordered by id, ids after `page.after`, at most `page.limit` rows. */
 listApps(dealer?:string,page?:AccessPage):Promise<AppRow[]>;listDevices(dealer?:string,page?:AccessPage):Promise<DeviceRow[]>;listAccounts(dealer?:string,page?:AccessPage):Promise<Record<string,unknown>[]>;
 /** Number of rows of one collection visible to `dealer` that match `filter` (paging cursor ignored); the same predicate as the paged list. */
 countAccess(collection:AccessCollection,dealer:string|undefined,filter?:AccessFilter):Promise<number>;
 /** Batch forms of routes/deviceCount/plan/key listing for the access view: one statement per kind, grouped by owner id; each group keeps the rows and row order of the single-id form, missing ids have no entry. */
 routesByApp(apps:string[],voice:boolean):Promise<Map<string,Record<string,unknown>[]>>;deviceCounts(apps:string[]):Promise<Map<string,number>>;
 plans(ids:string[]):Promise<Map<string,PlanRow>>;keysByOwner(ids:string[],device:boolean):Promise<Map<string,Record<string,unknown>[]>>;
 resolveKey(value:unknown,byDigest:boolean):Promise<{id:string;device_id:string;digest:string;expires_at:number;revoked:number}|undefined>;
 hasSecret(keyId:string):Promise<boolean>;storeSecret(keyId:string,ciphertext:Uint8Array):Promise<void>;
 release(appId:string):Promise<{config:string;version:number}|undefined>;
 privateVoices(deviceId:string,appId:string,version:number,assignment:number):Promise<string[]>;
}
export interface ApplicationSkRepository {transaction<T>(work:(store:ApplicationSkStore)=>Promise<T>):Promise<T>;read<T>(work:(store:ApplicationSkStore)=>Promise<T>):Promise<T>;}
