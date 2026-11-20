import type {Principal} from './bootstrap.js';
import type {ObjectValue} from './synchronization.js';
export interface PreviewRows {
 recoverRunning():Promise<void>;runningAtRestart():Promise<ObjectValue[]>;hasBilling():Promise<boolean>;expired(now:number):Promise<string[]>;
 job(id:string):Promise<ObjectValue|undefined>;voice(code:string):Promise<ObjectValue|undefined>;
 running():Promise<ObjectValue[]>;chats(tenant:string,user?:string):Promise<ObjectValue[]>;
 insert(row:{id:string;actor:string;voice:string;key:string|null;device:string|null}):Promise<void>;
 complete(id:string,text:string,requestId:string|null,expires:number):Promise<void>;failed(id:string,message:string,requestId:string|null):Promise<void>;
 billing(action:'reserve'|'finish'|'reconcile',args:unknown[]):Promise<ObjectValue>;
}
export interface PreviewRepository extends PreviewRows {
 initialize():Promise<void>;
 transaction<T>(dealer:string|null,action:(rows:PreviewRows)=>Promise<T>):Promise<T>;
 candidates(dealer:string,now:number):Promise<string[]>;
 recoverRunning():Promise<void>;runningAtRestart():Promise<ObjectValue[]>;hasBilling():Promise<boolean>;
 expired(now:number):Promise<string[]>;markCleaned(id:string):Promise<void>;
}
export interface PreviewRouteRepository {
 all():Promise<ObjectValue[]>;get(sn:string):Promise<ObjectValue|null>;
 state(sn:string,state:string):Promise<void>;stateVoice(sn:string,state:string,voice:string):Promise<void>;
 creating(sn:string):Promise<void>;ready(sn:string,code:string,voice:string,mode:string):Promise<void>;remove(sn:string):Promise<void>;initialize():Promise<void>;recover():Promise<void>;
}
export interface PreviewIdentity {resolve(keyId:string):Promise<ObjectValue>;eligiblePlan(actor:Principal):Promise<void>;voices(actor:Principal):Promise<{voices:{code:string}[]}>;}
export interface PreviewLock {release():void;}
export interface PreviewFiles {
 lockSn(sn:string):PreviewLock|null;lockPreparation(digest:string):PreviewLock|null;
 allocateTask(appId:string,sn:string):string;
 readAudio(id:string):Uint8Array|null;writeAudio(id:string,data:Uint8Array):void;deleteAudio(id:string):void;
 deleteStream(id:string):void;stream(id:string,offset:number):Uint8Array;openStream(id:string):{write(data:Uint8Array):void;close():void};
}
export interface PreviewSynthesisConfig extends ObjectValue {app_id:string;sn:string;license_key:string;app_code:string;preview_text?:string;}
export interface PreviewSynthesizer {synthesize(config:PreviewSynthesisConfig,taskId:string,format:string,rate:number|undefined,signal:AbortSignal,onChunk?:(chunk:Uint8Array)=>void,mark?:(name:string)=>void):Promise<{audio:Uint8Array;text:string;request_id:string|null}>;}
export interface PreviewConfiguration {settings:ObjectValue;presets:string[];downloadFormat:string;downloadRate?:number;snapshotMode:boolean;timing?:boolean;}
