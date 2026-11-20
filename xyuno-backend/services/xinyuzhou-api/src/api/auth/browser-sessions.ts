import type { IncomingMessage, ServerResponse } from 'node:http';
import type { BrowserContext, BrowserSession } from '../../business/ports/browser-sessions.js';
import type { BrowserSessionsService } from '../../business/auth/browser-sessions.js';
import { BusinessError } from '../errors.js';
import { legacyAsync, legacyResult } from '../failures.js';
const COOKIE = '__Secure-xyuno_session';
type Request = Pick<IncomingMessage, 'headers' | 'method' | 'url'> & {
    websocket?: boolean;
};
export class BrowserSessionsController {
    constructor(private readonly service: BrowserSessionsService, readonly migrate: () => Promise<void>) { }
    token(request: Request) { const values = String(request.headers.cookie || '').split(';').map(x => x.trim()).filter(x => x.startsWith(COOKIE + '=')); return values.length === 1 && /^[a-f0-9]{64}$/.test(values[0].slice(COOKIE.length + 1)) ? values[0].slice(COOKIE.length + 1) : ''; }
    private context(request: Request): BrowserContext { return { token: this.token(request), origin: request.headers.origin, fetchSite: request.headers['sec-fetch-site'], csrfToken: request.headers['x-csrf-token'], write: !['GET', 'HEAD'].includes(request.method || 'GET'), websocket: request.websocket === true, supportPathAllowed: /^\/(?:webapp2\/)?api\/v1\/support\/tickets(?:\/[^/?]+(?:\/messages)?)?(?:\?|$)/.test(request.url || '') }; }
    cookie(response: ServerResponse | undefined, token: string, seconds = 30 * 86400) {
        if (!response?.setHeader)
            throw new BusinessError(503, 'session_unavailable', '登录服务暂不可用。');
        response.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/webapp2/; HttpOnly; Secure; SameSite=Lax; Max-Age=${seconds}`);
    }
    private cookies(response: ServerResponse | undefined) { return { set: (token: string, seconds: number) => this.cookie(response, token, seconds) }; }
    watch(request: Request, revoked: () => void) { return this.service.watch(this.token(request), revoked); }
    revoke(digest: string) { return this.service.revoke(digest); }
    origin(request: Request) { return legacyResult(() => this.service.origin(this.context(request))); }
    csrf(digest: string) { return this.service.csrf(digest); }
    read(request: Request, options?: {
        write?: boolean;
        websocket?: boolean;
    }) { return legacyAsync(() => this.service.read(this.context(request), options)); }
    authenticate(request: Request, row?: BrowserSession & {
        key: string | null;
    }) { return legacyAsync(() => this.service.authenticate(this.context(request), row)); }
    issue(request: Request, response: ServerResponse, key: string | null, accountId?: string, supportOnly = false) { return legacyAsync(() => this.service.issue(this.context(request), this.cookies(response), key, accountId, supportOnly)); }
    handle(request: Request, url: URL, body: Record<string, unknown>, response: ServerResponse) {
        return legacyAsync(async () => {
            const action = url.pathname.slice('/api/v1/auth/'.length), context = this.context(request);
            if (action === 'session' && request.method === 'GET')
                return this.service.restore(context);
            if (action === 'exchange' && request.method === 'POST')
                return this.service.exchange(context, this.cookies(response), body);
            if (action === 'logout' && request.method === 'POST')
                return this.service.logout(context, this.cookies(response));
            return undefined;
        });
    }
    close() { return this.service.close(); }
    collect() { return this.service.collect(); }
}
