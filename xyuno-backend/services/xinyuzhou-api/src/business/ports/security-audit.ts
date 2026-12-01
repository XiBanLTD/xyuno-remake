export interface AuditState {
 revision:number; enabled:boolean; start_at:string; interval_minutes:number; watermark:string|null;
 window_start:string|null; window_end:string|null; window_target_end:string|null; next_page:number; status:string; last_error:string|null; last_success_at:string|null;
}
export interface AuditRecord {
 id:string; detection_request_id:string; service_code:string; bailian_request_id:string|null; data_id:string|null;
 provider_account_id:string|null; request_time:string; risk_level:string|null; labels:string|null; suggestion:string|null;
 content:string|null; scan_result:string|null; raw:Record<string,unknown>;
 account_id:string|null; tenant_id:string|null; card_id:string|null; conversation_id:string|null; link_evidence:Record<string,unknown>|null;
}
export interface AuditScope {tenant_id?:string; superadmin:boolean}
export interface AuditFilter {kind:string;q:string;risk_level:string;linked:string;page:number;page_size:number}
export interface AuditLease {id:string;state:AuditState;start:string;end:string;page:number}
export interface AuditStore {
 read():Promise<AuditState>;
 change(input:{revision:number;enabled:boolean;start_at:string;interval_minutes:number},actor:string):Promise<AuditState|undefined>;
 claim(manual:boolean):Promise<AuditLease|null>;
 shrink(lease:AuditLease,end:string):Promise<void>;
 finish(lease:AuditLease,items:AuditRecord[],last:boolean):Promise<void>;
 fail(lease:AuditLease,code:string):Promise<void>;
 list(scope:AuditScope,filter:AuditFilter):Promise<{items:AuditRecord[];total:number;page:number;page_size:number}>;
 detail(scope:AuditScope,id:string):Promise<AuditRecord|undefined>;
 dashboard(scope:AuditScope):Promise<{total:number;risk_count:number;linked_count:number;unlinked_count:number;by_service:{name:string;count:number}[];by_risk:{name:string;count:number}[]}>;
 users(scope:AuditScope):Promise<{items:{account_id:string;tenant_id:string;record_count:number;risk_count:number}[];total:number}>;
}
export interface ScanPage {items:Record<string,unknown>[];total:number;query_request_id:string|null}
export interface ScanReader {configured():boolean;read(input:{start:string;end:string;page:number;page_size:number}):Promise<ScanPage>}

export interface AuditLink {bailian_request_id:string;account_id:string;tenant_id:string;card_id:string|null;conversation_id:string|null;evidence:Record<string,unknown>}
export type AuditLinkReader=(ids:string[])=>Promise<AuditLink[]>;
