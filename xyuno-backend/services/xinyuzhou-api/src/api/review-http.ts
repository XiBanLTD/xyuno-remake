import { restrictedSupportPath } from './auth/support-path.js';
import express from 'express';
import { directAuthorization } from './direct-authorization.js';
import { sendEnvelope, sendEnvelopeFailure } from './internal-envelope.js';
import { accountCreditGrantPermission, type CreditOrder } from '../business/product/account-credit-grant.js';
import { createServer } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { accessLog } from './middleware/access-log.js';
import { failureDiagnostic } from './middleware/failure-diagnostic.js';
import { BusinessError } from './errors.js';
import { asHttpFailure } from './failures.js';
import { ownsHttpPath } from './route-policy.js';
import type { AdminRequest } from './router.js';

export async function readRestrictedSupportEvents(peer:AdminPeer|undefined,token:string,after:number|null):Promise<unknown> {
    if(!peer)throw new BusinessError(503,'admin_peer_required','客服事件源未配置。');
    const url=new URL('/internal/v1/support-events',peer.origin);
    if(after!==null)url.searchParams.set('after_seq',String(after));
    const response=await fetch(url,{headers:{Authorization:'Bearer '+peer.token,'X-Support-Operator-Token':token},redirect:'error',signal:AbortSignal.timeout(peer.timeoutMs??10000)});
    const body=await response.json() as {data:unknown;code:string;message:string};
    if(!response.ok)throw new BusinessError(response.status,body.code,body.message);
    return body.data;
}
const publicPrefix = '/admin/v1';
const reviewPrefix = publicPrefix + '/product/reviews';
const internalReviews = '/internal/v1/publication-reviews';
const internalOperations = '/internal/v1/business-admin';
const registrationPath = /^\/admin\/v1\/product\/registration-invites(?:\/|$)/;

export function reviewRoute(method: string, path: string): boolean {
    const match = /^\/admin\/v1\/product\/reviews(?:\/[a-zA-Z0-9_-]+(\/decision)?)?\/?$/.exec(path);
    return !!match && (match[1] ? method === 'POST' || method === 'PATCH' : method === 'GET');
}

export interface AdminPeer { origin: string; token: string; timeoutMs?: number }
export type ReviewPeer = AdminPeer;

type Actor = AdminRequest['actor'] & { permissions?: unknown; capabilities?: unknown };

// Forward only grants enforced by Client actions.
function delegatedGrants(value:unknown):string[]|undefined {
    if(!Array.isArray(value)) return;
    const grants=['product.push_weight.write','product.account.suspend','product.account.sk.manage', accountCreditGrantPermission].filter(grant=>value.includes(grant));
    return grants.length?grants:undefined;
}
function delegate(actor: Actor, path: string) {
    return {
        id: actor.id, role: actor.role, tenant_id: actor.tenant_id,
        access:actor.access==='review_tickets'?'review_tickets':undefined, permissions: delegatedGrants(actor.permissions), capabilities: delegatedGrants(actor.capabilities),
        registration_app_id: registrationPath.test(path) ? actor.registration_app_id : undefined,
    };
}

function externalPath(internal: string, method: string): string {
    // Q13/D3 (T13-11): an empty segment is never part of an internal path; only one trailing slash is tolerated.
    if (internal.includes('//')) throw new BusinessError(404, 'not_found', '接口不存在。');
    if (internal === internalReviews || internal.startsWith(internalReviews + '/')) {
        const path = reviewPrefix + internal.slice(internalReviews.length);
        if (reviewRoute(method, path)) return path;
    } else if (internal.startsWith(internalOperations + '/')) {
        const path = publicPrefix + internal.slice(internalOperations.length);
        if (ownsHttpPath('business-admin', path)) return path;
    }
    throw new BusinessError(404, 'not_found', '接口不存在。');
}

