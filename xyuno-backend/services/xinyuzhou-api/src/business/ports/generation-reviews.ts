export interface GenerationMaterial {
    input_text: string|null;
    input_images: string[];
    generated_text: string|null;
    generated_images: string[];
    generated_audio?: string[];
}
export interface GenerationSubmission extends GenerationMaterial {
    tenant_id: string; account_id: string; source_id: string; source_version: number;
}
export interface GenerationRow { id:string;status:string;source_version:number;material:GenerationMaterial }
export interface GenerationLookupRow extends GenerationRow {
    source_id:string;
    status:'pending'|'approved'|'rejected'|'cancelled';
    decided_at:Date|null;
}
export type GenerationDecision = {status:'approved'|'rejected'};
export type GenerationArchiveResult = {
    decision:GenerationDecision|null;
    execution:'not_started'|'executing'|'unknown'|'failed'|'applied';
};
// A null entry means the archive has no case. An absent entry means its result could not be read.
export type GenerationArchiveReader = (tenant:string,ids:string[])=>Promise<Map<string,GenerationArchiveResult|null>>;
interface Delivery {
    id:string;source_id:string;source_version:number;generated_text:string|null;generated_images:string[];decided_at:Date;
    audio: {id:string;object_key:string}[];
    assets: {id:string;object_key:string;width:number;height:number}[];
}
interface GenerationTransaction {
    lockOwner(tenant:string,owner:string):Promise<boolean>;
    enabled():Promise<boolean>;
    latest(owner:string,source:string):Promise<number|undefined>;
    find(owner:string,source:string,version:number):Promise<GenerationRow|undefined>;
    retain(id:string,owner:string,assets:string[],generated:string[],audio?:string[]):Promise<number>;
    supersede(owner:string,source:string):Promise<void>;
    create(id:string,input:GenerationSubmission):Promise<void>;
}
export interface GenerationStore {
    lookup(tenant:string,ids:string[]):Promise<GenerationLookupRow[]>;
    transaction<T>(run:(tx:GenerationTransaction)=>Promise<T>):Promise<T>;
    delivered(owner:string,cursor:string,limit:number):Promise<Delivery[]>;
}
