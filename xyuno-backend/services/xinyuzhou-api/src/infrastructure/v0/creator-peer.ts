import type {V0PublicationRecord} from '../../business/cases/v0-publications.js';
import type { Scope, JsonObject } from '../../business/ports/case-archive.js';
import { BusinessError } from '../../api/errors.js';
export interface LegacyCreator extends JsonObject {id:string;tenant_id:string;account_id:string;attempt:number;status:string;statement:string;created_at:string;updated_at:string;account_name:string}
export interface LegacyReport extends JsonObject {id:string;tenant_id:string;account_id:string;revision:number;status:string;created_at:string;target_type:string;target_id:string;target_account_id:string;reason:string}
type LegacyReviewerRow = {id:string;name:string;role:string;tenant_id?:string|null;parent_id:string;disabled?:unknown;access?:string};
type LegacyPage<T> = {items:T[];next_cursor?:string|null};
export interface LegacyReviewer {id:string;name:string;role:string;tenant_id:string|null;disabled:boolean;access?:string}
/** This peer has one server configured origin; it never accepts an origin or actor header from a browser. */
export class LegacyCreatorPeer {
    constructor(readonly origin:string,private readonly management:string,private readonly authorization:string) {}
    private async request<T = unknown>(origin:string,path:string,method='GET',body?:unknown,key?:string):Promise<T>{
        let response:Response;
        try {response=await fetch(new URL(path,origin),{method,headers:{Authorization:this.authorization,'Content-Type':'application/json',...(key?{'Idempotency-Key':key}:{})},
            ...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal:AbortSignal.timeout(10000)});}
        catch {throw new BusinessError(503,'legacy_unavailable','旧业务暂时不可访问，动作结果须通过原请求核实。');}
        const value=await response.json() as T & {error?:{code?:string;message?:string}};
        if(!response.ok) throw new BusinessError(response.status,value.error?.code??'legacy_error',value.error?.message??'旧业务拒绝了请求。');
        return value;
    }
    async actor(options:{allowPublication?:boolean}={}):Promise<Scope & {capabilities:string[];access?:string}>{
        const value=await this.request<{id:string;role:string;tenant_id?:string|null;access?:string}>(this.origin,'/admin/v1/product/session');
        if(typeof value.id!=='string'||!['superadmin','dealer','admin'].includes(value.role)||(value.access==='review_tickets'&&!options.allowPublication))
            throw new BusinessError(403,'legacy_permission_denied','当前旧管理身份无权处理创作者或举报工单。');
        if(value.role!=='superadmin' && typeof value.tenant_id!=='string') throw new BusinessError(403,'tenant_required','旧管理身份缺少租户范围。');
        // Old report resolution permits all three verified operator roles to suspend the target account.
        return {id:value.id,role:value.role,tenant_id:value.tenant_id??null,capabilities:value.access==='review_tickets'?[]:['product.account.suspend'],...(value.access==='review_tickets'?{access:'review_tickets'}:{})};
    }
    creator(id:string):Promise<LegacyCreator>{return this.request(this.origin,'/admin/v1/product/creators/'+encodeURIComponent(id));}
    async creators():Promise<LegacyCreator[]>{
        const rows:LegacyCreator[]=[];let cursor='';
        do {const value=await this.request<LegacyPage<LegacyCreator>>(this.origin,'/admin/v1/product/creators?limit=100'+(cursor?'&cursor='+encodeURIComponent(cursor):''));
            rows.push(...value.items);const next=value.next_cursor??'';
            if(next&&next===cursor) throw new BusinessError(502,'invalid_legacy_page','旧申请分页游标未前进。');cursor=next;
        }while(cursor);
        return rows;
    }
    report(id:string):Promise<LegacyReport>{return this.request(this.origin,'/admin/v1/product/reports/'+encodeURIComponent(id));}
    async reports():Promise<LegacyReport[]>{
        const rows:LegacyReport[]=[];let cursor='';
        do {const value=await this.request<LegacyPage<LegacyReport>>(this.origin,'/admin/v1/product/reports?limit=100'+(cursor?'&cursor='+encodeURIComponent(cursor):''));
            rows.push(...value.items);const next=value.next_cursor??'';
            if(next&&next===cursor) throw new BusinessError(502,'invalid_legacy_page','旧举报分页游标未前进。');cursor=next;
        }while(cursor);
        return rows;
    }
    review(id:string):Promise<V0PublicationRecord>{return this.request(this.origin,'/admin/v1/product/reviews/'+encodeURIComponent(id));}
    async reviews():Promise<V0PublicationRecord[]>{
        const rows:V0PublicationRecord[]=[];let cursor='';
        do {const value=await this.request<LegacyPage<V0PublicationRecord>>(this.origin,'/admin/v1/product/reviews?limit=100'+(cursor?'&cursor='+encodeURIComponent(cursor):''));
            rows.push(...value.items);const next=value.next_cursor??'';
            if(next&&next===cursor) throw new BusinessError(502,'invalid_legacy_page','旧审核分页游标未前进。');cursor=next;
        }while(cursor);
        return rows;
    }
    reviewDecision(id:string,body:JsonObject,key:string){return this.request(this.origin,'/admin/v1/product/reviews/'+encodeURIComponent(id)+'/decision','POST',body,key);}
    reviewReceipt(id:string,body:JsonObject,key:string):Promise<{found:false}|{found:true;result:unknown}>{
        const query=new URLSearchParams({request_id:key,expected_attempt:String(body.expectedAttempt),status:String(body.status),reason:String(body.reason),age_rating:String(body.age_rating)});
        return this.request(this.origin,'/admin/v1/product/reviews/'+encodeURIComponent(id)+'/receipt?'+query);
    }
    resolveReport(id:string,body:JsonObject,key:string){return this.request(this.origin,'/admin/v1/product/reports/'+encodeURIComponent(id)+'/resolve','POST',body,key);}
    reportReceipt(id:string,body:JsonObject,key:string):Promise<{found:false}|{found:true;result:unknown}>{
        const query=new URLSearchParams({request_id:key,expected_revision:String(body.expectedRevision),action:String(body.action),resolution:String(body.resolution)});
        return this.request(this.origin,'/admin/v1/product/reports/'+encodeURIComponent(id)+'/receipt?'+query);
    }
    async reviewers():Promise<LegacyReviewer[]>{
        const value=await this.request<{accounts?:LegacyReviewerRow[]}>(this.management,'/api/access');
        const restricted=await this.request<{items?:LegacyReviewerRow[]}>(this.origin,'/admin/v1/product/reviewers');
        return [...(value.accounts??[]),...(restricted.items??[])].filter(p=>['superadmin','dealer','admin'].includes(p.role)).map(p=>({id:p.id,name:p.name,role:p.role,
            tenant_id:p.role==='superadmin'?null:p.tenant_id??(p.role==='dealer'?p.id:p.parent_id),disabled:Boolean(p.disabled),...(p.access?{access:p.access}:{})}));
    }
    decision(id:string,body:JsonObject,key:string){return this.request(this.origin,'/admin/v1/product/creators/'+encodeURIComponent(id)+'/decision','POST',body,key);}
    receipt(id:string,body:JsonObject,key:string):Promise<{found:false}|{found:true;result:unknown}>{
        const query=new URLSearchParams({request_id:key,expected_attempt:String(body.expectedAttempt),status:String(body.status),reason:String(body.reason)});
        return this.request(this.origin,'/admin/v1/product/creators/'+encodeURIComponent(id)+'/receipt?'+query);
    }
}
