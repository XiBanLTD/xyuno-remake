import { taxonomyQuery } from './taxonomy.js';
import { previewCardImport } from './works/validation.js';
import { clientAddress } from './auth/client-address.js';
import { publicLegal } from './legal.js';
import { defaultWebappLegalVersion } from '../business/legal/service.js';
import { mayGrantAccountCredit } from '../business/product/account-credit-grant.js';
import { productQuery } from './product/query.js';
import { paymentActionPath, appleReceiptPath } from './product/payment-routes.js';
import type { ProductQuery } from '../business/ports/product-query.js';
import { ownsHttpPath } from './route-policy.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ApplicationAccount } from '../business/ports/application.js';
import type { ApplicationController } from './application/controller.js';
import type { ResourceController } from './resources/controller.js';
import type { EmailController } from './auth/email.js';
import type { BrowserSessionsController } from './auth/browser-sessions.js';
import { BusinessError, fields, methodNotAllowed, requireValue } from './errors.js';
import type { AdminAuthorizationController } from './auth/admin-authorization.js';
import { recordAccessActor } from './middleware/access-log.js';
import { featureForPath, usageSource } from './product/usage.js';
import { when, declining, orUnmatched, runSegments, unmatched, type Segment } from './route-table.js';
interface ApiRequest extends IncomingMessage {
    __dashboardAccount?: ApplicationAccount;
}
interface Actor {
    access?:string;
    id: string;
    role: string;
    tenant_id?: string | null;
    registration_app_id?: string;
    permissions?: unknown;
    capabilities?: unknown;
}
interface DomainRequest {
    account: ApplicationAccount;
    method: string;
    path: string;
    url?: URL;
    body: unknown;
    requestId: unknown;
}
export interface AdminRequest {
    sourceIp?:string;
    operatorAuthorization?: string;
    replayOnly?: boolean;
    expectedCaseAttempt?: string;
    parentRequestId?:string;
    actor: Actor;
    method: string;
    path: string;
    url: URL;
    body: unknown;
    requestId: unknown;
}
export interface ApiDependencies {
    adminAuthorization: AdminAuthorizationController;
    ready: Promise<void>;
    management?: string;
    upstream: string;
    application: ApplicationController;
    resources: ResourceController;
    sessions: BrowserSessionsController;
    email: EmailController | null;
    identity: {
        authenticate(request: IncomingMessage): Promise<ApplicationAccount>;
    };
    product: {
        adminHandle(input: AdminRequest): Promise<unknown>;
        handle(input: DomainRequest): Promise<unknown>;
        enforcesRequestAccess(method: string, path: string): boolean;
        enforce(account: ApplicationAccount, options?: {
            kind: string;
        }): Promise<unknown>;
        routes: {
            methods: string[];
            pattern: RegExp;
        }[];
    };
    control: {
        adminHandle(input: AdminRequest): Promise<unknown>;
        require(account: ApplicationAccount, capability: string, configuration: unknown): Promise<unknown>;
    };
    registry: {
        manage(request: IncomingMessage, path: string, body: unknown): Promise<unknown>;
    };
    voices: {
        stream(account: ApplicationAccount, id: string, response: ServerResponse): Promise<unknown>;
        handle(input: DomainRequest): Promise<unknown>;
    };
    works: {
        preview(account: ApplicationAccount, body: unknown, id?: string): Promise<unknown>;
    };
    assets: {
        upload(account: ApplicationAccount, key: unknown, body: unknown): Promise<unknown>;
        resolve(account: ApplicationAccount, id: string): Promise<unknown>;
        content(account: ApplicationAccount, id: string): Promise<unknown>;
    };
    jobs: {
        assist(account: ApplicationAccount, kind: string, body: unknown, key: unknown): Promise<unknown>;
        support(account: ApplicationAccount, body: unknown, key: unknown): Promise<unknown>;
        cancel(account: ApplicationAccount, id: string, key: unknown): Promise<unknown>;
        get(account: ApplicationAccount, id: string): Promise<unknown>;
    };
    /** Images made inside a conversation (batch 6, C7). */
    media: {
        create(account: ApplicationAccount, conversation: string, body: unknown, key: unknown): Promise<unknown>;
        list(account: ApplicationAccount, conversation: string): Promise<unknown>;
        get(account: ApplicationAccount, conversation: string, id: string): Promise<unknown>;
    };
    payments?: { action(account: ApplicationAccount, orderId: string, action: 'checkout' | 'sync'): Promise<unknown> };
    apple?: { submit(account: ApplicationAccount, orderId: string, body: unknown): Promise<unknown> };
    announcements(account: ApplicationAccount, id: string | undefined, query: URLSearchParams): Promise<unknown>;
    moderation?: { enabled: boolean; token(account: ApplicationAccount): Promise<unknown>; report(body: unknown): Promise<unknown> };
    taxonomy?(query: URLSearchParams): Promise<unknown>;
    generationInbox(accountId:string,query:ProductQuery):Promise<unknown>;
    exportAccount(id: string): Promise<unknown>;
    conversationExtraRoute(input: DomainRequest): Promise<unknown>;
    recordRequestUsage(input: {
        account?: ApplicationAccount;
        feature: string;
        source: string;
        result: string;
        duration_ms: number;
        error_code: unknown;
        publication_id: string | null;
    }): Promise<unknown>;
}
// A local password identity owns its business workspace, but has no gateway resource grant.
const localClientReads = new Set([
    '/api/v1/moderation/token', '/api/v1/taxonomy', '/api/v1/me/generated-results', '/api/v1/me', '/api/v1/capabilities', '/api/v1/works', '/api/v1/personas', '/api/v1/conversations',
    '/api/v1/catalog/works', '/api/v1/catalog/works/status', '/api/v1/catalog/tags', '/api/v1/library/collections',
    '/api/v1/social/relations', '/api/v1/social/threads', '/api/v1/social/inbox',
]);
const localClientWrites = new Set(['/api/v1/moderation/report', '/api/v1/migration/workspace', '/api/v1/account/activity']);
const localTicketRead = /^\/api\/v1\/support\/tickets(?:\/[^/]+)?$/;
const localTicketWrite = /^\/api\/v1\/support\/tickets(?:\/[^/]+\/messages)?$/;
const localPlatformCapabilities = { text: false, audio_input: false, audio_output: false, models: [] };

