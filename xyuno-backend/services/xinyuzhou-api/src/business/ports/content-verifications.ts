import type {ProvenanceActor,ProvenanceScope} from './content-provenance.js';
export type VerificationRow={id:string;created_at:string;updated_at:string;actor_id:string;tenant_id:string|null;request_id:string;fingerprint:string;file_name:string;file_size:number;mime_type:string;file_hash:string;status:string;result:Record<string,unknown>};
export interface VerificationStore{
 reserve(row:Omit<VerificationRow,'created_at'|'updated_at'|'result'>):Promise<VerificationRow>;
 finish(id:string,status:string,result:Record<string,unknown>):Promise<VerificationRow>;
 list(scope:ProvenanceScope,q:Record<string,string>):Promise<{items:VerificationRow[];total:number;page:number;page_size:number}>;
 detail(scope:ProvenanceScope,id:string):Promise<VerificationRow|undefined>;
}
export type VerificationReader=(actor:ProvenanceActor,body:Record<string,unknown>)=>Promise<Record<string,unknown>>;
