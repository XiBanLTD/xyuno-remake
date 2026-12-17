export interface AccountHistoryItem {
 kind:'publication'|'review'|'report';id:string;tenant_id:string;account_id:string;created_at:string;status:string;
 title?:string;publication_id?:string;review_id?:string;round?:number;work_order_id?:string|null;
 reporter_id?:string;target_account_id?:string;conclusion?:string;source_version:string;cursor:string;
}
export interface AccountHistoryStore { list(tenant:string,account:string,viewer:string|null,after:string,limit:number):Promise<AccountHistoryItem[]> }