const customerCreatePath = '/admin/v1/product/accounts/create';

const invitePath = /^\/admin\/v1\/product\/registration-invites(?:\/|$)/;

export function createAdminIngress(
    authorization: AdminAuthorizationController, registrationAppId: string | undefined,
    handle: (request: AdminRequest) => Promise<unknown>,
) {
    return async (req: IncomingMessage, url: URL, body: unknown, res: ServerResponse) => {
        let actor = await authorization.scoped(req,url);
        recordAccessActor(res, actor);
        if(req.method==='GET' && url.pathname==='/admin/v1/product/session')return {principal:actor};
        if (/^\/admin\/v1\/product\/prompts(?:\/|$)/.test(url.pathname) && req.method !== 'GET') {
            const origin = req.headers.origin, host = req.headers.host, site = req.headers['sec-fetch-site'];
            requireValue((!site || site === 'same-origin') && (!origin || origin === 'https://' + host || origin === 'http://' + host),
                'origin_not_allowed', '拒绝跨站提示词管理请求。', 403);
        }
        if (/^\/admin\/v1\/product\/accounts\/[^/]+\/credit-grants(?:\/[^/]+)?\/?$/.test(url.pathname)) {
            requireValue(mayGrantAccountCredit(actor), 'permission_denied', '当前管理账号无权向客户发放积分。', 403);
            if (req.method === 'POST') {
                // Browser writes use an explicit bearer and the same-origin admin proxy.
                const origin = req.headers.origin;
                const host = req.headers.host;
                const site = req.headers['sec-fetch-site'];
                requireValue((!site || site === 'same-origin') &&
                    (!origin || origin === 'https://' + host || origin === 'http://' + host),
                    'origin_not_allowed', '拒绝跨站发放积分。', 403);
            }
        }
        if (invitePath.test(url.pathname)) {
            requireValue(registrationAppId, 'registration_invites_disabled', '当前尚未开放内测邀请码。', 422);
            actor = { ...await authorization.registration(req, actor, registrationAppId), registration_app_id: registrationAppId };
        }
        const result = await handle({
            actor, sourceIp:clientAddress(req), operatorAuthorization:req.headers.authorization, method: req.method!, path: url.pathname, url, body,
            requestId: req.headers['idempotency-key'],
            parentRequestId: String(res.getHeader('X-Request-Id') ?? ''),
        });
        return result;
    };
}

