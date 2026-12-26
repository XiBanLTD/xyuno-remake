import type { Express } from 'express';
import { caseDomains, type CaseDomain } from '../../shared/case-archive.js';
import { delegatedActor, type AdminPeer } from '../review-http.js';
import { BusinessError, requireValue } from '../errors.js';
import { sendEnvelope, sendEnvelopeFailure } from '../internal-envelope.js';
import type { EnrichCases, LiveCaseFields } from '../../business/ports/case-archive.js';
import type { CaseEnrichment } from '../../business/cases/enrichment.js';
const path='/internal/v1/case-display';
export function registerCaseEnrichment(app:Express,ready:Promise<void>,service:CaseEnrichment) {
    app.post(path,async(req,res)=>{
        try {
            const actor=delegatedActor(req.get('X-Review-Actor'),path);
            const body=req.body as {domain:CaseDomain;ids:string[];previews?:boolean;media_owner?:string};
            requireValue(body && (body.previews===undefined || typeof body.previews==='boolean') && caseDomains.includes(body.domain) && Array.isArray(body.ids) && body.ids.length>0 &&
                body.ids.length<=101 && body.ids.every(id=>typeof id==='string' && id.length<=512 && id.length>0 && !id.includes('\0')),
                'invalid_request','案卷查询无效。');
            if (actor.id==='system:frozen-review')
                requireValue(actor.role==='admin' && body.domain==='review' && typeof body.media_owner==='string' &&
                  !!body.media_owner && body.media_owner.length<=160 && !body.media_owner.includes('\0'),'invalid_request','素材授权范围无效。');
            else requireValue(body.media_owner===undefined,'invalid_request','素材授权委托无效。');
            await ready;
            const items=await service.load(body.domain,body.ids,actor.role==='superadmin'?null:actor.tenant_id!,body.previews,body.media_owner);
            sendEnvelope(res,items);
        } catch(error) {
            const fail=error instanceof BusinessError?error:new BusinessError(500,'internal_error','案卷关联数据读取失败。');
            sendEnvelopeFailure(res,fail.status,fail.code,fail.message);
        }
    });
}
export function caseEnrichmentPeer(peer:AdminPeer|undefined):EnrichCases {
    return async (actor,domain,ids,previews,media_owner)=>{
        if(!peer) throw new BusinessError(503,'admin_service_unavailable','运营服务尚未配置。');
        let result, status;
        try {
            const res=await fetch(new URL(path,peer.origin),{method:'POST',redirect:'error',signal:AbortSignal.timeout(peer.timeoutMs??5000),
                headers:{authorization:'Bearer '+peer.token,'content-type':'application/json',
                    'X-Review-Actor':Buffer.from(JSON.stringify({id:actor.id,role:actor.role,tenant_id:actor.tenant_id})).toString('base64url')},
                body:JSON.stringify({domain,ids,previews,media_owner})});
            status=res.status; result=await res.json();
        } catch { throw new BusinessError(503,'admin_service_unavailable','案卷关联数据暂时不可用。'); }
        if(status!==200) throw new BusinessError(status,result.code??'admin_service_unavailable',result.message??'案卷关联数据暂时不可用。');
        if(result.code!=='ok'||!Array.isArray(result.data)) throw new BusinessError(502,'invalid_admin_response','案卷关联数据响应异常。');
        return result.data as LiveCaseFields[];
    };
}
