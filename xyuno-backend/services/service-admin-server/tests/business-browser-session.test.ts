import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { handleAdminAuth } from '../src/api/admin-auth.js';
import type { AdminAuthService } from '../src/business/admin-auth.js';
import { ManagementFailure } from '../src/business/errors.js';

test('business browser opt-in: cookie, exact origin, revalidation and revocation', async () => {
  const token = 'ams-' + 'x'.repeat(43);
  const expiry = new Date(Date.now() + 60000).toISOString();
  let revoked = false;
  const service = {
    login: async () => ({ session_token: token, expires_at: expiry }),
    me: async (auth: string) => {
      if (revoked || auth !== 'Bearer ' + token) throw new ManagementFailure('unauthorized', 'expired');
      return { expires_at: expiry, principal: { id: 'root' } };
    },
    updateProfile: async () => ({ requires_login: true }),
    logout: async () => { revoked = true; return { ok: true }; },
  } as unknown as AdminAuthService;
  let responseCookie = '';
  const call = async (path: string, headers: Record<string,string>, method = 'POST') => {
    const req = Object.assign(Readable.from([Buffer.from('{}')]), {
      url: '/api/admin-auth/' + path, method, socket: {},
      headers: { host: 'business.test', 'content-type': 'application/json', 'content-length': '2', ...headers },
    }) as unknown as IncomingMessage;
    responseCookie = '';
    const data = await handleAdminAuth(req, service, [], value => { responseCookie = value; });
    return { cookie: responseCookie, data };
  };
  const browser = { 'x-xyuno-business-session': '1', origin: 'https://business.test', 'sec-fetch-site': 'same-origin' };
  assert.equal((await call('login/token', {})).cookie, '');
  const issued = await call('login/token', browser);
  assert.match(issued.cookie, /HttpOnly/);
  assert.match(issued.cookie, /; Secure/);
  assert.match(issued.cookie, /SameSite=Strict; Path=\/api\/admin-auth/);
  const cookie = issued.cookie.split(';')[0]!;
  assert.deepEqual((await call('me', { ...browser, cookie })).data, { session_token: token, expires_at: expiry, principal: { id: 'root' } });
  await assert.rejects(call('me', { 'x-xyuno-business-session': '1', cookie }), /同源/);
  await assert.rejects(call('me', { ...browser, cookie, origin: 'https://sibling.test' }), /同源/);
  await assert.rejects(call('me', { ...browser, cookie, 'sec-fetch-site': 'same-site' }), /同源/);
  await assert.rejects(call('me', { ...browser, cookie, origin: 'http://business.test' }), /同源/);
  assert.deepEqual((await call('me', browser)).data, { session_token: null });
  assert.deepEqual((await call('me', { ...browser, cookie, host: 'business.test:4431', origin: 'https://business.test:4431' })).data, { session_token: null });
  await assert.rejects(call('me', { cookie }), /接口不存在/);
  await assert.rejects(call('me', { cookie }, 'GET'), /expired/);
  const passwordChange = await call('profile', { ...browser, cookie, authorization: 'Bearer ' + token });
  assert.match(passwordChange.cookie, /Max-Age=0/);
  const otherSessionChange = await call('profile', { ...browser, cookie, authorization: 'Bearer another-session' });
  assert.equal(otherSessionChange.cookie, '');
  const logout = await call('logout', { ...browser, cookie, authorization: 'Bearer ' + token });
  assert.match(logout.cookie, /Max-Age=0/);
  await assert.rejects(call('me', { ...browser, cookie }), /expired/);
  assert.match(responseCookie, /Max-Age=0/);
});
