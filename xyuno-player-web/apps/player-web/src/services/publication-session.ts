import { shallowRef, watch } from 'vue';
import { app, businessClient, copyPublication, openSession, navigate, replaceRoute, uid } from '../../../../packages/web-shared/src/store';
import type { Session } from '../../../../packages/contracts/types';
import { isConversationUnavailable } from '../../../../packages/web-shared/src/services/error-feedback';

const pending = new Map<string, Promise<Session | undefined>>();
type Opening = { owner: string; routeId: string; name: string; cover?: string; imageId?: string; kind: 'role' | 'story'; error: string; sessionId?: string };
export const openingPublication = shallowRef<Opening>();
watch(() => [app.key, app.route.id, openingPublication.value], () => {
  const state = openingPublication.value;
  if (!state) return;
  if (state.owner !== app.key) { openingPublication.value = undefined; return; }
  if (state.routeId === app.route.id && state.sessionId)
    replaceRoute({ page: state.kind === 'role' ? 'chatRoom' : 'reader', id: state.sessionId });
});

export function enterPublicationSession(entry: { id: string; name: string; cover?: string; imageId?: string; kind: 'role' | 'story' }) {
  if (openingPublication.value?.owner === app.key && openingPublication.value.routeId === app.route.id) return;
  const state: Opening = { ...entry, owner: app.key, routeId: 'opening_' + uid(), error: '' };
  const client = businessClient();
  openingPublication.value = state;
  const page = entry.kind === 'role' ? 'chatRoom' : 'reader';
  navigate({ page, id: state.routeId });
  const current = () => state.owner === app.key && client === businessClient() && openingPublication.value === state;
  void startPublicationSession(entry.id, entry.kind).then(session => {
    if (!current()) return;
    if (!session) throw new Error('会话未能建立，请返回发现后重试。');
    // Completion may happen after Back. Do not pull the user away; Forward
    // into this temporary entry can still resolve to the accepted conversation.
    openingPublication.value = { ...state, sessionId: session.id };
  }).catch(error => {
    if (current()) openingPublication.value = { ...state, error: isConversationUnavailable(error)
      ? '这个角色暂时无法对话。' : error instanceof Error ? error.message : '会话未能建立，请返回发现后重试。' };
  });
}
// Ordinary chat resumes the latest conversation for this publication. Only an
// explicit New Conversation creates another session. Keep existing snapshots.
export function startPublicationSession(publicationId: string, kind: 'role' | 'story', storyId?: string) {
  const owner = app.key, client = businessClient();
  const key = JSON.stringify([owner, publicationId, kind,storyId]);
  const existing = pending.get(key);
  if (existing) return existing;
  const task = (async () => {
    if (app.busy || app.connecting) throw new Error('当前操作尚未完成，请稍后再开启会话。');
    const copies = client ? [...client.works.values()].filter(work => work.source_publication_id === publicationId
      && work.kind === (kind === 'role' ? 'character' : 'story')) : [];
    const ids = new Set(copies.map(work => work.client_ref || work.id));
    const session = app.data.sessions.filter(session => ids.has(session.contentId))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    if (!storyId && session) return openSession(session.contentId, session.kind, false);
    // An unused copy may predate a new approved presentation. Only resume actual sessions.
    const work = await copyPublication(publicationId);
    if (owner !== app.key || client !== businessClient()) return;
    return openSession(work.client_ref || work.id, work.kind === 'character' ? 'role' : 'story', false,storyId);
  })();
  pending.set(key, task);
  void task.finally(() => { if (pending.get(key) === task) pending.delete(key); }).catch(() => {});
  return task;
}
