import type { PromptContent } from '@xinyuzhou/contracts/prompt-config';
export interface PromptSnapshot { name:string; purpose:string; tags:string[]; tag_colors?:Record<string,string>; visibility:'private'|'public'; content:PromptContent }
export interface PromptVersion extends PromptSnapshot { version:number; published_at:string; note:string; checksum:string; renderer_version:string; revision:number }
export interface PromptRecord extends PromptSnapshot { id:string; owner_id:string|null; archived:boolean; revision:number; updated_at:string; versions:PromptVersion[] }
export interface PromptOperation { operation_id:string; fingerprint:string; status:'succeeded'; version:number }
export type PromptFileKind = 'export' | 'send';
export interface PromptFileRecord {
    id:string; kind:PromptFileKind; tenant_id:string|null; actor_id:string; actor_name:string;
    created_at:string; source_ip:string|null; ip_source:'socket'|'unknown';
    prompt_id:string; prompt_name:string; version:number; format:'markdown'|'xml'; mode:'template'|'filled';
    filename:string; content_type:string; content:string; checksum:string;
    status:'generated'|'pending'|'received'|'succeeded'|'failed'|'unknown'; error:string|null;
    target_server:{id:string;name:string;address:string}|null; operation_id:string|null; verified_at:string|null;
}
export type PromptFileSummary = Omit<PromptFileRecord,'content'>;
export interface PromptRequestContext { source_ip:string|null; ip_source:'socket'|'unknown' }
/** A scheme as the management list needs it: the draft and every version without their content. */
export type PromptListRecord = Omit<PromptRecord,'content'|'versions'> & { versions:Omit<PromptVersion,'content'>[] };
export interface PromptListQuery {
    /** The operating tenant; null is the platform operator, who manages only platform schemes (owner_id null). */
    tenant:string|null;
    ownership:'all'|'own'|'public';
    status:'active'|'archived'|'all';
    /** Free-text predicate over the text a viewer sees; omitted when there is no search text. */
    matches?:(fields:{name:string;purpose:string;tags:string[]})=>boolean;
    tags:string[];
    page:number;
    pageSize:number;
}
export interface PromptStore {
    saveFileRecord(record:PromptFileRecord):Promise<void>;
    fileRecords(tenant:string|null,kind:PromptFileKind,page:number,pageSize:number):Promise<{items:PromptFileSummary[];total:number}>;
    fileRecord(tenant:string|null,id:string):Promise<PromptFileRecord|undefined>;
    all():Promise<PromptRecord[]>;
    /**
     * One page of the schemes `tenant` may read, newest `updated_at` first then by id. `updated_at`, name, purpose and tags are those of the draft
     * for schemes the tenant owns and of the last public version for platform schemes. `total` counts every scheme that passes all filters; `tag_options` are the distinct tags
     * of the schemes that pass every filter except `tags`, in no particular order.
     */
    list(query:PromptListQuery):Promise<{items:PromptListRecord[];total:number;tag_options:string[]}>;
    get(id:string):Promise<PromptRecord|undefined>;
    put(row:PromptRecord):Promise<void>;
    operation(actor:string,id:string,key:string):Promise<PromptOperation|undefined>;
    saveOperation(actor:string,id:string,operation:PromptOperation):Promise<void>;
    audit(actor:string,id:string,action:string,revision:number):Promise<void>;
}
export interface PromptRepository { transaction<T>(run:(store:PromptStore)=>Promise<T>,readOnly?:boolean):Promise<T> }
