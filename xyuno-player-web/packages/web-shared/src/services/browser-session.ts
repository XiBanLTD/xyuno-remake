import { randomId } from './random-id';

export interface BrowserSession { account_id: string; csrf_token: string }
let active: { key: string; csrf: string; owner: string } | undefined;
export function installBrowserSession(session: BrowserSession) {
  if (!session.account_id || !session.csrf_token) throw new Error('登录响应无效，请重试。');
  active = { key: `session:${session.account_id}:${randomId()}`, csrf: session.csrf_token, owner: session.account_id };
  return active.key;
}
export function browserSessionHeaders(key?: string): Record<string, string> {
  if (!active || (key && active.key !== key)) throw new Error('登录状态已变化，请重新操作。');
  return { 'X-CSRF-Token': active.csrf };
}
export function clearBrowserSession(key?: string) { if (!key || active?.key === key) active = undefined; }
export const usesBrowserSession = (key: string) => key.startsWith('session:');

export function sessionRevoked(key: string) {
  if (active?.key === key) window.dispatchEvent(new Event('xyuno-session-revoked'));
}

// Keep the login identity of the initiating request, even on same-account relogin.
export function captureBrowserSession() {
  const key = active?.key;
  return {
    current: (owner: string) => !!key && active?.key === key && active.owner === owner,
    revoke: () => { if (key) sessionRevoked(key); },
  };
}
