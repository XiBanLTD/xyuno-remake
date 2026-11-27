import type { PromptFileRecord } from './prompts.js';
export interface ModelConnection {
    id:string; name:string; json_url:string; file_url:string; credential:string;
    timeout_ms:number; revision:number; enabled:boolean; updated_at:string;
}
export interface PromptDelivery extends Omit<PromptFileRecord,'status'> {
    status:'pending'|'received'|'failed'|'unknown'; delivery:'json'|'file';
}
export interface DeliveryRequest { actor_id:string; fingerprint:string; deadline_at:string; record:PromptDelivery }
export interface ModelConnectionStore {
    connections():Promise<ModelConnection[]>;
    connection(id:string):Promise<ModelConnection|undefined>;
    saveConnection(row:ModelConnection):Promise<void>;
    creation(actor:string,operation:string):Promise<{fingerprint:string;id:string;connection:ModelConnection}|undefined>;
    saveCreation(actor:string,operation:string,value:{fingerprint:string;id:string;connection:ModelConnection}):Promise<void>;
    request(operation:string):Promise<DeliveryRequest|undefined>;
    saveRequest(operation:string,request:DeliveryRequest):Promise<void>;
    finish(operation:string,record:PromptDelivery):Promise<void>;
}
export interface ModelConnectionRepository {
    initialize():Promise<void>;
    transaction<T>(run:(store:ModelConnectionStore)=>Promise<T>,readOnly?:boolean):Promise<T>;
}
export interface DeliveryCredential { seal(value:string):string; open(value:string|null):string }
export interface PromptEnvelope {
    operation_id:string; prompt_id:string; prompt_name:string; version:number;
    format:'markdown'|'xml'; mode:'template'|'filled'; filename:string; content_type:string; checksum:string; content:string;
}
export interface PromptDeliveryTransport {
    send(connection:ModelConnection,delivery:'json'|'file',envelope:PromptEnvelope):Promise<{status:'received'|'failed'|'unknown';error:string|null}>;
}
