import type {GenerationArchiveReader,GenerationArchiveResult} from '../../business/ports/generation-reviews.js';
import {generationCaseResultsPath} from '../../shared/generation-case-results.js';
import type {CasePeer} from './http.js';

interface CaseResult {
    domain?:string;
    case_id?:string;
    attempt_id?:string;
    result_confirmed?:boolean;
    work_order?:{state?:string;conclusion?:string|null}|null;
}
interface CaseReply {
    code?:string;
    data?:CaseResult;
}

function validatedResult(id:string,data:CaseResult):GenerationArchiveResult|undefined {
    if(data?.domain!=='review'||data.case_id!==id||data.attempt_id!==id) return;
    const order=data.work_order;
    if(order===null || order?.conclusion===null) return {decision:null,execution:'not_started'};
    if(order?.conclusion!=='approved' && order?.conclusion!=='rejected') return;
    const state=order.state;
    if(state!=='executing' && state!=='unknown' && state!=='failed' && state!=='superseded' &&
        !(state==='completed' && data.result_confirmed===true)) return;
    return {decision:{status:order.conclusion},
        execution:state==='completed'?'applied':state==='superseded'?'unknown':state};
}

async function legacyQuery(peer:CasePeer,tenant:string,ids:string[],deadline:AbortSignal) {
    const results=new Map<string,GenerationArchiveResult|null>();
    const remaining=ids.values();
    await Promise.all(Array.from({length:Math.min(8,ids.length)},async()=>{
        for(const id of remaining) {
            if(deadline.aborted) break;
            const url=new URL('/internal/v1/case-results/review/'+id,peer.origin);
            url.searchParams.set('attempt_id',id);
            url.searchParams.set('tenant_id',tenant);
            try {
                const response=await fetch(url,{headers:{Authorization:'Bearer '+peer.token},redirect:'error',signal:deadline});
                const reply=await response.json() as CaseReply;
                if(response.status===404 && reply.code==='case_not_found') results.set(id,null);
                else if(response.ok && reply.code==='ok' && reply.data) {
                    const result=validatedResult(id,reply.data);
                    if(result) results.set(id,result);
                }
            } catch {
                // Leave only the affected IDs unconfirmed.
            }
        }
    }));
    return results;
}

export function generationArchiveReader(peer:CasePeer):GenerationArchiveReader {
    return async (tenant,ids)=>{
        const results=new Map<string,GenerationArchiveResult|null>();
        const deadline=AbortSignal.timeout(peer.timeoutMs??5000);
        try {
            const response=await fetch(new URL(generationCaseResultsPath,peer.origin),{
                method:'POST',headers:{Authorization:'Bearer '+peer.token,'Content-Type':'application/json'},
                body:JSON.stringify({tenant_id:tenant,ids}),redirect:'error',signal:deadline,
            });
            if(response.status===404) {
                const body=await response.text();
                // Old nodes return an empty 404. Old Business listeners return their generic missing-route envelope.
                const missing=body && response.headers.get('content-type')?.startsWith('application/json')
                    ? JSON.parse(body) as {code?:string;data?:unknown;message?:string}|null : null;
                if(body==='' || (missing?.code==='not_found' && missing.data===null && missing.message==='接口不存在。'))
                    return legacyQuery(peer,tenant,ids,deadline);
                return results;
            }
            if(!response.ok) {
                await response.body?.cancel();
                return results;
            }
            const reply=await response.json() as {code?:string;data?:{tenant_id?:string;items?:unknown[]}}|null;
            if(reply?.code!=='ok'||reply.data?.tenant_id!==tenant||!Array.isArray(reply.data.items)) return results;
            const expected=new Set(ids),seen=new Set<string>(),duplicates=new Set<string>();
            for(const item of reply.data.items) {
                if(!item||typeof item!=='object'||!('id' in item)||typeof item.id!=='string'||!expected.has(item.id)) continue;
                if(seen.has(item.id)) { duplicates.add(item.id); continue; }
                seen.add(item.id);
                if(!('result' in item)) continue;
                if(item.result===null) results.set(item.id,null);
                else if(item.result && typeof item.result==='object') {
                    const result=validatedResult(item.id,item.result);
                    if(result) results.set(item.id,result);
                }
            }
            for(const id of duplicates) results.delete(id);
        } catch {
            // Peer timeout or an invalid envelope leaves the lookup unresolved.
        }
        return results;
    };
}