export function delegatedActor(encoded: string | undefined, path: string): Actor {
    let actor;
    try { actor = JSON.parse(Buffer.from(encoded ?? '', 'base64url').toString()); } catch { /* invalid principal */ }
    if (!actor || typeof actor.id !== 'string' || !actor.id || !['superadmin','dealer','admin'].includes(actor.role) ||
        (actor.role === 'superadmin' ? actor.tenant_id !== null : typeof actor.tenant_id !== 'string' || !actor.tenant_id))
        throw new BusinessError(403, 'invalid_principal', '内部委托身份无效。');
    if (registrationPath.test(path) && actor.role !== 'superadmin' &&
        (typeof actor.registration_app_id !== 'string' || !actor.registration_app_id))
        throw new BusinessError(403, 'permission_denied', '缺少注册应用管理授权。');
    if(actor.access==='review_tickets' && !restrictedSupportPath('GET',path) && !restrictedSupportPath('POST',path))throw new BusinessError(403,'permission_denied','此运营身份仅可处理作品审核和客服工单。');
    return delegate(actor, path);
}

export const caseDecisionPath = /^\/admin\/v1\/product\/(?:(?:reviews|creators|participations|withdrawals|tickets)\/[^/]+\/decision|reports\/[^/]+\/resolve|payment-reviews\/[^/]+\/conclusion|notice-batches\/[^/]+\/decision|creator-adjustments\/[^/]+\/decision)\/?$/;

