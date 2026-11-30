import express from 'express';
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { caseDomains, type CaseArchiveEvent } from '../../shared/case-archive.js';
import { accessLog } from '../middleware/access-log.js';
import { BusinessError, requireValue } from '../errors.js';
import { asHttpFailure } from '../failures.js';
import { directAuthorization } from '../direct-authorization.js';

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
export function caseListener(token:string,receive:(event:CaseArchiveEvent,peerNode?:string)=>Promise<void>,attach?:(app:express.Express)=>void) {
    if(Buffer.byteLength(token)<32) throw Error('Case archive token must contain at least 32 bytes');
    const expected=Buffer.from('Bearer '+token), app=express();
    app.disable('x-powered-by'); app.disable('etag'); app.use(accessLog('business-admin'));
    app.use((req,res,next)=>{
        const actual=Buffer.from(req.get('authorization')||'');
        if(actual.length!==expected.length || !timingSafeEqual(actual,expected)) {
            res.status(401).json({code:'unauthorized',data:null,message:'内部服务身份无效。'}); return;
        }
        next();
    });
    // Echo the source already verified by the receiving communication node. Direct loopback stays local.
    app.use((req,res,next)=>{ res.set('X-Xyuno-Verified-Peer-Node',peerNode(req.get(peerNodeHeader))??'local'); next(); });
    app.post('/internal/v1/communication-check', (_req,res)=>res.set('Cache-Control','no-store').json({code:'ok',data:{service:'business-admin',protocol:'mtls-proxy-v1'},message:'成功'}));
    // Local test switch only; a no-op unless XYUNO_DIRECT_API_AUTHORIZATION is set (see direct-authorization.ts).
    app.use(directAuthorization('client-to-business'));
    app.post('/internal/v1/case-events',express.json({limit:'32mb'}),async(req,res)=>{
        const node=peerNode(req.get(peerNodeHeader));
        validate(req.body); await receive(req.body,node); res.json({code:'ok',data:{event_id:req.body.event_id},message:'成功'});
    });
    attach?.(app);
    app.use((_req,res)=>{ res.status(404).json({code:'not_found',data:null,message:'接口不存在。'}); });
    const errors:express.ErrorRequestHandler=(error,_req,res,_next)=>{
        const e=asHttpFailure(error);
        if(e instanceof BusinessError) res.status(e.status).json({code:e.code,data:null,message:e.message});
        else if(error.type==='entity.too.large' || error.type==='entity.parse.failed')
            res.status(error.status).json({code:'invalid_request',data:null,message:'请求内容无效。'});
        else res.status(500).json({code:'internal_error',data:null,message:'案卷事件尚未确认。'});
    };
    app.use(errors);
    return createServer(app);
}
