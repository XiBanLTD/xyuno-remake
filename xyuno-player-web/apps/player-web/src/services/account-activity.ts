import { playerFetch, playerPlatform } from '../../../../packages/web-shared/src/services/player-platform';
import { appPath } from '../../../../packages/web-shared/src/paths';
import { browserSessionHeaders, sessionRevoked, usesBrowserSession } from '../../../../packages/web-shared/src/services/browser-session';

export type ActivityReport = {
  visit_id: string;
  sequence: number;
  active_ms: number;
  active: boolean;
};
// Page lifecycle owns this tracker; no server time is extrapolated after a heartbeat.
export function trackAccountActivity(
  send: (report: ActivityReport) => Promise<unknown>,
  env: { now?: () => number; doc?: Document; win?: Window } = {},
) {
  const doc = env.doc || document,
    win = env.win || window,
    now = env.now || (() => performance.now());
  let visit = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join(''),
    sequence = 0,
    previous = now(),
    interaction = previous,
    pending = 0;
  let foreground = doc.visibilityState === 'visible' && doc.hasFocus(),
    busy = false,
    stopped = false;
  const sample = () => {
    const time = now();
    if (foreground)
      pending += Math.max(0, Math.min(time, interaction + 300000) - previous);
    previous = time;
  };
  const flush = () => {
    sample();
    if (stopped || busy) return;
    const active = foreground && now() - interaction < 300000;
    if (!active && !pending && sequence > 0) return;
    const report = {
      visit_id: visit,
      sequence: sequence++,
      active_ms: Math.min(120000, Math.floor(pending)),
      active,
    };
    pending = 0;
    busy = true;
    void send(report)
      .catch(() => {
        // After an uncertain/failed request establish a fresh baseline; never
        // replay an unbounded offline interval or disrupt the user's workflow.
        visit = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
          byte.toString(16).padStart(2, '0'),
        ).join('');
        sequence = 0;
        pending = 0;
        previous = now();
      })
      .finally(() => {
        busy = false;
      });
  };
  const interact = () => {
    sample();
    interaction = now();
  };
  const visibility = () => {
    sample();
    const next = doc.visibilityState === 'visible' && doc.hasFocus();
    if (next && !foreground) interaction = now();
    foreground = next;
    flush();
  };
  const hide = () => {
    sample();
    foreground = false;
    flush();
  };
  for (const type of ['pointerdown', 'keydown', 'input', 'scroll'])
    doc.addEventListener(type, interact, { capture: true, passive: true });
  doc.addEventListener('visibilitychange', visibility);
  win.addEventListener('focus', visibility);
  win.addEventListener('blur', hide);
  win.addEventListener('pagehide', hide);
  win.addEventListener('pageshow', visibility);
  const timer = win.setInterval(flush, 30000);
  flush();
  return () => {
    stopped = true;
    win.clearInterval(timer);
    for (const type of ['pointerdown', 'keydown', 'input', 'scroll'])
      doc.removeEventListener(type, interact, true);
    doc.removeEventListener('visibilitychange', visibility);
    win.removeEventListener('focus', visibility);
    win.removeEventListener('blur', hide);
    win.removeEventListener('pagehide', hide);
    win.removeEventListener('pageshow', visibility);
  };
}
function activityPath(path:string) {
  const revision=playerPlatform?.updates?.revision;
  return appPath(path+(revision===undefined?'':(path.includes('?')?'&':'?')+'apk_rev='+revision));
}
export function startAccountActivity(key: string, hint?: (cursor: unknown) => void) {
  let stopped = false;
  const stop = trackAccountActivity(async (body) => {
    const response = await playerFetch(activityPath('/api/v1/account/activity' + (hint && body.active ? '?social_hint=1' : '')), {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      headers: {
        ...(usesBrowserSession(key)
          ? browserSessionHeaders(key)
          : { Authorization: 'Bearer ' + key }),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 401 && usesBrowserSession(key)) {
      const result = await response.json();
      if (!stopped && result?.error?.code === 'session_expired') sessionRevoked(key);
    }
    if (!response.ok) throw new Error('Activity unavailable');
    const updates=playerPlatform?.updates;
    if ((hint && body.active) || updates?.revision!==undefined) {
      const result = await response.json().catch(() => undefined);
      if (!stopped && body.active) hint?.(result?.event_cursor);
      updates?.heartbeat(result?.android_update);
    }
  });
  return () => { stopped = true; stop(); };
}

export function startGuestActivity() {
  let presence = '';
  try { presence = localStorage.getItem('xinyuzhou2:guest-presence') || ''; } catch { /* private mode */ }
  if (!/^[a-zA-Z0-9-]{16,80}$/.test(presence)) {
    presence = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    try { localStorage.setItem('xinyuzhou2:guest-presence', presence); } catch { /* best effort */ }
  }
  return trackAccountActivity(async report => {
    const response = await playerFetch(activityPath('/api/v1/presence'), {
      method: 'POST', credentials: 'same-origin', keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ presence_id: presence, active_session: report.active, voice_playing: false }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('Presence unavailable');
    const updates=playerPlatform?.updates;
    if (updates?.revision!==undefined)
      updates.heartbeat((await response.json().catch(()=>undefined))?.android_update);
  });
}