const creditPrefix = '/internal/v1/credit-grant-orders/';
type CreditMode = 'execute'|'receipt';
function creditSignature(secret:string, path:string, principal:string, body:unknown) {
    return createHmac('sha256',secret).update(JSON.stringify(['xyuno:business-credit-order:v1','POST',path,principal,body])).digest('hex');
}
export async function forwardCreditOrder(peer:AdminPeer|undefined,caseArchiveToken:string|undefined,actor:Actor,
    order:CreditOrder,mode:CreditMode,parentRequestId?:string) {
    if(!peer || !caseArchiveToken || Buffer.byteLength(caseArchiveToken)<32 || peer.token===caseArchiveToken)
        throw new BusinessError(503,'case_archive_required','积分审核服务尚未配置。');
    const path=creditPrefix+mode;
    const principal=Buffer.from(JSON.stringify(delegate(actor,path))).toString('base64url');
    const reply = await sendAdmin(peer,{actor,path,method:'POST',url:new URL(path,peer.origin),body:order,requestId:undefined,parentRequestId},
        new URL(path,peer.origin),false,principal,creditSignature(caseArchiveToken,path,principal,order));
    if (mode === 'receipt' && reply?.found === false) return reply;
    const receipt = mode === 'receipt' && reply?.found === true ? reply.result : mode === 'execute' ? reply : undefined;
    if (!receipt || !Number.isSafeInteger(receipt.entry_id) || receipt.entry_id <= 0 ||
        !Object.entries(order).every(([field,value]) => receipt[field] === value))
        throw new BusinessError(502,'invalid_credit_receipt','积分入账回执与审批工单不一致，结果待核实。');
    return reply;
}
const riskSuspensionPath=/^\/admin\/v1\/product\/accounts\/[^/]+\/?$/;
function hasRiskSource(body:unknown):body is Record<string,unknown> {return !!body&&typeof body==='object'&&Object.hasOwn(body,'risk_source');}
function riskSuspensionSignature(secret:string,method:string,path:string,principal:string,key:string,body:unknown){
 return createHmac('sha256',secret).update(JSON.stringify(['xyuno:business-risk-suspension:v1',method,path,principal,key,body])).digest('hex');
}
export async function forwardRiskSuspension(peer:AdminPeer|undefined,secret:string|undefined,input:AdminRequest){
 if(!peer||!secret||Buffer.byteLength(secret)<32||secret===peer.token)throw new BusinessError(503,'risk_source_unavailable','风险来源关联尚未配置。');
 if(input.actor.role!=='superadmin'||input.method!=='PATCH'||!riskSuspensionPath.test(input.path)||!hasRiskSource(input.body)||input.body.status!=='suspended'||input.body.expected_status!=='active'||typeof input.requestId!=='string'||!input.requestId)
  throw new BusinessError(403,'risk_source_invalid','风险来源关联请求无效。');
 const principal=Buffer.from(JSON.stringify(delegate(input.actor,input.path))).toString('base64url');
 const target=new URL(internalOperations+input.path.slice(publicPrefix.length),peer.origin);target.search=input.url.search;
 return sendAdmin(peer,input,target,false,principal,undefined,riskSuspensionSignature(secret,input.method,input.path,principal,input.requestId,input.body));
}
export async function forwardAdmin(peer: AdminPeer | undefined, input: AdminRequest) {
    const { actor, method, path, url } = input;
    if (!ownsHttpPath('business-admin', path)) throw new BusinessError(404, 'not_found', '接口不存在。');
    const review = reviewRoute(method, path);
    if (!peer) throw new BusinessError(503, review ? 'review_service_unavailable' : 'admin_service_unavailable', '运营服务尚未配置。');
    const target = new URL(review ? internalReviews + path.slice(reviewPrefix.length) : internalOperations + path.slice(publicPrefix.length), peer.origin);
    target.search = url.search;
    return sendAdmin(peer,input,target,review,Buffer.from(JSON.stringify(delegate(actor,path))).toString('base64url'));
}
async function sendAdmin(peer:AdminPeer,input:AdminRequest,target:URL,review:boolean,principal:string,creditProof?:string,riskProof?:string) {
    const {method,body,requestId}=input;
    let response: Response;
    let payload: string;
    try {
        response = await fetch(target, {
            method, redirect: 'error', signal: AbortSignal.timeout(peer.timeoutMs ?? 5000),
            headers: {
                Authorization: 'Bearer ' + peer.token, 'X-Review-Actor': principal,
                ...(creditProof ? {'X-Credit-Order-Proof':creditProof} : {}),
                ...(riskProof ? {'X-Risk-Suspension-Proof':riskProof} : {}),
                ...(input.replayOnly ? {'X-Case-Replay-Only':'1'} : {}),
                ...(input.expectedCaseAttempt ? {'X-Case-Attempt':input.expectedCaseAttempt} : {}), 'Content-Type': 'application/json',
                ...(input.parentRequestId ? {'X-Parent-Request-Id': input.parentRequestId} : {}),
                ...(typeof requestId === 'string' ? {'Idempotency-Key': requestId} : {}),
            },
            body: method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(body),
        });
        payload = await response.text();
    } catch {
        throw new BusinessError(504, review ? 'review_result_unknown' : 'admin_result_unknown', '服务响应未确认，请使用原请求重试。');
    }
    const details: Record<string, number | string[]> = {};
    for (const [header, key] of [['Retry-After','retry_after'],['X-Current-Revision','revision']]) {
        const value = response.headers.get(header);
        if (value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))) details[key] = Number(value);
    }
    // Q13/D3: keep the upstream Allow header so the forwarded 405 still tells the caller which methods are permitted.
    const allow = response.headers.get('Allow')?.split(',').map(item => item.trim()).filter(item => /^[A-Z]+$/.test(item));
    if (allow?.length) details.allow = allow;
    if (method === 'HEAD') {
        if (!response.ok) throw new BusinessError(response.status, response.status === 405 ? 'method_not_allowed' : 'request_failed', response.status === 405 ? '此接口不支持 HEAD 请求。' : '请求失败。', details);
        return null;
    }
    let result;
    try { result = JSON.parse(payload); } catch { /* malformed upstream response */ }
    if (!result || typeof result.code !== 'string' || typeof result.message !== 'string' || !('data' in result) ||
        (response.ok ? result.code !== 'ok' : result.data !== null))
        throw new BusinessError(502, review ? 'invalid_review_response' : 'invalid_admin_response', '运营服务响应异常。');
    if (!response.ok) throw new BusinessError(response.status, result.code, result.message, details);
    return result.data;
}

