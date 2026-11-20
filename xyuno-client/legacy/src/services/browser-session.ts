export interface BrowserSession { account_id: string; csrf_token: string }
let active: { key: string; csrf: string } | undefined;
export function installBrowserSession(session: BrowserSession) {
  if (!session.account_id || !session.csrf_token) throw new Error('登录响应无效，请重试。');
  active = { key: `session:${session.account_id}:${crypto.randomUUID()}`, csrf: session.csrf_token };
  return active.key;
}
export function browserSessionHeaders(key?: string): Record<string, string> {
  if (!active || (key && active.key !== key)) throw new Error('登录状态已变化，请重新操作。');
  return { 'X-CSRF-Token': active.csrf };
}
export function clearBrowserSession(key?: string) { if (!key || active?.key === key) active = undefined; }
export const usesBrowserSession = (key: string) => key.startsWith('session:');
