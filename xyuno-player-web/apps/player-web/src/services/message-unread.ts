import { reactive } from 'vue';
import { app, businessClient } from '../../../../packages/web-shared/src/store';
import { socialRefreshInterval, watchVisibleRefresh } from './visible-refresh';
import { v1UnreadCounts, v1UnreadProbe } from './v1-unread';

const empty = { like: 0, collection: 0, discussion: 0, follows: 0, system: 0 };
export const messageUnread = reactive({ ...empty });
export type NoticeTab = 'like' | 'collection' | 'discussion';
let request = 0;
let hasSummary = false;
let cursor: string | undefined;

export function clearMessageUnread() {
  request++;
  hasSummary = false;
  cursor = undefined;
  Object.assign(messageUnread, empty);
}

export async function refreshMessageUnread() {
  const client = businessClient(), owner = app.key;
  if (!client || !owner || document.hidden) return;
  const attempt = ++request;
  try {
    // An earlier read can predate another window's receipt even at the same cursor.
    const { unread, event_cursor } = await client.inbox('summary', { revalidate: true });
    const [comments, follows] = await Promise.all(['comments', 'follows'].map(category =>
      client.read(v1UnreadProbe(category))));
    if (request !== attempt || owner !== app.key || client !== businessClient()) return;
    const counts = v1UnreadCounts(unread, comments, follows);
    if (!Object.values(counts).every(n => Number.isSafeInteger(n) && n >= 0)) return;
    Object.assign(messageUnread, counts);
    hasSummary = true;
    cursor = typeof event_cursor === 'string' && /^\d+$/.test(event_cursor) ? event_cursor : undefined;
  } catch { /* Keep the last confirmed counts, including a genuine zero. */ }
}

export function activityHint(next: unknown) {
  if (cursor !== undefined && typeof next === 'string' && /^\d+$/.test(next) &&
      BigInt(next) > BigInt(cursor) && !document.hidden) {
    void refreshMessageUnread();
  }
}

// Ordinary pages have no periodic reader. A dedicated page owns its wake-up
// while mounted so the navigation bar does not start a second request.
let pageOwner: symbol | undefined;
const joinInbox = () => businessClient()?.invalidateInbox() ?? false;

export function watchUnreadResume() {
  const key = app.key;
  const current = () => !pageOwner && app.key === key;
  return watchVisibleRefresh(async () => {
    if (current()) await refreshMessageUnread();
  }, undefined, undefined, () => current() && joinInbox());
}

export function watchMessageHome() {
  return watchSocialPage(undefined, () => !hasSummary);
}

export function watchSocialPage(refresh?: () => Promise<void>, repeat = () => false) {
  const token = Symbol();
  pageOwner = token;
  const key = app.key;
  const current = () => token === pageOwner && key === app.key && !document.hidden;
  const stop = watchVisibleRefresh(async () => {
    if (!current()) return;
    if (refresh) await refresh();
    // Receipts from another tab need not produce any new event.
    if (current()) await refreshMessageUnread();
  }, socialRefreshInterval, () => current() && repeat(),
    refresh ? undefined : () => current() && joinInbox());
  return () => {
    stop();
    if (pageOwner === token) pageOwner = undefined;
  };
}
