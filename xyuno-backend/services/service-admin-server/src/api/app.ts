import type { ModelDelivery } from '../business/model-delivery.js';
import type { ModelCatalogService } from '../business/model-catalog.js';
import type { ServiceConnections } from '../business/service-connections.js';
import { ConnectionError } from '../business/connection-profiles.js';
import type { AdminAuthService } from '../business/admin-auth.js';
import { handleAdminAuth } from './admin-auth.js';
import express from 'express';
import { isIP } from 'node:net';
import type { BootstrapService } from '../business/bootstrap.js';
import type { InspectionService } from '../business/inspection.js';
import { ManagementFailure } from '../business/errors.js';
import type { PublicResponseCleaner, Principal } from '../ports/bootstrap.js';
import { readJsonBody, RequestFailure } from './request-body.js';
import type { DatabaseInspectionService } from '../business/database-inspection.js';
import type { AuditRangeService } from '../business/audit-range.js';
import type { SimulatedResourceReads } from '../business/simulated-resources.js';
import type { AuditService } from '../business/audit.js';
import type { SynchronizationService } from '../business/synchronization/service.js';
import type { OperationsService } from '../business/synchronization/operations.js';
import { UpstreamManagementError } from '../business/synchronization/values.js';
import type { VoicesService } from '../business/voices.js';
import type { RoleImagesService } from '../business/role-images.js';
import type { BusinessVoicesService } from '../business/business-voices.js';
import type { VoicePreviewService } from '../business/voice-preview.js';
import type { VoiceCatalogService } from '../business/voice-catalog.js';
const policy = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const statuses = { unauthorized: 401, forbidden: 403, invalid: 400, not_found: 404, conflict: 409, unavailable: 503, upstream: 502, too_large: 413, unprocessable: 422, busy: 429, unsupported_media: 415, timeout: 504, gone: 410, payment_required: 402 };
// Python urlsplit(origin).netloc preserves case and explicit ports.
function originAuthority(origin: string) {
    const normalized = origin.replace(/^[\x00-\x20]+/, '').replace(/[\t\r\n]/g, '');
    const authority = /^(?:[A-Za-z][A-Za-z0-9+.-]*:)?\/\/([^/?#]*)/.exec(normalized)?.[1] ?? '';
    if (authority.includes('[') || authority.includes(']')) {
        const host = /\[([^\]]+)\]/.exec(authority)?.[1];
        if (!host || !(isIP(host.split('%')[0]!) === 6 || /^v[0-9a-f]+\..+$/i.test(host))) {
            throw new ManagementFailure('invalid', '请求格式不正确。');
        }
    }
    return authority;
}
/** Match parse_qs defaults: discard blanks, retain the first nonempty value. */
export function legacyQuery(url: string): Map<string, string> {
    const values = new Map<string, string>();
    const query = url.includes('?') ? url.slice(url.indexOf('?') + 1).split('#')[0] : '';
    for (const [key, value] of new URLSearchParams(query)) {
        if (value !== '' && !values.has(key))
            values.set(key, value);
    }
    return values;
}
export interface CatalogReads {
    licenses(actor: Principal): Promise<unknown>;
    apps(actor: Principal, sn?: string): Promise<unknown>;
    app(actor: Principal, sn: string, code: string): Promise<unknown>;
}
export interface ManagementReads {
    modelDelivery?: ModelDelivery;
    modelCatalog?: ModelCatalogService;
    serviceConnections?: ServiceConnections;
    adminAuth?: AdminAuthService;
    authTrustedProxies?: readonly string[];
    inspection?: InspectionService;
    catalog?: CatalogReads;
    database?: DatabaseInspectionService;
    audit?: AuditService;
    auditRange?: Pick<AuditRangeService, 'read'>;
    simulatedResources?: SimulatedResourceReads;
    synchronization?: SynchronizationService;
    operations?: OperationsService;
    voices?: VoicesService;
    roleImages?: RoleImagesService;
    businessVoices?: BusinessVoicesService;
    preview?: VoicePreviewService;
    guide?: string;
    voiceCatalog?: VoiceCatalogService;
    applicationAccess?(actor: Principal, appId: string): Promise<unknown>;
    access?: {
        mutate(actor: Principal, input: unknown): Promise<unknown>;
        view?(actor: Principal, page?: Record<'collection' | 'limit' | 'cursor' | 'q' | 'disabled' | 'role' | 'dealer_id' | 'app_id' | 'ids', string | null>): Promise<unknown>;
    };
    registration?: { appId: string; customerSk?(input: Record<string,unknown>):Promise<unknown>; rotate?(appId: string, input: Record<string,unknown>): Promise<unknown>; provision(appId: string, subject: unknown): Promise<unknown> };
    identity?: {
        resolve(input: { api_key?: unknown; key_id?: unknown }): Promise<unknown>;
        runtimeRoutes(apiKey: unknown, configurationId: unknown): Promise<unknown>;
    };
}
export function createManagementApp(bootstrap: BootstrapService, cleaner: PublicResponseCleaner, reads: ManagementReads = {}) {
    const app = express();
    app.disable('x-powered-by');
    app.disable('etag');
    app.set('trust proxy', false);
    app.set('query parser', false);
    let uploads = 0;
    app.use(async (req, res) => {
        const sendBytes = (status: number, body: Uint8Array, contentType: string) => {
            res.writeHead(status, { 'Content-Type': contentType, 'Content-Length': body.length,
                'Connection': 'close', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
                'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': policy });
            res.end(body);
        };
        const send = (status: number, value: unknown, privateResponse = false) => {
            const raw = (JSON as typeof JSON & {
                rawJSON(text: string): unknown;
            }).rawJSON;
            const body = Buffer.from(JSON.stringify(privateResponse ? value : cleaner.clean(value), (_key, item: unknown) => typeof item === 'bigint' ? raw(item.toString()) : item));
            res.writeHead(status, {
                'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length,
                'Connection': 'close', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
                'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': policy,
            });
            res.end(body);
        };
        try {
            const prefix = '/internal/v1/model-distribution/';
            if (req.url.startsWith(prefix)) {
                const delivery = reads.modelDelivery;
                if (!delivery) throw new ManagementFailure('not_found', '接口不存在。');
                const node = await delivery.authenticate(req.headers.authorization);
                const action = req.url.slice(prefix.length);
                if (req.method === 'GET' && action === 'latest')
                    return send(200, await delivery.latest(node), true);
                if (req.method === 'GET' && action.startsWith('snapshot/'))
                    return send(200, await delivery.snapshot(node, action.slice(9)), true);
                if (req.method === 'POST' && action === 'failure')
                    return send(200, await delivery.acknowledge(node, await readJsonBody(req, 2048), true), true);
                if (req.method === 'POST' && action === 'ack')
                    return send(200, await delivery.acknowledge(node, await readJsonBody(req, 2048)), true);
                throw new ManagementFailure('not_found', '接口不存在。');
            }
            const authPath = req.url.split(/[?#]/)[0]!;
            if (/^\/api\/admin-(auth|users)(?:\/|$)/.test(authPath)) {
                if (!reads.adminAuth) throw new ManagementFailure('unavailable','管理登录服务尚未启用。');
                if ((req.headers.origin && originAuthority(req.headers.origin) !== req.headers.host) || req.headers['sec-fetch-site'] === 'cross-site')
                    throw new ManagementFailure('forbidden','拒绝跨站管理请求。');
                try { send(200,await handleAdminAuth(req,reads.adminAuth,reads.authTrustedProxies,cookie => res.setHeader('Set-Cookie', cookie)),true); }
                catch (error) {
                    if (error instanceof ManagementFailure) {
                        if(error.kind==='busy') res.setHeader('Retry-After','60');
                        send(statuses[error.kind],{error:{code:error.code??(error.kind==='unauthorized'?'invalid_credentials':error.kind),message:error.message}});
                    } else if (error instanceof RequestFailure || error instanceof SyntaxError || error instanceof URIError) throw error;
                    else send(503,{error:{code:'unavailable',message:'管理认证服务暂时不可用。'}});
                }
                return;
            }
            if (req.method !== 'GET' && req.method !== 'POST') {
                const method = (req.method ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
                const body = Buffer.from(`<!DOCTYPE HTML>\n<html lang="en">\n    <head>\n        <meta charset="utf-8">\n        <title>Error response</title>\n    </head>\n    <body>\n        <h1>Error response</h1>\n        <p>Error code: 501</p>\n        <p>Message: Unsupported method ('${method}').</p>\n        <p>Error code explanation: 501 - Server does not support this operation.</p>\n    </body>\n</html>\n`);
                res.writeHead(501, { 'Content-Type': 'text/html;charset=utf-8', 'Content-Length': body.length, Connection: 'close' });
                res.end(req.method === 'HEAD' ? undefined : body); return;
            }
            const rawPath = req.url.split(/[?#]/)[0];
            if (req.method === 'GET' && !rawPath?.startsWith('/api/') && rawPath !== '/guide.html') {
                send(404, { error: { message: '页面不存在。' } }); return;
            }
            const actor = await bootstrap.authenticate(req.headers.authorization ?? '');
            const origin = req.headers.origin;
            if ((origin && originAuthority(origin) !== req.headers.host) || req.headers['sec-fetch-site'] === 'cross-site') {
                throw new ManagementFailure('forbidden', '拒绝跨站管理请求。');
            }
            const path = req.url.split(/[?#]/)[0];
            const query = legacyQuery(req.url);
            if(path==='/api/model-catalog'||path?.startsWith('/api/model-catalog/')) {
                if(!reads.modelCatalog) throw new ManagementFailure('unavailable','模型目录尚未启用。');
                const route=path.slice('/api/model-catalog'.length).split('/').filter(Boolean).map(segment=>{
                    try{return decodeURIComponent(segment);}catch{throw new ManagementFailure('invalid','请求路径编码无效。');}
                });
                send(200,await reads.modelCatalog.handle(actor,req.method!,route,req.method==='GET'?undefined:await readJsonBody(req,65536)));return;
            }
            if (path === '/api/service-connections' || path?.startsWith('/api/service-connections/')) {
                if (actor.role !== 'superadmin' || !req.headers.authorization?.startsWith('Bearer ams-')) {
                    await reads.serviceConnections?.denied(actor.id,req.method);
                    throw new ManagementFailure('forbidden','通信配置仅供已登录的平台超级管理员访问。');
                }
                const service=reads.serviceConnections;
                if (!service) throw new ConnectionError(503,'EXECUTOR_UNAVAILABLE','尚未登记通信配置目录。');
                const route=path.slice('/api/service-connections'.length).split('/').filter(Boolean);
                if (route[0] === 'clients' && service.clientFacade) {
                    if (req.method === 'GET' && route.length === 3 && route[2] === 'download') {
                        if(query.get('file')==='generated'){
                            const attachment=await service.clientFacade.generatedDownload(actor.id,route[1]!,query.get('delivery_id')??'');
                            res.setHeader('Content-Disposition', `attachment; filename="${attachment.filename}"`);
                            res.setHeader('Pragma','no-cache');
                            sendBytes(200,Buffer.from(attachment.bytes),'application/gzip');return;
                        }
                        const attachment = await service.clientFacade.download(route[1]!, query.get('file') ?? 'bundle');
                        res.setHeader('Content-Disposition', `attachment; filename="${attachment.filename}"`);
                        sendBytes(200, Buffer.from(attachment.content), 'application/json'); return;
                    }
                    const result = req.method === 'GET' ? await service.clientFacade.read(actor.id, route.slice(1), new URLSearchParams([...query]), req.headers['idempotency-key']) :
                        await service.clientFacade.write(actor.id, route.slice(1), await readJsonBody(req,65536), req.headers['idempotency-key']);
                    send(200,result,true); return;
                }
                if (req.method === 'GET' && route.length === 3 && route[0] === 'certificates' && route[2] === 'download') {
                    if (!service.onboarding) throw new ConnectionError(503,'MATERIAL_NOT_READY','通信接入工具尚未配置。');
                    const attachment = await service.onboarding.download(route[1]!, query.get('file') ?? 'certificate');
                    res.setHeader('Content-Disposition', `attachment; filename="${attachment.filename}"`);
                    sendBytes(200, Buffer.from(attachment.content), 'application/x-pem-file');
                    return;
                }
                const key=req.headers['idempotency-key'];
                const value=req.method==='GET'
                    ? await service.read(actor.id,route,new URLSearchParams([...query]),key)
                    : await service.write(actor.id,route,await readJsonBody(req,65536),key);
                send(200,value,true);
                return;
            }
            if (req.method === 'GET') {
                if ((path === '/api/developer/guide' || path === '/guide.html') && reads.guide !== undefined) {
                    if (actor.role !== 'superadmin') throw new RequestFailure(403, '架构文档仅供超级管理员查看。');
                    sendBytes(200, Buffer.from(reads.guide), 'text/html; charset=utf-8'); return;
                }
                if (path === '/api/voices/preview' && reads.preview) { send(200, await reads.preview.view(actor, query.get('job_id') ?? '')); return; }
                if (path === '/api/voices/preview/audio' && reads.preview) { sendBytes(200, await reads.preview.audio(actor, query.get('job_id') ?? ''), 'audio/wav'); return; }
                if (path === '/api/voices' && reads.simulatedResources) { send(200, await reads.simulatedResources.voices(actor, query)); return; }
                if (path === '/api/voices/bindings' && reads.simulatedResources) { send(200, await reads.simulatedResources.bindings(actor, query)); return; }
                if (path === '/api/voices' && reads.voices) { send(200, await (reads.voiceCatalog ?? reads.voices).view(actor, query.get('job_id'))); return; }
                if (path === '/api/voices/delete' && reads.voices) { send(200, await reads.voices.deletion(actor, query.get('job_id') ?? '')); return; }
                if (path === '/api/voices/bindings' && reads.businessVoices) { send(200, await reads.businessVoices.bindings.adminView(actor, query.get('job_id'))); return; }
                if (path === '/api/audit' && reads.auditRange && (query.has('from') || query.has('to') || query.has('mode'))) { send(200, await reads.auditRange.read(actor, query)); return; }
                if (path === '/api/audit' && reads.audit) { send(200, await reads.audit.read(actor)); return; }
                if (path === '/api/access/detail' && reads.audit) { send(200, await reads.audit.detail(actor, query)); return; }
                if (path === '/api/sync' && reads.synchronization) { send(200, await reads.synchronization.status(actor, query.get('job_id'))); return; }
                if (path === '/api/developer/database' && reads.database) {
                    send(200, await reads.database.read(actor, query)); return;
                }
                const applicationId = query.get('application_id');
                if (path === '/api/access' && applicationId && reads.applicationAccess) {
                    send(200, await reads.applicationAccess(actor, applicationId));
                    return;
                }
                if (path === '/api/access' && reads.access?.view) {
                    send(200, await reads.access.view(actor, { collection: query.get('collection') ?? null, limit: query.get('limit') ?? null, cursor: query.get('cursor') ?? null,
                        q: query.get('q') ?? null, disabled: query.get('disabled') ?? null, role: query.get('role') ?? null, dealer_id: query.get('dealer_id') ?? null, app_id: query.get('app_id') ?? null, ids: query.get('ids') ?? null }));
                    return;
                }
                if (path === '/api/bootstrap') {
                    send(200, await bootstrap.read(actor));
                    return;
                }
                if (reads.inspection) {
                    if (path === '/api/benchmark') {
                        send(200, await reads.inspection.readBenchmark(actor));
                        return;
                    }
                    if (path === '/api/sync') {
                        send(200, await reads.inspection.readSync(actor, query.get('job_id')));
                        return;
                    }
                }
                if (reads.catalog) {
                    if (path === '/api/licenses') {
                        send(200, await reads.catalog.licenses(actor));
                        return;
                    }
                    if (path === '/api/apps') {
                        send(200, await reads.catalog.apps(actor, query.get('sn')));
                        return;
                    }
                    if (path === '/api/app') {
                        send(200, await reads.catalog.app(actor, query.get('sn') ?? '', query.get('code') ?? ''));
                        return;
                    }
                }
            }
            if (req.method === 'POST') {
                if (path === '/api/voices/upload' && reads.voices) {
                    reads.voices.requireCloning();
                    if (!reads.voices.uploadsAvailable) throw new RequestFailure(503, '尚未配置 OSS 凭据，暂不能上传音频。');
                    if (req.headers['transfer-encoding'] || (req.headers['content-type'] ?? '').split(';')[0] !== 'application/octet-stream') throw new RequestFailure(415, '请使用二进制音频上传。');
                    const length = Number(req.headers['content-length'] ?? '0');
                    if (!(length > 0 && length <= 5 * 1024 * 1024)) throw new RequestFailure(413, '音频文件不能超过 5MiB。');
                    const metadata: Record<string, string> = {};
                    for (const [key, value] of new URLSearchParams(req.url.split('?')[1]?.split('#')[0] ?? '')) {
                        if (Object.hasOwn(metadata, key)) throw new RequestFailure(400, '上传参数不能重复。');
                        Object.defineProperty(metadata, key, { value, enumerable: true, configurable: true });
                    }
                    if (uploads >= 4) throw new RequestFailure(429, '音频上传繁忙，请稍后再试。');
                    uploads++;
                    try {
                        const chunks: Buffer[] = []; let received = 0;
                        for await (const chunk of req) { received += chunk.length; if (received > length) throw new RequestFailure(400, '音频上传不完整。'); chunks.push(Buffer.from(chunk)); }
                        if (received !== length) throw new RequestFailure(400, '音频上传不完整。');
                        send(202, await reads.voices.createUploaded(actor, metadata, Buffer.concat(chunks))); return;
                    } finally { uploads--; }
                }
                const paths = ['/api/access', '/api/internal/resolve', '/api/internal/runtime-routes', '/api/internal/web-registration', '/api/internal/web-registration/rotate', '/api/internal/account-sk', '/api/internal/business-voices', '/api/internal/role-images', '/api/drafts', '/api/sync', '/api/operations', '/api/operations/reconcile', '/api/voices', '/api/voices/preview', '/api/voices/delete', '/api/voices/bindings/reconcile'];
                if (!paths.includes(path ?? '')) throw new RequestFailure(404, '接口不存在。');
                const body = await readJsonBody(req, path === '/api/internal/business-voices' ? 14 * 1024 * 1024 : path === '/api/internal/role-images' ? 3 * 1024 * 1024 : 65536);
                if (path?.startsWith('/api/internal/')) {
                    const peer = req.socket.remoteAddress;
                    if (actor.role !== 'superadmin' || (peer !== '127.0.0.1' && peer !== '::1'))
                        throw new RequestFailure(403, ['/api/internal/web-registration', '/api/internal/business-voices'].includes(path) ? '此接口仅允许本机业务服务访问。' : '此接口仅允许本机网关访问。');
                }
                const exact = (...keys: string[]) => body !== null && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === keys.length && keys.every(key => Object.hasOwn(body, key));
                const values = body as Record<string, unknown>;
                if (path === '/api/voices/preview' && reads.preview) { send(202, await reads.preview.create(actor, body)); return; }
                if (path === '/api/voices' && reads.voices) { send(202, await reads.voices.create(actor, body)); return; }
                if (path === '/api/voices/delete' && reads.voices) { send(202, await reads.voices.delete(actor, body)); return; }
                if (path === '/api/voices/bindings/reconcile' && reads.businessVoices) { send(200, await reads.businessVoices.bindings.reconcile(actor, body)); return; }
                if (path === '/api/internal/business-voices' && reads.businessVoices) { send(200, await reads.businessVoices.handle(body), true); return; }
                if (path === '/api/internal/role-images' && reads.roleImages) { send(200, await reads.roleImages.handle(body), true); return; }
                if (path === '/api/drafts' && reads.synchronization) { send(200, await reads.synchronization.saveDraft(body, actor)); return; }
                if (path === '/api/sync' && reads.synchronization) { send(202, await reads.synchronization.start(body, actor)); return; }
                if (path === '/api/operations' && reads.operations) {
                    if (actor.role === 'dealer' && values?.action === 'create') throw new RequestFailure(403, '请先创建平台应用，再从该应用执行上游同步。');
                    send(200, await reads.operations.mutate(body, actor)); return;
                }
                if (path === '/api/operations/reconcile' && reads.operations) { send(200, await reads.operations.reconcile(body, actor)); return; }
                if (path === '/api/access' && reads.access) {
                    send(200, await reads.access.mutate(actor, body)); return;
                }
                if (path === '/api/internal/account-sk' && reads.registration?.customerSk) {
                    if (!bootstrap.isServiceAuthorization(req.headers.authorization ?? '')) throw new RequestFailure(403, '此接口仅接受本机业务服务凭据。');
                    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new RequestFailure(400, '客户账号 SK 参数无效。');
                    send(200, await reads.registration.customerSk(values), true); return;
                }
                if (path === '/api/internal/web-registration/rotate' && reads.registration?.rotate) {
                    if (!bootstrap.isServiceAuthorization(req.headers.authorization ?? '')) throw new RequestFailure(403, '轮换接口仅接受本机业务服务凭据。');
                    if (!reads.registration.appId && !(values && Object.hasOwn(values,'app_id'))) throw new RequestFailure(503, '尚未配置注册应用。');
                    if (!exact('subject','device_id','tenant_id','key_id','operation_id') && !exact('subject','device_id','tenant_id','key_id','operation_id','app_id')) throw new RequestFailure(400, '注册凭据轮换参数无效。');
                    const appId = Object.hasOwn(values,'app_id') ? values.app_id : reads.registration.appId;
                    if (typeof appId !== 'string' || !appId) throw new RequestFailure(400, '缺少绑定应用。');
                    send(200, await reads.registration.rotate(appId, values), true); return;
                }
                if (path === '/api/internal/web-registration' && reads.registration) {
                    if (!reads.registration.appId) throw new RequestFailure(503, '尚未配置注册应用。');
                    if (!exact('subject')) throw new RequestFailure(400, '注册分配仅接受已验证的身份标识。');
                    send(200, await reads.registration.provision(reads.registration.appId, values.subject), true); return;
                }
                if (path === '/api/internal/resolve' && reads.identity) {
                    if (!exact('api_key') && !exact('key_id')) throw new RequestFailure(400, '需要 SK 或密钥编号。');
                    send(200, await reads.identity.resolve(values)); return;
                }
                if (path === '/api/internal/runtime-routes' && reads.identity) {
                    if (!exact('api_key', 'configuration_id')) throw new RequestFailure(400, '需要 SK 和配置编号。');
                    send(200, await reads.identity.runtimeRoutes(values.api_key, values.configuration_id), true); return;
                }
            }
            if (req.method === 'GET' && !['/api/access', '/api/access/detail', '/api/developer/database', '/api/developer/guide', '/guide.html', '/api/voices', '/api/voices/delete', '/api/voices/preview', '/api/voices/preview/audio', '/api/voices/bindings', '/api/audit', '/api/benchmark', '/api/sync', '/api/licenses', '/api/apps', '/api/app'].includes(path ?? '')) {
                send(404, { error: { message: '接口不存在。' } }); return;
            }
            // Explicit migration gap. No Python proxy and no successful placeholder.
            send(503, { error: { message: '此管理接口尚未迁移，请继续使用原管理服务。' } });
        }
        catch (error) {
            if (error instanceof ConnectionError) {
                send(error.status,{error:{code:error.code,message:error.message,...error.context}}); return;
            }
            if (error instanceof UpstreamManagementError) {
                send(502, { error: { message: '云端查询失败，请稍后刷新。', code: error.code, request_id: error.requestId } }); return;
            }
            if (error instanceof RequestFailure) {
                send(error.status, { error: { message: error.message } }); return;
            }
            if (error instanceof ManagementFailure) {
                // The optional paging parameters of GET /api/access (PG13) report invalid_pagination / invalid_field; every other legacy /api error keeps the message-only envelope.
                const pagedAccessRead = req.method === 'GET' && /^\/api\/access(?:[?#]|$)/.test(req.url ?? '') && error.code !== undefined;
                send(statuses[error.kind], { error: { ...(req.url.startsWith('/api/model-catalog') ? {code:error.code??error.kind}:pagedAccessRead ? {code:error.code}:{}), message: error.message } });
                return;
            }
            if (error instanceof SyntaxError || error instanceof TypeError) {
                send(400, { error: { message: '请求格式不正确。' } }); return;
            }
            send(500, { error: { message: '管理服务暂时不可用。' } });
        }
    });
    return app;
}
