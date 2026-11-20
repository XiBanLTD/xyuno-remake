import { isIP } from 'node:net';
import type { IncomingMessage } from 'node:http';
import type { AdminAuthService } from '../business/admin-auth.js';
import { readJsonBody, RequestFailure } from './request-body.js';
export async function handleAdminAuth(
  req: IncomingMessage,
  svc: AdminAuthService,
  trustedProxies: readonly string[] = [],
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
  if (path === '/api/admin-auth/profile') {
    if (method === 'GET') return svc.profile(auth);
    if (method === 'POST') return svc.updateProfile(auth, await body(352 * 1024), ip);
  }
  if (path === '/api/admin-auth/config' && method === 'GET')
    return svc.config();
  if (method === 'POST') {
    if (path === '/api/admin-auth/login/token')
      return svc.login('token', await body(), ip);
    if (path === '/api/admin-auth/login/password')
      return svc.login('password', await body(), ip);
    if (path === '/api/admin-auth/logout') return svc.logout(auth);
    if (path === '/api/admin-auth/password/setup')
      return svc.setup(await body(), ip);
    if (path === '/api/admin-auth/reauth')
      return svc.reauth(auth, await body(), ip);
    if (path === '/api/admin-auth/sms/challenges') return svc.sendSms(await body(), ip);
    if (path === '/api/admin-auth/login/sms') return svc.smsLogin(await body(), ip);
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
    const id = decodeURIComponent(match[1]!),
      action = match[2];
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
