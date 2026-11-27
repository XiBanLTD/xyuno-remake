// Real running local services only. Secrets remain in memory and ignored runtime.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const ui = 'http://127.0.0.1:5175';
const secret = path => readFileSync(`${root}/.runtime/${path}`, 'utf8').trim();
const v1Root = secret('dev-admin/service.token');
const v0Root = secret('business-v0-local/admin.token');
const v0Dealer = secret('business-v0-local/dealer.token');
assert.notEqual(v1Root, v0Root, 'Local v0/v1 roots must be independently generated');
const results = [];
const sessions = new Set();
async function call(name, path, { method = 'GET', token, body, cookie, browser = false, origin = ui, expected = 200, base = ui } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(browser ? { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'X-XYUNO-Business-Session': '1' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  results.push({ name, status: response.status, expected, passed: response.status === expected });
  assert.equal(response.status, expected, name);
  const text = await response.text();
  return { data: text ? JSON.parse(text) : {}, cookie: response.headers.get('set-cookie') };
}
const post = { method: 'POST', browser: true };
try {
  const config = await call('v1 genuine authentication config', '/api/admin-auth/config');
  assert.equal(config.data.methods.password, true);
  assert.equal(config.data.methods.token, true);
  const empty = await call('v1 no-cookie restore is empty', '/api/admin-auth/me', post);
  assert.equal(empty.data.session_token, null);
  const password = await call('v1 existing local dealer password login', '/api/admin-auth/login/password', {
    ...post, body: { username: secret('dev-admin/business-admin-username.txt'), password: secret('dev-admin/business-admin-password.txt') },
  });
  const dealerSession = password.data.session_token;
  assert.ok(dealerSession);
  sessions.add(dealerSession);
  assert.match(password.cookie, /; HttpOnly; SameSite=Strict; Path=\/api\/admin-auth/);
  assert.match(password.cookie, /^xyuno_biz_session_[a-f0-9]{24}=/);
  const cookie = password.cookie.split(';')[0];
  const restored = await call('v1 cookie restores same session and absolute expiry', '/api/admin-auth/me', { ...post, cookie });
  assert.equal(restored.data.session_token, dealerSession);
  assert.equal(restored.data.expires_at, password.data.expires_at);
  await call('v1 password session accesses real business overview', '/admin/v1/product/overview', { token: dealerSession });
  await call('v1 password session reads own profile', '/api/admin-auth/profile', { token: dealerSession });
  await call('v1 cookie-only business request lacks Bearer', '/admin/v1/product/overview', { cookie, expected: 401 });
  const otherOrigin = await call('v1 origin-scoped cookie cannot restore at localhost origin', '/api/admin-auth/me', { ...post, base: 'http://localhost:5175', origin: 'http://localhost:5175', cookie });
  assert.equal(otherOrigin.data.session_token, null);
  await call('v1 foreign Origin browser request rejected', '/api/admin-auth/me', { ...post, origin: 'http://localhost:5175', cookie, expected: 403 });
  for (const [label, token] of [['root', v0Root], ['dealer', v0Dealer]]) {
    await call(`v0 ${label} credential rejected by v1 token exchange`, '/api/admin-auth/login/token', { ...post, body: { token }, expected: 401 });
    await call(`v0 ${label} credential rejected by v1 business`, '/admin/v1/product/overview', { token, expected: 401 });
  }
  for (const [label, token] of [['root', v1Root], ['session', dealerSession]]) {
    await call(`v1 ${label} credential rejected by real Python`, '/api/bootstrap', { base: 'http://127.0.0.1:19190', token, expected: 401 });
    await call(`v1 ${label} credential rejected by v0 Vite bootstrap`, '/business-targets/v0/auth/bootstrap', { token, expected: 401 });
    await call(`v1 ${label} credential rejected by v0 Node business`, '/business-targets/v0/product/session', { token, expected: 401 });
  }
  await call('v1 cookie cannot authenticate v0 bootstrap', '/business-targets/v0/auth/bootstrap', { cookie, expected: 401 });
  await call('v1 cookie cannot authenticate v0 business', '/business-targets/v0/product/session', { cookie, expected: 401 });
  const old = await call('v0 genuine dealer accepted with v1 cookie present', '/business-targets/v0/product/session', { token: v0Dealer, cookie });
  assert.equal(old.data.role, 'dealer');
  assert.equal(old.cookie, null);
  const logout = await call('v1 password session logout', '/api/admin-auth/logout', { ...post, token: dealerSession, cookie });
  assert.match(logout.cookie, /Max-Age=0/);
  sessions.delete(dealerSession);
  await call('v1 logged-out Bearer rejected', '/api/admin-auth/me', { token: dealerSession, expected: 401 });
  await call('v1 logged-out business rejected', '/admin/v1/product/overview', { token: dealerSession, expected: 401 });
  const revoked = await call('v1 stale restore cookie rejected and cleared', '/api/admin-auth/me', { ...post, cookie, expected: 401 });
  assert.match(revoked.cookie, /Max-Age=0/);
  const fresh = await call('v1 root Token exchanges for real session', '/api/admin-auth/login/token', { ...post, body: { token: v1Root } });
  sessions.add(fresh.data.session_token);
  await call('v1 root session real business overview', '/admin/v1/product/overview', { token: fresh.data.session_token });
  await call('v1 root session logout', '/api/admin-auth/logout', { ...post, token: fresh.data.session_token, cookie: fresh.cookie.split(';')[0] });
  sessions.delete(fresh.data.session_token);
  // The v0 UI intentionally drops its long-term Token without a revoke call.
  await call('v0 long-term dealer remains valid after independent v1 logout', '/business-targets/v0/product/session', { token: v0Dealer });
  await call('v0 proxy exposes no logout or revoke operation', '/business-targets/v0/auth/logout', { method: 'POST', token: v0Dealer, expected: 403 });
  await call('v0 blocked logout does not revoke long-term Token', '/business-targets/v0/product/session', { token: v0Dealer });
  const report = {
    at: new Date().toISOString(), results,
    assertions: ['v0 and v1 independently generated local root credentials', 'password and Token login use real v1 authentication and real business overview', 'HttpOnly SameSite=Strict Path=/api/admin-auth; cookie name scoped by origin', 'restore preserves absolute expiry; logout revokes current v1 session', 'v0 proxy needs explicit Bearer, emits no cookie, and disallows logout endpoint'],
    limitations: ['No real SMS sent; SMS provider delivery not tested', 'HTTP Cookie header is deliberately injected for boundary tests; browser Path enforcement and version-switch lifecycle require browser acceptance', 'v0 logout is browser credential disposal, not server revocation; script checks server policy, browser checks disposal', 'No production access, deployment, full management acceptance or external upstream acceptance'],
  };
  writeFileSync(`${root}/.runtime/business-v0-local/v1-isolation-verification.json`, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(report, null, 2));
} finally {
  for (const token of sessions) await fetch(ui + '/api/admin-auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
}
