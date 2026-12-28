import type { Express } from 'express';
import { caseDomains, type CaseDomain } from '../../shared/case-archive.js';
import { delegatedActor, type AdminPeer } from '../review-http.js';
import { BusinessError, requireValue } from '../errors.js';
import { asHttpFailure } from '../failures.js';
import { sendEnvelope, sendEnvelopeFailure } from '../internal-envelope.js';
import type { EnrichCases, LiveCaseFields, SearchCaseAccounts } from '../../business/ports/case-archive.js';
import type { CaseEnrichment } from '../../business/cases/enrichment.js';
const path='/internal/v1/case-display';
const maxAccountMatches=1000;
export function registerCaseEnrichment(app:Express,ready:Promise<void>,service:CaseEnrichment) {
    app.post(path,async(req,res)=>{
        try {
            const actor=delegatedActor(req.get('X-Review-Actor'),path);
            const body=req.body as {domain:CaseDomain;ids?:string[];previews?:boolean;media_owner?:string;account_name_contains?:string;limit?:number};
            const tenant=actor.role==='superadmin'?null:actor.tenant_id!;
            if(body && body.account_name_contains!==undefined) {
                // Keyword search: which accounts' current names contain the text. It never reads or changes case material.
                requireValue(body.domain==='review' && body.ids===undefined && body.previews===undefined && body.media_owner===undefined &&
                    actor.id!=='system:frozen-review' && typeof body.account_name_contains==='string' && body.account_name_contains.length>0 &&
                    body.account_name_contains.length<=200 && !body.account_name_contains.includes('\0') &&
                    Number.isInteger(body.limit) && body.limit!>0 && body.limit!<=maxAccountMatches,'invalid_request','案卷账号搜索无效。');
                await ready;
                return sendEnvelope(res,await service.searchAccounts(body.domain,body.account_name_contains,tenant,body.limit!));
            }
            requireValue(body && (body.previews===undefined || typeof body.previews==='boolean') && body.account_name_contains===undefined && caseDomains.includes(body.domain) &&
                Array.isArray(body.ids) && body.ids.length>0 &&
                body.ids.length<=101 && body.ids.every(id=>typeof id==='string' && id.length<=512 && id.length>0 && !id.includes('\0')),
                'invalid_request','案卷查询无效。');
            if (actor.id==='system:frozen-review')
                requireValue(actor.role==='admin' && body.domain==='review' && typeof body.media_owner==='string' &&
                  !!body.media_owner && body.media_owner.length<=160 && !body.media_owner.includes('\0'),'invalid_request','素材授权范围无效。');
            else requireValue(body.media_owner===undefined,'invalid_request','素材授权委托无效。');
            await ready;
            const items=await service.load(body.domain,body.ids,tenant,body.previews,body.media_owner);
            sendEnvelope(res,items);
        } catch(thrown) {
            // Q3: a rule error raised by the business layer keeps its category instead of becoming a generic 500.
            const error=asHttpFailure(thrown);
            const fail=error instanceof BusinessError?error:new BusinessError(500,'internal_error','案卷关联数据读取失败。');
            sendEnvelopeFailure(res,fail.status,fail.code,fail.message,fail.details);
        }
    });
}
async function callCaseDisplay(peer:AdminPeer|undefined,actor:{id:string;role:string;tenant_id?:string|null},payload:unknown):Promise<unknown> {
    if(!peer) throw new BusinessError(503,'admin_service_unavailable','运营服务尚未配置。');
    let result, status;
    try {
        const res=await fetch(new URL(path,peer.origin),{method:'POST',redirect:'error',signal:AbortSignal.timeout(peer.timeoutMs??5000),
            headers:{authorization:'Bearer '+peer.token,'content-type':'application/json',
                'X-Review-Actor':Buffer.from(JSON.stringify({id:actor.id,role:actor.role,tenant_id:actor.tenant_id})).toString('base64url')},
            body:JSON.stringify(payload)});
        status=res.status; result=await res.json();
    } catch { throw new BusinessError(503,'admin_service_unavailable','案卷关联数据暂时不可用。'); }
    if(status!==200) throw new BusinessError(status,result.code??'admin_service_unavailable',result.message??'案卷关联数据暂时不可用。');
    if(result.code!=='ok') throw new BusinessError(502,'invalid_admin_response','案卷关联数据响应异常。');
    return result.data;
}
export function caseEnrichmentPeer(peer:AdminPeer|undefined):EnrichCases {
    return async (actor,domain,ids,previews,media_owner)=>{
        const data=await callCaseDisplay(peer,actor,{domain,ids,previews,media_owner});
        if(!Array.isArray(data)) throw new BusinessError(502,'invalid_admin_response','案卷关联数据响应异常。');
        return data as LiveCaseFields[];
    };
}
export function caseAccountSearchPeer(peer:AdminPeer|undefined):SearchCaseAccounts {
    return async (actor,domain,text,limit)=>{
        const data=await callCaseDisplay(peer,actor,{domain,account_name_contains:text,limit}) as {account_ids?:unknown;truncated?:unknown}|null;
        if(!data || !Array.isArray(data.account_ids) || data.account_ids.length>limit || !data.account_ids.every(id=>typeof id==='string') || typeof data.truncated!=='boolean')
            throw new BusinessError(502,'invalid_admin_response','案卷关联数据响应异常。');
        return {ids:data.account_ids as string[],truncated:data.truncated};
    };
}
