import type { PromptContent } from '@xinyuzhou/contracts/prompt-config';
export interface PromptSnapshot { name:string; purpose:string; tags:string[]; visibility:'private'|'public'; content:PromptContent }
export interface PromptVersion extends PromptSnapshot { version:number; published_at:string; note:string; checksum:string; renderer_version:string; revision:number }
export interface PromptRecord extends PromptSnapshot { id:string; owner_id:string|null; archived:boolean; revision:number; updated_at:string; versions:PromptVersion[] }
export interface PromptOperation { operation_id:string; fingerprint:string; status:'succeeded'; version:number }
export interface PromptStore {
    all():Promise<PromptRecord[]>;
    get(id:string):Promise<PromptRecord|undefined>;
    put(row:PromptRecord):Promise<void>;
    operation(actor:string,id:string,key:string):Promise<PromptOperation|undefined>;
    saveOperation(actor:string,id:string,operation:PromptOperation):Promise<void>;
    audit(actor:string,id:string,action:string,revision:number):Promise<void>;
}
export interface PromptRepository { transaction<T>(run:(store:PromptStore)=>Promise<T>,readOnly?:boolean):Promise<T> }