const productAdminPath = /^\/admin\/v1\/product(?:\/|$)/;
const skAccountPath = /^\/admin\/v1\/product\/accounts\/([^/]+)\/sk\/?$/;

export function createAdminDispatcher(
    product: Pick<ApiDependencies['product'], 'adminHandle'>,
    control: Pick<ApiDependencies['control'], 'adminHandle'>,
    email: EmailController | null,
) {
    const segments: Segment<AdminRequest>[] = [{
        name: 'admin',
        routes: [
            when(input => skAccountPath.test(input.path), input => {
                requireValue(email, 'account_service_unavailable', '账号服务暂时不可用。', 503);
                let accountId:string;
                try { accountId = decodeURIComponent(skAccountPath.exec(input.path)![1]); } catch { throw new BusinessError(400,'invalid_account','客户账号编号无效。'); }
                requireValue(accountId.length<=200 && !/[\0/]/.test(accountId),'invalid_account','客户账号编号无效。',400);
                return email.accountSk(input,accountId);
            }),
            when(input => input.path === customerCreatePath, input => {
                if (input.method !== 'POST') methodNotAllowed(['POST'], '创建账号需要 POST。');
                requireValue(email, 'account_service_unavailable', '账号服务暂时不可用。', 503);
                return email.createCustomer(input);
            }),
            when(input => invitePath.test(input.path), input => {
                requireValue(email && email.config.appId, 'registration_invites_disabled', '当前尚未开放内测邀请码。', 422);
                requireValue(input.actor.registration_app_id === email.config.appId, 'permission_denied', '运营账号未获得当前注册应用授权。', 403);
                return email.adminHandle(input);
            }),
            when(() => true, async input => {
                const handler = productAdminPath.test(input.path) || input.path.startsWith('/internal/v1/credit-grant-orders/') ? product : control;
                const result = await handler.adminHandle(input);
                if (result !== undefined) return result;
                throw new BusinessError(404, 'not_found', '运营接口不存在。');
            }),
        ],
    }];
    // The last route always handles the request, so the table never falls through.
    return (input: AdminRequest) => runSegments(segments, input);
}
/** What the Client router knows before the account is resolved. */
interface RequestContext {
    req: ApiRequest;
    url: URL;
    body: Record<string, unknown>;
    res: ServerResponse;
    method: string;
}
/** The request after authentication; `path` is the pathname with the 7-character `/api/v1` prefix removed. */
interface AccountContext extends RequestContext {
    account: ApplicationAccount;
    local: boolean;
    inputModeration: boolean;
    path: string;
    parts: string[];
    presentationPreview: boolean;
    cardPreview: boolean;
}
const isAuthPath = ({ url }: RequestContext) => url.pathname.startsWith('/api/v1/auth/');
const voiceStreamPath = /^\/voices\/jobs\/([^/]+)\/stream$/;
const clientAnnouncementPath = /^\/api\/v1\/announcements(?:\/([^/]+))?$/;
const conversationCommands = ['turns', 'summaries', 'close', 'candidates', 'inner-os'];
const conversationCommandKinds: Record<string, string> = {
    turns: 'turn', summaries: 'summary', close: 'close', candidates: 'candidate', 'inner-os': 'inner_os',
};
const assistKinds = ['polish', 'character-draft', 'reply-hints', 'status-preview'];
export function createApiRouter(dependencies: ApiDependencies, dispatchAdmin = createAdminDispatcher(dependencies.product, dependencies.control, dependencies.email)) {
    const { adminAuthorization, ready, management, upstream, application, resources, sessions, email, identity, product, control, registry, voices, works, assets, jobs, exportAccount, conversationExtraRoute, recordRequestUsage } = dependencies;
    const adminRoute = createAdminIngress(adminAuthorization, email?.config.appId, dispatchAdmin);
    // Before the account is resolved. Order matters: the first matching route handles the request.
    const publicSegments: Segment<RequestContext>[] = [
        {
            name: 'public',
            routes: [
                when(() => true, ({ method, url }) => orUnmatched(publicLegal(method, url.pathname, email?.config.legalVersion || undefined))),
            ],
        },
        {
            name: 'service',
            gate: async () => {
                try {
                    await ready;
                }
                catch {
                    throw new BusinessError(503, 'database_unavailable', '服务暂时无法处理请求，请稍后重试。');
                }
            },
            routes: [
                when(({ url }) => url.pathname === '/api/v1/auth/rotate-sk', async ({ req, res, body, method }) => {
                    if (method !== 'POST') methodNotAllowed(['POST'], '此认证操作需要 POST。');
                    requireValue(email, 'email_auth_unavailable', '邮箱认证服务暂不可用。', 503);
                    const session = await sessions.read(req, { write: true });
                    requireValue(!session.support_only && session.credential !== null, 'resource_not_granted', '当前会话不能刷新 SK。', 403);
                    fields(body, []);
                    const operation = req.headers['idempotency-key'];
                    requireValue(typeof operation === 'string' && /^[A-Za-z0-9_.:-]{8,160}$/.test(operation), 'idempotency_key_required', '缺少刷新操作标识。');
                    const result = await email.rotateSk(session.account_id, session.digest, operation);
                    sessions.revoke(session.digest);
                    sessions.cookie(res, '', 0);
                    return result;
                }),
                when(isAuthPath, declining(({ req, url, body, res }: RequestContext) => sessions.handle(req, url, body, res))),
                when(isAuthPath, async ({ req, url, body, res, method }) => {
                    if (email) {
                        const result = await email.handle(req, url, body);
                        if (result && 'issued_sk' in result)
                            return sessions.issue(req, res, result.issued_sk, result.account_id, 'support_only' in result && result.support_only === true);
                        return result;
                    }
                    if (method === 'GET' && url.pathname === '/api/v1/auth/capabilities')
                        return { email: false, registration: false, password_reset: false };
                    throw new BusinessError(503, 'email_auth_unavailable', '暂时无法登录，请稍后重试。');
                }),
                when(({ url }) => ownsHttpPath('business-admin', url.pathname), ({ req, url, body, res }) => adminRoute(req, url, body, res)),
                when(({ url }) => url.pathname.startsWith('/admin/v1/'), ({ url, body, req }) =>
                    registry.manage(req, url.pathname.slice('/admin/v1'.length) + url.search, body)),
                when(({ url, method }) => url.pathname === '/api/v1/presence' && method === 'POST', ({ body }) => application.presence(body)),
            ],
        },
    ];
    // After authentication. A gate runs only for requests no earlier segment handled.
    const accountSegments: Segment<AccountContext>[] = [
        {
            name: 'platform',
            routes: [
                when(({ url }) => url.pathname.startsWith('/api/v1/platform/'), async ({ url, method, body, account, local, inputModeration }) => {
                    const path = url.pathname.slice('/api/v1/platform/'.length);
                    const allowed = (method === 'GET' && ['capabilities', 'configurations', 'webapp/consent'].includes(path)) ||
                        (method === 'POST' && path === 'webapp/consent');
                    requireValue(allowed && !url.search, 'not_found', '接口不存在。', 404);
                    await product.enforce(account);
                    if (local) {
                        if (path === 'webapp/consent')
                            return application.localConsent(account, method, body, email?.config.legalVersion || defaultWebappLegalVersion);
                        if (path === 'configurations') return { data: [], default: '' };
                        return path === 'capabilities' ? { ...localPlatformCapabilities, input_moderation: inputModeration } : localPlatformCapabilities;
                    }
                    const response = await fetch(upstream + '/gateway/v1/' + path, {
                        method, redirect: 'error', signal: AbortSignal.timeout(10000),
                        headers: { Authorization: 'Bearer ' + account.credential, 'Content-Type': 'application/json' },
                        ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
                    });
                    if (!response.ok) {
                        await response.body?.cancel();
                        throw new BusinessError(response.status < 500 ? response.status : 503, 'platform_unavailable', '暂时无法读取账号配置，请稍后重试。');
                    }
                    const result = await response.json();
                    return path === 'capabilities' ? { ...result, input_moderation: inputModeration } : result;
                }),
            ],
        },
        {
            name: 'account access',
            gate: async ({ url, method, account, local }) => {
                if (local) {
                    const permitted = method === 'GET' ? localClientReads.has(url.pathname) || localTicketRead.test(url.pathname) || /^\/api\/v1\/announcements(?:\/[^/]+)?$/.test(url.pathname)
                        : method === 'POST' && (localClientWrites.has(url.pathname) || localTicketWrite.test(url.pathname));
                    requireValue(permitted, 'resource_not_granted', '当前账号未获授权使用此功能。', 403);
                }
                // A successful deactivation must still be replayable with its original key.
                // ProductService enforces account status inside the mutation for new writes.
                if (!product.enforcesRequestAccess(method, url.pathname))
                    await product.enforce(account, { kind: url.pathname.startsWith('/api/v1/support/') ? 'support' : 'read' });
            },
            routes: [
                when(({ url, method }) => (url.pathname === '/api/v1/moderation/token' && method === 'GET') ||
                    (url.pathname === '/api/v1/moderation/report' && method === 'POST'), ({ method, account, body }) => {
                    const moderation = dependencies.moderation;
                    requireValue(moderation?.enabled && account.grants.includes('chat:text'), method === 'GET' ? 'moderation_unavailable' : 'permission_denied', '当前账号未启用输入检测。', 403);
                    return method === 'GET' ? moderation.token(account) : moderation.report(body);
                }),
                when(({ url }) => url.pathname === '/api/v1/taxonomy', ({ url, method }) => {
                    if (method !== 'GET') methodNotAllowed(['GET'], '不支持此请求方法。');
                    taxonomyQuery(url.searchParams, true);
                    requireValue(dependencies.taxonomy, 'taxonomy_unavailable', '词库服务暂不可用。', 503);
                    return dependencies.taxonomy(url.searchParams);
                }),
                when(({ url }) => clientAnnouncementPath.test(url.pathname), ({ url, method, account }) => {
                    if (method !== 'GET') methodNotAllowed(['GET'], '不支持此请求方法。');
                    return dependencies.announcements(account, clientAnnouncementPath.exec(url.pathname)![1], url.searchParams);
                }),
                when(({ url, method }) => url.pathname === '/v1/models' && method === 'GET', ({ req, account }) =>
                    application.standardModels(account, (req.headers['x-xinban-configuration'] as string) || '')),
                when(({ url, method }) => url.pathname === '/v1/chat/completions' && method === 'POST', ({ req, account, body }) =>
                    application.synchronousChat(account, body, { conversation: req.headers['x-conversation-id'] as string | undefined, requestId: req.headers['idempotency-key'] as string | undefined, configuration: req.headers['x-xinban-configuration'] as string | undefined })),
            ],
        },
        {
            name: 'client api',
            gate: ({ method }) => {
                if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(method))
                    throw new BusinessError(405, 'method_not_allowed', '不支持此请求方法。', { allow: ['GET', 'POST', 'PATCH', 'DELETE'] });
            },
            routes: [
                when(({ path, method }) => path === '/me/export' && method === 'GET', ({ account }) => exportAccount(account.id)),
                when(({ path, method }) => path === '/me' && method === 'GET', ({ account, url }) =>
                    resources.me(account, url.searchParams.get('view') === 'directory')),
                when(({ path, method }) => path === '/models' && method === 'GET', ({ account, url }) =>
                    application.models(account, url.searchParams.get('configuration_id') || '')),
                when(({ path, method }) => path === '/capabilities' && method === 'GET', async ({ account, url, local, inputModeration }) => {
                    const capabilities = local
                        ? { ...localPlatformCapabilities, business: { accounts: true, server_generation: false } }
                        : await application.capabilities(account, url.searchParams.get('configuration_id') || '');
                    return { ...capabilities, input_moderation: inputModeration };
                }),
            ],
        },
        {
            name: 'granted',
            gate: ({ method, presentationPreview, cardPreview, local, account }) => {
                const required = method === 'GET' || presentationPreview || cardPreview ? 'history:read' : 'history:write';
                requireValue(local || account.grants.includes(required), 'permission_denied', '当前令牌没有此操作权限。', 403);
            },
            routes: [
                // `path` is the pathname minus the 7-character `/api/v1` prefix, which is meaningless for the
                // top-level `/v1/models` and `/v1/chat/completions`. Their other methods are not routes.
                when(({ url }) => !url.pathname.startsWith('/api/v1/'), () => { throw new BusinessError(404, 'not_found', '业务接口不存在。'); }),
                when(({ method, path }) => method === 'GET' && path === '/me/generated-results', ({ account, url }) =>
                    dependencies.generationInbox(account.id, productQuery(url.searchParams))),
                // The bytes of a support attachment. The product service decides whether this ticket, message and asset belong together;
                // only then is the stored image read, with the owner's own read check as before.
                when(({ method, path, url }) => method === 'GET' && /^\/support\/attachments\/[^/]+$/.test(path) && url.searchParams.get('content') === '1', async ({ account, path, url, body, req }) => {
                    const id = path.split('/')[3], plain = new URL(url);
                    plain.searchParams.delete('content');
                    await product.handle({ account, method: 'GET', path: url.pathname, url: plain, body, requestId: req.headers['idempotency-key'] });
                    return assets.content(account, id);
                }),
                // Checkout and sync talk to a payment channel, so they cannot run inside the product dispatch's one transaction.
                when(({ method, path }) => method === 'POST' && paymentActionPath.test(path), ({ account, path, body }) => {
                    fields(body, []);
                    requireValue(dependencies.payments, 'payment_unavailable', '支付服务未配置。', 503);
                    const [, id, action] = paymentActionPath.exec(path)!;
                    return dependencies.payments.action(account, id, action as 'checkout' | 'sync');
                }),
                // The StoreKit transaction of an App Store order. It is checked and recorded in its own transaction, so a held order stays held when the answer is an error.
                when(({ method, path }) => method === 'POST' && appleReceiptPath.test(path), ({ account, path, body }) => {
                    requireValue(dependencies.apple, 'payment_unavailable', '支付服务未配置。', 503);
                    return dependencies.apple.submit(account, appleReceiptPath.exec(path)![1], body);
                }),
                when(() => true, declining(({ account, method, path, url, body, req }: AccountContext) =>
                    product.handle({ account, method, path, url, body, requestId: req.headers['idempotency-key'] }))),
                when(({ method, path }) => method === 'GET' && voiceStreamPath.test(path), async ({ account, path, res }) => {
                    await application.voicePresence(account, true);
                    try {
                        await voices.stream(account, voiceStreamPath.exec(path)![1], res);
                    }
                    finally {
                        await application.voicePresence(account, false);
                    }
                }),
                when(() => true, declining(({ account, method, path, body, req }: AccountContext) =>
                    voices.handle({ account, method, path, body, requestId: req.headers['idempotency-key'] }))),
                when(() => true, declining(({ account, method, path, body, req, url }: AccountContext) =>
                    conversationExtraRoute({ account, method, path, url, body, requestId: req.headers['idempotency-key'] }))),
                // Rendering is a read operation despite the POST body: no mutation,
                // idempotency record, task, conversation or model invocation is created.
                when(({ presentationPreview }) => presentationPreview, ({ account, body, parts }) =>
                    works.preview(account, body, parts.length === 3 ? parts[1] : undefined)),
                // A card import dry run only parses the upload and reports; it creates nothing and has no idempotency record.
                when(({ cardPreview }) => cardPreview, ({ body }) => previewCardImport(body)),
                // The support assistant is a durable task registered once per key; it never touches the player's wallet.
                when(({ path, method }) => path === '/support/assistant' && method === 'POST', async ({ account, body, req }) => {
                    await control.require(account, 'api.chat.completions', '');
                    return jobs.support(account, body, req.headers['idempotency-key']);
                }),
                // An image made in a conversation: registered once per key, shown only after generation review approves it.
                when(({ parts, method }) => parts[0] === 'conversations' && parts[2] === 'media' && (method === 'POST' ? parts.length === 3 : method === 'GET' && (parts.length === 3 || parts.length === 4)),
                    async ({ account, parts, body, req, method }) => {
                        if (method === 'POST') {
                            await control.require(account, 'api.chat.completions', '');
                            return dependencies.media.create(account, parts[1], body, req.headers['idempotency-key']);
                        }
                        return parts.length === 3 ? dependencies.media.list(account, parts[1]) : dependencies.media.get(account, parts[1], parts[3]);
                    }),
                when(({ path, method }) => path === '/assets' && method === 'POST', ({ account, body, req }) =>
                    assets.upload(account, req.headers['idempotency-key'], body)),
                when(({ parts, method }) => parts[0] === 'assets' && parts.length === 2 && method === 'GET', ({ account, parts }) =>
                    assets.resolve(account, parts[1])),
                when(({ parts, method }) => parts[0] === 'assets' && parts.length === 3 && parts[2] === 'content' && method === 'GET', ({ account, parts, url }) => {
                    requireValue([...url.searchParams].length === 0, 'invalid_field', '图片读取只接受素材标识。', 400);
                    return assets.content(account, parts[1]);
                }),
                when(({ method, parts }) => method === 'POST' && parts[0] === 'conversations' && parts.length === 3 && conversationCommands.includes(parts[2]),
                    ({ account, parts, body, req }) =>
                        application.enqueue(account, parts[1], conversationCommandKinds[parts[2]], body, req.headers['idempotency-key'])),
                when(({ method, parts }) => method === 'POST' && parts[0] === 'assist' && parts.length === 2 && assistKinds.includes(parts[1]),
                    async ({ account, parts, body, req }) => {
                        await control.require(account, `assist.${parts[1]}`, body.configuration_id || '');
                        return jobs.assist(account, parts[1], body, req.headers['idempotency-key']);
                    }),
                when(({ method, parts }) => method === 'POST' && parts[0] === 'tasks' && parts.length === 3 && parts[2] === 'cancel',
                    ({ account, parts, body, req }) => {
                        fields(body, []);
                        return jobs.cancel(account, parts[1], req.headers['idempotency-key']);
                    }),
                when(({ method, parts }) => method === 'GET' && parts[0] === 'tasks' && parts.length === 2, ({ account, parts }) =>
                    jobs.get(account, parts[1])),
                when(({ method, parts }) => method === 'GET' && parts[0] === 'requests' && parts.length === 2, ({ account, parts }) =>
                    application.requestTask(account, parts[1])),
                when(() => true, ({ account, method, path, url, body, req }) =>
                    resources.route(account, method, path, url.searchParams, body, req.headers['idempotency-key'])),
            ],
        },
    ];
    async function routeInner(req: ApiRequest, url: URL, body: Record<string, unknown>, res: ServerResponse): Promise<unknown> {
        const method = req.method!;
        const handled = await runSegments(publicSegments, { req, url, body, res, method });
        if (handled !== unmatched)
            return handled;
        const account = await identity.authenticate(req);
        req.__dashboardAccount = account;
        const path = url.pathname.slice('/api/v1'.length);
        const parts = path.split('/').filter(Boolean);
        return runSegments(accountSegments, {
            req, url, body, res, method, account, path, parts,
            local: account.identityKind === 'local',
            inputModeration: Boolean(dependencies.moderation?.enabled && account.grants.includes('chat:text')),
            cardPreview: method === 'POST' && path === '/card/import' && !!body && typeof body === 'object' && (body as Record<string, unknown>).dry_run === true,
            presentationPreview: method === 'POST' && parts[0] === 'works' &&
                ((parts.length === 2 && parts[1] === 'preview') || (parts.length === 3 && parts[2] === 'preview')),
        });
    }
    async function route(req: ApiRequest, url: URL, body: unknown, res: ServerResponse): Promise<unknown> {
        const path = url.pathname.replace(/^\/api\/v1(?=\/)/, '').replace(/\/$/, '') || '/';
        const feature = featureForPath(path, req.method!);
        const productOwned = feature && (path === '/account/activity' || product.routes.some(r => r.methods.includes(req.method!) && r.pattern.test(path)));
        if (!feature || productOwned)
            return routeInner(req, url, body as Record<string, unknown>, res);
        const started = performance.now();
        let failure;
        try {
            return await routeInner(req, url, body as Record<string, unknown>, res);
        }
        catch (error) {
            failure = error;
            throw error;
        }
        finally {
            await recordRequestUsage({ account: req.__dashboardAccount, feature, source: usageSource(path), result: failure ? ((failure as {
                    code?: unknown;
                }).code === 'cancelled' ? 'cancelled' : 'failure') : 'success', duration_ms: performance.now() - started, error_code: (failure as {
                    code?: unknown;
                } | undefined)?.code || '', publication_id: /^\/catalog\/works\/([^/]+)/.exec(path)?.[1] || null });
        }
    }
    return route;
}
