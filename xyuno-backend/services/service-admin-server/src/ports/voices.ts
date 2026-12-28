import type { Principal } from './bootstrap.js';
import type { ObjectValue, ResourceManager } from './synchronization.js';
export type VoiceRow = ObjectValue;
export interface VoiceSession {
 registration(id:string):Promise<VoiceRow|undefined>; registrationByCode(code:string):Promise<VoiceRow|undefined>;
 previous(fingerprint:string):Promise<VoiceRow|undefined>; runningCount():Promise<number>;
 registrations(actor:Principal):Promise<VoiceRow[]>; catalog(actor:Principal):Promise<VoiceRow[]>;
 blockedPresets(codes:string[]):Promise<string[]>;
 insertRegistration(row:VoiceRow):Promise<void>; updateRegistration(id:string,values:VoiceRow):Promise<void>;
 upload(id:string):Promise<VoiceRow|undefined>; insertUpload(id:string,key:string,after:number):Promise<void>; updateUpload(id:string,values:VoiceRow):Promise<void>;
 cleanupDue(now:number,id?:string):Promise<VoiceRow[]>;
 deletion(id:string):Promise<VoiceRow|undefined>; deletions(actor:Principal,limit?:number):Promise<VoiceRow[]>;
 insertDeletion(row:VoiceRow):Promise<void>; updateDeletion(id:string,values:VoiceRow):Promise<void>;
 references(code:string):Promise<{apps:string[];devices:string[];owners:string[];bindings:boolean;routes:boolean;previews:boolean;drafts:string[];sync:string[]}>;
 recover():Promise<void>;
}
export interface VoicesRepository { read<T>(run:(session:VoiceSession)=>Promise<T>):Promise<T>; transaction<T>(run:(session:VoiceSession)=>Promise<T>, locked?:boolean):Promise<T>; }
export interface VoiceUpstreamReferences { inspect():Promise<{routes:VoiceRow[];snapshots:string[];operations:VoiceRow[]}>; }
export interface VoiceUploads { readonly urlTtl:number; objectKey(id:string,suffix:string):string; putAndSign(key:string,data:Uint8Array):Promise<string>; delete(key:string):Promise<void>; }
export interface VoiceAudioValidator { validate(data:Uint8Array,filename:unknown):Promise<string>; }
export interface VoicesOptions { systemCodes:string[]; presets?:Record<string,string>; cloningEnabled?:boolean; uploads?:VoiceUploads; audio?:VoiceAudioValidator; upstreamReferences:VoiceUpstreamReferences; manager:ResourceManager; prepareDelete?:(code:string)=>Promise<void>; now?:()=>number; }
