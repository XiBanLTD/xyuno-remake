import type {Principal} from './bootstrap.js';
import type {ObjectValue,OperationRow} from './synchronization.js';
export interface VoicePrincipal extends ObjectValue {key_id:string;tenant:string;user:string;scopes:string[];binding:ObjectValue;}
export interface BusinessVoiceStore {
 job(id:string):Promise<ObjectValue|undefined>;insertJob(row:ObjectValue):Promise<void>;updateJob(id:string,values:ObjectValue):Promise<void>;
 registrations(tenant:string,user:string):Promise<ObjectValue[]>;registration(id:string):Promise<ObjectValue|undefined>;
 registrationName(code:string,tenant:string,user:string):Promise<string|undefined>;speechGrants(p:VoicePrincipal):Promise<ObjectValue[]>;
 bindings(query:{device?:string;voice?:string;app?:string;operation?:string;active?:boolean}):Promise<ObjectValue[]>;
 adminJobs(id?:string,limit?:number):Promise<ObjectValue[]>;
 pendingBinding(device:string,voice:string):Promise<boolean>;upsertBinding(row:ObjectValue):Promise<void>;
 updateBindings(query:{device?:string;voice?:string;app?:string;operation?:string;states?:string[];notUnbound?:boolean},values:ObjectValue):Promise<void>;
 device(id:string):Promise<ObjectValue|undefined>;app(id:string):Promise<ObjectValue|undefined>;
 shared(app:string,voice:string,operation:string):Promise<boolean>;
 routes(query:{app?:string;voice?:string;sn?:string;code?:string}):Promise<ObjectValue[]>;removeRoutes(query:{app?:string;voice?:string;sn?:string;code?:string}):Promise<void>;
 publicRoute(sn:string,code:string):Promise<boolean>;audit(actor:string,action:string,target:string):Promise<void>;
 recoverJobs():Promise<void>;
}
export interface BusinessVoiceRepository {read<T>(fn:(store:BusinessVoiceStore)=>Promise<T>):Promise<T>;transaction<T>(fn:(store:BusinessVoiceStore)=>Promise<T>,locked?:boolean):Promise<T>;migrate():Promise<void>;recover():Promise<void>;}
export interface BusinessVoiceRegistry {
 readonly cloningEnabled:boolean;readonly uploadsAvailable:boolean;readonly registrationModels:readonly unknown[];
 requireCloning():void;availablePresets():Promise<Record<string,string>>;
 view(actor:Principal,id?:string):Promise<ObjectValue>;deletion(actor:Principal,id:string):Promise<ObjectValue>;
 createUploaded(actor:Principal,metadata:ObjectValue,data:Uint8Array,ownerScope?:unknown):Promise<ObjectValue>;
 delete(actor:Principal,body:unknown):Promise<ObjectValue>;
}
export interface BusinessVoicePreview {
 prepareVoice(code:string):Promise<unknown>;
 view(actor:Principal,id:string):Promise<ObjectValue>;cancel(actor:Principal,id:string):Promise<ObjectValue>;
 stream(actor:Principal,id:string,offset:unknown):Promise<unknown>;audio(actor:Principal,id:string):Promise<Uint8Array>;
 create(actor:Principal,body:ObjectValue,options:{principalOverride:VoicePrincipal;billingPurpose:'user';previewText?:string}):Promise<unknown>;
}
export interface BindingCloud {
 withAdmission<T>(fn:()=>Promise<T>):Promise<T>;active():boolean;
 reserveExternal(holder:{id:string;actor_id:string;target:string}):void;releaseExternal(id:string):void;
 lockSn<T>(sn:string,fn:()=>Promise<T>):Promise<T>;checkSn(sn:string):void;
 app(sn:string,code:string):Promise<ObjectValue>;listApps(sn:string,page:number,size:number):Promise<ObjectValue>;
 provisionSns():Promise<string[]>;applicationFields(app:ObjectValue,current:ObjectValue):ObjectValue;
 mutate(body:ObjectValue,actor:Principal,sn:string):Promise<ObjectValue>;
 operation(id:string):Promise<OperationRow|null>;finishOperation(id:string,status:string,result:ObjectValue):Promise<void>;
 recordApp(actor:Principal,sn:string,code:string):Promise<void>;removeApp(sn:string,code:string):Promise<void>;
 recordVoiceRoute(app:string,voice:string,sn:string,code:string,version:number):Promise<void>;
 snapshot(kind:string,id:string):Promise<{data:ObjectValue}|null>;putSnapshot(kind:string,id:string,data:ObjectValue):Promise<void>;forgetApp(sn:string,code:string):Promise<void>;
 clean(value:ObjectValue):ObjectValue;readonly appCode:string;
}
export interface BusinessVoiceOptions {
 access:{resolve(key?:unknown,keyId?:unknown):Promise<VoicePrincipal>;application(actor:Principal,id:string):Promise<ObjectValue>};
 registry:BusinessVoiceRegistry;preview:BusinessVoicePreview;cloud:BindingCloud;
 recording(data:Uint8Array,mime:string):Promise<{data:Uint8Array;suffix:string}>;
 lazyVoice:boolean;snapshotVoice:boolean;now?:()=>number;
}
