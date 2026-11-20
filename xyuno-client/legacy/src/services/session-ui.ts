import { browserCache, cacheEntries, cacheTabId } from './browser-cache';
const prefix = 'xinyuzhou2:session-ui:';
const recovered = new Map<string, Record<string, string>>();
type ComposerEntry = { text: string; at: number };
const composerEntries = new Map<string, Record<string, ComposerEntry>>();

export async function prepareComposer(accountId: string) {
  const base = prefix + accountId + ':composer:';
  const rows = await cacheEntries(base);
  const own = base + cacheTabId();
  const merged: Record<string, ComposerEntry> = {};
  for (const row of rows) {
    const copy = JSON.parse(row.value);
    const entries: Record<string, ComposerEntry> = copy.entries || Object.fromEntries(
      Object.entries(copy.drafts || {}).map(([id, text]) => [id, { text, at: copy.at || 0 }]),
    );
    for (const [id, entry] of Object.entries(entries))
      if (!merged[id] || entry.at >= merged[id].at) merged[id] = entry;
  }
  // Migrate the old session-only input once. New records include explicit
  // empty text, so a sent/deleted draft cannot reappear from an older tab.
  if (!rows.some(row => row.key === own)) {
    let current: string | null = null;
    try { current = sessionStorage.getItem(prefix + accountId + ':composer'); } catch { /* IDB remains usable */ }
    if (current !== null) {
      for (const [id, text] of Object.entries(JSON.parse(current)))
        if (typeof text === 'string') merged[id] = { text, at: Date.now() };
      await browserCache.setItem(own, JSON.stringify({ entries: merged }));
    }
  }
  composerEntries.set(accountId, merged);
  recovered.set(accountId, Object.fromEntries(Object.entries(merged).map(([id, entry]) => [id, entry.text])));
}

// Transient UI state belongs to an authenticated account, never to a raw SK.
export function readSessionUi<T>(
  accountId: string,
  section: string,
  fallback: T,
): T {
  if (!accountId) return fallback;
  if (section === 'composer' && recovered.has(accountId)) return recovered.get(accountId) as T;
  try {
    const value = JSON.parse(
      sessionStorage.getItem(prefix + accountId + ':' + section) || 'null',
    );
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value
      : fallback;
  } catch {
    return fallback;
  }
}

export function writeSessionUi(
  accountId: string,
  section: string,
  value: unknown,
) {
  if (!accountId) return;
  if (section === 'composer') {
    const copy = JSON.parse(JSON.stringify(value)) as Record<string, string>;
    const entries = composerEntries.get(accountId) || {};
    for (const id of new Set([...Object.keys(entries), ...Object.keys(copy)])) {
      const text = copy[id] || '';
      if (entries[id]?.text !== text) entries[id] = { text, at: Date.now() };
    }
    composerEntries.set(accountId, entries);
    recovered.set(accountId, copy);
    void browserCache.setItem(prefix + accountId + ':composer:' + cacheTabId(), JSON.stringify({ entries })).catch(() => {
      window.dispatchEvent(new CustomEvent('xinyuzhou2:cache-error', { detail: accountId }));
    });
  }
  try {
    sessionStorage.setItem(
      prefix + accountId + ':' + section,
      JSON.stringify(value),
    );
  } catch {
    /* A disabled/full browser cache must not break cloud operations. */
  }
}

export function clearSessionUi(accountId: string, section: string) {
  if (!accountId) return;
  try { sessionStorage.removeItem(prefix + accountId + ':' + section); } catch { /* A disabled cache must not break navigation. */ }
}

export function clearAccountUi(accountId: string) {
  if (!accountId) return;
  recovered.delete(accountId);
  composerEntries.delete(accountId);
  void cacheEntries(prefix + accountId + ':').then(rows => Promise.all(rows.map(row => browserCache.removeItem(row.key)))).catch(() => {});
  try {
    for (const key of Object.keys(sessionStorage))
      if (
        key.startsWith(prefix + accountId + ':') ||
        key.startsWith('xinyuzhou2:product-draft:' + accountId + ':')
      )
        sessionStorage.removeItem(key);
  } catch {
    /* The account has already been deleted on the server. */
  }
}