export async function lookupAdminReplay(peer: AdminPeer|undefined,input: AdminRequest): Promise<{found:false}|{found:true;result:unknown}> {
    const result = await forwardAdmin(peer,{...input,replayOnly:true});
    if (!result || typeof result.found !== 'boolean' || (result.found && !('result' in result)))
        throw new BusinessError(502,'invalid_admin_response','无法确认原审批结果。');
    return result;
}

export function adminListener(token: string, handle: (input: AdminRequest) => Promise<unknown>,
    archiveEnabled = false, attach?: (app: express.Express) => void, generationIngress?: (app:express.Express)=>void, creditOrderSecret?:string, restrictedSupportRead?:(token:string,after:number|null)=>Promise<unknown>, releasePrice?:(model:string,reference:string|null)=>Promise<unknown>) {
    if (Buffer.byteLength(token) < 32) throw Error('Internal service token must contain at least 32 bytes');
    const expected = Buffer.from('Bearer ' + token);
    const app = express();
    app.disable('x-powered-by');
    app.disable('etag');
    // Q13/D3 (T13-9): Express routes match case-sensitively, like the router and the hand-written prefixes below; one trailing slash is still tolerated.
    app.enable('case sensitive routing');
    app.use(accessLog('client'));
    generationIngress?.(app);
    app.use((req, res, next) => {
        const actual = Buffer.from(req.headers.authorization ?? '');
        if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
            sendEnvelopeFailure(res,401,'unauthorized','内部服务身份无效。'); return;
        }
        const parent = req.get('X-Parent-Request-Id');
        if (parent && /^[0-9a-f-]{36}$/i.test(parent)) res.locals.parentRequestId = parent;
        next();
    });
    app.post('/internal/v1/communication-check', (_req,res)=>sendEnvelope(res.set('Cache-Control','no-store'),{service:'client',protocol:'mtls-proxy-v1'}));
    // Local test switch only; a no-op unless XYUNO_DIRECT_API_AUTHORIZATION is set (see direct-authorization.ts).
    app.use(directAuthorization('business-to-client'));
    app.use(express.json({limit:'15mb',strict:false}));
    attach?.(app);
    app.use(async (req, res) => {
        try {
            const url = new URL(req.url, 'http://internal');
            if(req.method==='GET' && url.pathname.startsWith('/internal/v1/model-prices/') && releasePrice){
                // Q13/D3 (T13-9): one trailing slash is dropped before the model name is taken, and an empty name is a 404.
                const name=(url.pathname.endsWith('/')?url.pathname.slice(0,-1):url.pathname).slice('/internal/v1/model-prices/'.length);
                if(!name)throw new BusinessError(404,'not_found','接口不存在。');
                let model:string;
                try{model=decodeURIComponent(name);}catch{throw new BusinessError(400,'invalid_model','模型编号编码无效。');}
                const data=await releasePrice(model,url.searchParams.get('pricing_ref'));
                sendEnvelope(res.set('Cache-Control','no-store'),data);return;
            }
            if(req.method==='GET' && url.pathname==='/internal/v1/support-events' && restrictedSupportRead){
                const after=url.searchParams.has('after_seq')?Number(url.searchParams.get('after_seq')):null;
                const data=await restrictedSupportRead(req.get('X-Support-Operator-Token')??'',after);
                sendEnvelope(res,data);return;
            }
            let path:string;
            if(url.pathname===creditPrefix+'execute' || url.pathname===creditPrefix+'receipt') {
                if(req.method!=='POST' || !creditOrderSecret || creditOrderSecret===token || Buffer.byteLength(creditOrderSecret)<32)
                    throw new BusinessError(403,'credit_approval_required','需要独立的工单审批授权。');
                const proof=req.get('X-Credit-Order-Proof') || '';
                const expected=creditSignature(creditOrderSecret,url.pathname,req.get('X-Review-Actor')||'',req.body);
                if(!/^[a-f0-9]{64}$/.test(proof) || !timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(proof,'hex')))
                    throw new BusinessError(403,'credit_approval_required','工单审批授权无效。');
                path=url.pathname;
            } else path=externalPath(url.pathname, req.method);
            if (/^\/admin\/v1\/product\/(?:accounts\/[^/]+\/sk|cdk)\/?$/.test(path)) res.setHeader('Cache-Control','private, no-store');
            url.pathname = path;
            const actor:Actor&{riskSourceVerified?:boolean} = delegatedActor(req.get('X-Review-Actor'), path);
            if(hasRiskSource(req.body)){
                if(actor.role!=='superadmin'||req.method!=='PATCH'||!riskSuspensionPath.test(path)||req.body.status!=='suspended'||req.body.expected_status!=='active'||!req.get('Idempotency-Key')||!creditOrderSecret||creditOrderSecret===token||Buffer.byteLength(creditOrderSecret)<32)
                    throw new BusinessError(403,'risk_source_invalid','风险来源关联授权无效。');
                const proof=req.get('X-Risk-Suspension-Proof')??'';
                const expected=riskSuspensionSignature(creditOrderSecret,req.method,path,req.get('X-Review-Actor')??'',req.get('Idempotency-Key')!,req.body);
                if(!/^[a-f0-9]{64}$/.test(proof)||!timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(proof,'hex')))
                    throw new BusinessError(403,'risk_source_invalid','风险来源关联授权无效。');
                actor.riskSourceVerified=true;
            }
            if(actor.access==='review_tickets' && !restrictedSupportPath(req.method,path))throw new BusinessError(403,'permission_denied','此运营身份仅可处理作品审核和客服工单。');
            const replayOnly = req.get('X-Case-Replay-Only')==='1';
            const expectedCaseAttempt = req.get('X-Case-Attempt');
            const decision = caseDecisionPath.test(path) && ['POST','PATCH'].includes(req.method);
            if ((replayOnly || expectedCaseAttempt) && !decision)
                throw new BusinessError(400,'invalid_case_command','案卷命令无效。');
            if (archiveEnabled && decision && !replayOnly && !expectedCaseAttempt)
                throw new BusinessError(409,'case_intent_required','该审核须由业务案卷发起。');
            if (expectedCaseAttempt && !path.startsWith('/admin/v1/product/creators/') && !path.startsWith('/admin/v1/product/tickets/') &&
                expectedCaseAttempt!==path.replace(/\/$/,'').split('/').at(-2))
                throw new BusinessError(409,'case_superseded','审批的案卷与执行对象不一致。');
            const data = await handle({
                replayOnly, expectedCaseAttempt,
                actor, method: req.method, path, url, body: req.method === 'GET' || req.method === 'HEAD' ? {} : req.body,
                requestId: req.get('Idempotency-Key'),
            });
            if (data === undefined) throw new BusinessError(404,'not_found','运营接口不存在。');
            sendEnvelope(res,data);
        } catch (thrown) {
            // Q3: a rule error raised by the business layer keeps its category instead of becoming a generic 500.
            const error = asHttpFailure(thrown);
            const failure = error instanceof BusinessError ? error : new BusinessError(500,'internal_error','操作未完成，请稍后重试。');
            if (failure.status >= 500) res.locals.failureDiagnostic = failureDiagnostic(error);
            const details = failure.extra ?? failure.details;
            if (Number.isSafeInteger(details.retry_after)) res.setHeader('Retry-After',String(details.retry_after));
            if (Number.isSafeInteger(details.revision)) res.setHeader('X-Current-Revision',String(details.revision));
            sendEnvelopeFailure(res,failure.status,failure.code,failure.message,details);
        }
    });
    const parseError: express.ErrorRequestHandler = (error, _req, res, _next) => {
        // Q13/D3: the codes the public entry uses for the same failures: invalid_json (400) and request_too_large (413).
        if (error.status === 413) sendEnvelopeFailure(res,413,'request_too_large','请求内容超过大小限制。');
        else sendEnvelopeFailure(res,400,'invalid_json','请求内容无效。');
    };
    app.use(parseError);
    return createServer(app);
}

export { forwardAdmin as forwardReview, adminListener as reviewListener };
