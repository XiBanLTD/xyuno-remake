import { reactive } from 'vue';
import { appPath } from '../paths';

// Preview flag is not authentication. Only store.connect validates a bound SK.
const key = 'xinyuzhou2:local-test-session';
const host = location.hostname;
const octets = host.split('.').map(Number);
const privateIp = /^(\d{1,3}\.){3}\d{1,3}$/.test(host) && octets.every(n => n <= 255) &&
  (octets[0] === 127 || octets[0] === 10 || (octets[0] === 192 && octets[1] === 168) ||
    (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31));
export const localTestAllowed = host === 'localhost' || host === '[::1]' || privateIp;
export const localTestEntry = localTestAllowed && new URLSearchParams(location.search).get('test') === 'local';
const entryGrant = localTestEntry ? new URLSearchParams(location.hash.split('?')[1] || '').get('grant') : null;
function saved() {
  try { return localTestAllowed && localStorage.getItem(key) === 'preview-v1'; } catch { return false; }
}
export const localTestSession = reactive({ active: localTestEntry || saved(), error: '' });
if (localTestEntry) {
  try { localStorage.setItem(key, 'preview-v1'); } catch { /* Current-tab preview remains usable. */ }
  // Consume the entry flag so exiting preview stays exited after a refresh.
  const url = new URL(location.href);
  url.searchParams.delete('test');
  if (entryGrant) url.hash = location.hash.split('?')[0];
  history.replaceState(history.state, '', url);
}
export async function resolveLocalTestKey(): Promise<string> {
  if (!localTestSession.active) return '';
  try {
    const response = await fetch(appPath('/app2-api/local-test-session'), {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...(entryGrant ? { 'X-Local-Test-Grant': entryGrant } : {}) },
      body: '{}', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
      if (entryGrant) localTestSession.error = '测试入口绑定失败，请使用有效的私密入口重试。';
      return '';
    }
    const data = await response.json();
    return typeof data.key === 'string' ? data.key : '';
  } catch {
    localTestSession.error = '测试账号暂时无法连接，请检查网络后刷新。';
    return '';
  }
}
export function leaveLocalTest() {
  try { localStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
  localTestSession.active = false;
}
