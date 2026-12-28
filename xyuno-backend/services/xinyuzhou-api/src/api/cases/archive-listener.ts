import express from 'express';
import { createServer } from 'node:http';
import { caseDomains, type CaseArchiveEvent } from '../../shared/case-archive.js';
import { accessLog } from '../middleware/access-log.js';
import { internalTokenAuth } from '../middleware/internal-token-auth.js';
import { BusinessError, requireValue } from '../errors.js';
import { asHttpFailure } from '../failures.js';
import { directAuthorization } from '../direct-authorization.js';
import { sendEnvelope, sendEnvelopeFailure } from '../internal-envelope.js';

function validate(input:unknown): asserts input is CaseArchiveEvent {
    const v=input as Record<string,unknown>|null;
    requireValue(v && typeof v==='object' && !Array.isArray(v) && caseDomains.includes(v.domain as CaseArchiveEvent['domain']),
        'invalid_case_event','案卷事件类型无效。');
    for(const field of ['event_id','case_id','attempt_id','tenant_id','account_id','status'])
        requireValue(typeof v[field]==='string' && v[field].length>0 && v[field].length<=512 && !v[field].includes('\0'),
            'invalid_case_event','案卷事件标识无效。');
    requireValue(typeof v.version==='string' && /^(0|[1-9]\d{0,18})$/.test(v.version) && BigInt(v.version)<=9223372036854775807n,
        'invalid_case_event','案卷事件版本无效。');
    for(const key of ['submitted_at','recorded_at'])
        requireValue(typeof v[key]==='string' && Number.isFinite(Date.parse(v[key])),'invalid_case_event','案卷时间无效。');
    for(const key of ['evidence','outcome']) requireValue(v[key] && typeof v[key]==='object' && !Array.isArray(v[key]),
        'invalid_case_event','案卷材料无效。');
}
// Set only by the local receiving communication node after mTLS verification; the node
// discards any copy sent by the caller. Absent when a Client connects directly on loopback.
export const peerNodeHeader='x-xyuno-peer-node';
export function peerNode(value:string|undefined) {
    requireValue(value===undefined || /^[A-Za-z0-9_.:-]{1,160}$/.test(value),'invalid_peer_node','通信节点身份无效。');
    return value;
}
const caseEventPath=/^\/internal\/v1\/case-events\/?$/;
/** The listener's routing is case-sensitive and ignores one trailing slash (Q13/D3, T13-9); the unconfirmed-event wording follows the same rule. */
export const internalListenerErrors:express.ErrorRequestHandler=(error,req,res,_next)=>{
    const e=asHttpFailure(error);
    if(e instanceof BusinessError) {
        // Q4: retry hints follow the project convention (details.retry_after, positive whole seconds); a 503 without one asks for 5 seconds.
        const retryAfter=e.details.retry_after;
        if(typeof retryAfter==='number' && Number.isSafeInteger(retryAfter) && retryAfter>0) res.setHeader('Retry-After',String(retryAfter));
        else if(e.status===503) res.setHeader('Retry-After','5');
        sendEnvelopeFailure(res,e.status,e.code,e.message,e.details);
    }
    else if(error.type==='entity.too.large' || error.type==='entity.parse.failed')
        sendEnvelopeFailure(res,error.status,'invalid_request','请求内容无效。');
    // Q4: only the case-event route reports an unconfirmed event; routes attached to the same listener use the generic wording.
    else if(caseEventPath.test(req.path)) sendEnvelopeFailure(res,500,'internal_error','案卷事件尚未确认。');
    else sendEnvelopeFailure(res,500,'internal_error','操作未完成，请稍后重试。');
};
export function caseListener(token:string,receive:(event:CaseArchiveEvent,peerNode?:string)=>Promise<void>,attach?:(app:express.Express)=>void) {
    if(Buffer.byteLength(token)<32) throw Error('Case archive token must contain at least 32 bytes');
    const app=express();
    app.disable('x-powered-by'); app.disable('etag');
    // Q13/D3 (T13-9): same routing rule as the admin listener and the router: case-sensitive, one trailing slash tolerated.
    app.enable('case sensitive routing');
    app.use(accessLog('business-admin'));
    app.use(internalTokenAuth(token));
    // Echo the source already verified by the receiving communication node. Direct loopback stays local.
    app.use((req,res,next)=>{ res.set('X-Xyuno-Verified-Peer-Node',peerNode(req.get(peerNodeHeader))??'local'); next(); });
    app.post('/internal/v1/communication-check', (_req,res)=>sendEnvelope(res.set('Cache-Control','no-store'),{service:'business-admin',protocol:'mtls-proxy-v1'}));
    // Local test switch only; a no-op unless XYUNO_DIRECT_API_AUTHORIZATION is set (see direct-authorization.ts).
    app.use(directAuthorization('client-to-business'));
    app.post('/internal/v1/case-events',express.json({limit:'32mb'}),async(req,res)=>{
        const node=peerNode(req.get(peerNodeHeader));
        validate(req.body); await receive(req.body,node); sendEnvelope(res,{event_id:req.body.event_id});
    });
    attach?.(app);
    app.use((_req,res)=>{ sendEnvelopeFailure(res,404,'not_found','接口不存在。'); });
    app.use(internalListenerErrors);
    return createServer(app);
}
