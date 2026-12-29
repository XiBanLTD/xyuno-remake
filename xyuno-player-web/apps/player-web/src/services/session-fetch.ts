import { playerFetch } from '../../../../packages/web-shared/src/services/player-platform';
import { appPath } from '../../../../packages/web-shared/src/paths';
import { browserSessionHeaders } from '../../../../packages/web-shared/src/services/browser-session';

/** Fetch an /api/v1 path with the browser session's CSRF header. Writes get an idempotency key. */
export function sessionFetch(owner: string) {
  return (path: string, init: RequestInit = {}) => {
    if (!path.startsWith('/api/v1/')) throw new Error('无效接口地址。');
    const headers = new Headers(init.headers);
    for (const [key, value] of Object.entries(browserSessionHeaders(owner))) headers.set(key, value);
    if (init.method && init.method !== 'GET') {
      if (!headers.has('idempotency-key')) headers.set('idempotency-key', crypto.randomUUID());
      if (!init.body) init = { ...init, body: '{}' };
      if (!headers.has('content-type')) headers.set('content-type', 'application/json');
    }
    return playerFetch(appPath(path), { ...init, credentials: 'same-origin', cache: 'no-store', headers });
  };
}
