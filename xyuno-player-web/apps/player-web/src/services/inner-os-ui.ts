import { readSessionUi, writeSessionUi } from '../../../../packages/web-shared/src/services/session-ui';

// Shared by inline/fullscreen panels. Raw SKs are only used for the in-memory
// fallback; browser storage uses the authenticated account ID.
const opened = new Map<string, string[]>();
export function readInnerOsOpen(owner: string, session: string, account: string) {
  const saved = readSessionUi<Record<string, string[]>>(account, 'inner-os', {});
  const ids = saved[session] || opened.get(owner + ':' + session) || [];
  return new Set(Array.isArray(ids) ? ids.filter(id => typeof id === 'string').slice(-200) : []);
}
export function writeInnerOsOpen(owner: string, session: string, account: string, ids: Set<string>) {
  const values = [...ids].slice(-200);
  opened.set(owner + ':' + session, values);
  if (opened.size > 100) opened.delete(opened.keys().next().value!);
  const saved = readSessionUi<Record<string, string[]>>(account, 'inner-os', {});
  delete saved[session];
  saved[session] = values;
  writeSessionUi(account, 'inner-os', Object.fromEntries(Object.entries(saved).slice(-100)));
}
