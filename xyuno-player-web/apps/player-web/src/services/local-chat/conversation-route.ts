import { playerFetch } from '../../../../../packages/web-shared/src/services/player-platform';
import { appPath } from '../../../../../packages/web-shared/src/paths';
import { browserSessionHeaders, usesBrowserSession } from '../../../../../packages/web-shared/src/services/browser-session';

export function localConversationFetch(owner:string) {
  return (path:string, init:RequestInit = {}) => {
    if (!path.startsWith('/api/v1/')) throw new Error('无效接口地址。');
    const headers = new Headers(init.headers);
    const auth = usesBrowserSession(owner) ? browserSessionHeaders(owner) : { Authorization:'Bearer ' + owner };
    for (const [key, value] of Object.entries(auth)) headers.set(key, value);
    if (init.method && init.method !== 'GET') {
      if (!headers.has('idempotency-key')) headers.set('idempotency-key', crypto.randomUUID());
      if (!init.body) init = { ...init, body:'{}' };
      if (!headers.has('content-type')) headers.set('content-type','application/json');
    }
    return playerFetch(appPath(path), { ...init, credentials:'same-origin', cache:'no-store', headers });
  };
}
