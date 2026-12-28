import { createHash } from 'node:crypto';
import { ManagementFailure } from '../business/errors.js';
import { isIP } from 'node:net';
import type { IncomingMessage } from 'node:http';
import type { AdminAuthService } from '../business/admin-auth.js';
import { readJsonBody, RequestFailure } from './request-body.js';
export async function handleAdminAuth(
  req: IncomingMessage,
  svc: AdminAuthService,
  trustedProxies: readonly string[] = [],
  setCookie?: (cookie: string) => void,
) {
  const url = new URL(req.url!, 'http://localhost'),
    path = url.pathname,
    method = req.method,
    auth = req.headers.authorization ?? '';
  const peer = req.socket.remoteAddress ?? 'local';
  const forwarded = req.headers['x-forwarded-for'];
  const ip =
    trustedProxies.includes(peer) &&
    typeof forwarded === 'string' &&
    isIP(forwarded)
      ? forwarded
      : peer;
  const body = async (limit = 8192) => {
    const value = await readJsonBody(req, limit);
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new RequestFailure(400, '请求格式不正确。');
    return value as Record<string, unknown>;
  };
  const browser = req.headers['x-xyuno-business-session'] === '1';
  let cookieName = '', cookieAttrs = '', cookieToken = '';
  if (browser) {
    const origin = req.headers.origin;
    const site = req.headers['sec-fetch-site'];
    const url = origin && URL.canParse(origin) ? new URL(origin) : null;
    if (!url || origin !== url.origin || url.host !== req.headers.host ||
        (site !== undefined && site !== 'same-origin') ||
        !(url.protocol === 'https:' || (url.protocol === 'http:' && (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost')))))
      throw new ManagementFailure('forbidden', '业务后台会话要求同源 HTTPS 或本机开发请求。');
    const scope = createHash('sha256').update(origin!).digest('hex').slice(0, 24);
    cookieName = 'xyuno_biz_session_' + scope;
    cookieAttrs = '; HttpOnly; SameSite=Strict; Path=/api/admin-auth' + (url.protocol === 'https:' ? '; Secure' : '');
    cookieToken = (req.headers.cookie ?? '').split(';').map(item => item.trim())
      .find(item => item.startsWith(cookieName + '='))?.slice(cookieName.length + 1) ?? '';
  }
  const clearCookie = () => setCookie?.(cookieName + '=; Max-Age=0' + cookieAttrs);
  if (browser && path === '/api/admin-auth/me' && method === 'POST') {
    if (!cookieToken) return { session_token: null };
    try {
      const me = await svc.me('Bearer ' + cookieToken);
      return { ...me, session_token: cookieToken };
    } catch (error) {
      if (error instanceof ManagementFailure && error.kind === 'unauthorized') clearCookie();
      throw error;
    }
  }
  if (path === '/api/admin-auth/profile') {
    if (method === 'GET') return svc.profile(auth);
    if (method === 'POST') {
      const profile = await svc.updateProfile(auth, await body(352 * 1024), ip);
      if (browser && auth === 'Bearer ' + cookieToken && 'requires_login' in profile && profile.requires_login) clearCookie();
      return profile;
    }
  }
  if (path === '/api/admin-auth/config' && method === 'GET')
    return svc.config();
  if (method === 'POST') {
    if (['/api/admin-auth/login/password', '/api/admin-auth/login/token', '/api/admin-auth/login/sms'].includes(path)) {
      const input = await body();
      const issued = path.endsWith('/sms') ? await svc.smsLogin(input, ip)
        : await svc.login(path.endsWith('/token') ? 'token' : 'password', input, ip);
      if (browser) setCookie?.(cookieName + '=' + issued.session_token + '; Expires=' + new Date(issued.expires_at).toUTCString() + cookieAttrs);
      return issued;
    }
    if (path === '/api/admin-auth/logout') {
      const result = await svc.logout(auth);
      if (browser && auth === 'Bearer ' + cookieToken) clearCookie();
      return result;
    }
    if (path === '/api/admin-auth/password/setup')
      return svc.setup(await body(), ip);
    if (path === '/api/admin-auth/reauth')
      return svc.reauth(auth, await body(), ip);
    if (path === '/api/admin-auth/sms/challenges') return svc.sendSms(await body(), ip);
  }
  if (path === '/api/admin-auth/me' && method === 'GET') return svc.me(auth);
  if (path === '/api/admin-auth/sessions' && method === 'GET')
    return svc.sessions(auth);
  if (path.startsWith('/api/admin-auth/sessions/') && method === 'DELETE')
    return svc.revoke(auth, path.slice('/api/admin-auth/sessions/'.length));
  if (path === '/api/admin-users' && method === 'POST')
    return svc.create(auth, await body());
  if (path === '/api/admin-users' && method === 'GET')
    return svc.list(auth, url.searchParams);
  const match = /^\/api\/admin-users\/([^/]+)(?:\/(.*))?$/.exec(path);
  if (match) {
    let id: string;
    try { id = decodeURIComponent(match[1]!); }
    catch { throw new ManagementFailure('invalid', '请求路径编码无效。'); }
    const action = match[2];
    if (!action && method === 'GET') return svc.detail(auth, id);
    if (!action && method === 'PATCH')
      return svc.update(auth, id, 'rename', await body());
    if (action === 'sessions' && method === 'GET')
      return svc.sessions(auth, id);
    if (action === 'sessions/revoke-all' && method === 'POST')
      return svc.update(auth, id, 'revoke', {});
    if (action === 'password-setup' && method === 'POST')
      return svc.update(auth, id, 'setup', await body());
    if (action?.startsWith('password-setup/') && method === 'GET')
      return svc.setupStatus(auth, id, action.slice('password-setup/'.length));
    if (action === 'phone/challenges' && method === 'POST') return svc.sendSms(await body(), ip, {auth, id});
    if (action?.startsWith('phone/confirm/') && method === 'GET')
      return svc.phoneStatus(auth, id, action.slice('phone/confirm/'.length));
    if (action === 'phone/confirm' && method === 'POST') return svc.confirmPhone(auth, id, await body());
  }
  throw new RequestFailure(404, '接口不存在。');
}
