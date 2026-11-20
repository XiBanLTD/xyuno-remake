import { CHAT_INPUT_LIMIT } from '../shared/context-policy.mjs';
import { parseCreatorJSON } from '../shared/creator-ai.mjs';
import { reactive, watch } from 'vue';
import { resolveLocalTestKey } from './services/local-test-session';
import { applyPlatformTheme } from './services/platform-theme';
import { isSaveFailure, ownSaveFailure } from './services/error-feedback';
import type {
  Capabilities,
  Configuration,
  Message,
  RoleCard,
  Session,
  Story,
  Target,
  Workspace,
} from './types';
import { emptyWorkspace, builtInStories } from './catalog';
import { allRoutes, routeFamily } from './routes';
import { GatewayApi } from './services/api';
import { ChatConnection } from './services/chat';
import { BusinessWorkspace, isUncertainResponse, type WorkSaveIssue } from './services/business';
import { BusinessEvents, opusBase64 } from './services/business-events';
import { CHARACTER_CARD_LIMIT, characterCardCharacters } from '../shared/work-budget.mjs';
import { presentationInitialValues, renderPresentation, type RenderPresentationOptions } from '../shared/role-presentation.mjs';
import { plainProse } from '../shared/semantic-prose.mjs';
import { parseInnerOs } from '../shared/inner-os.mjs';
import { characterNameOf, characterExtensionsPrompt, CHARACTER_REPLY_STYLE } from '../shared/character-contract.mjs';
import { effectivePureChat, pureChatPrompt } from '../shared/pure-chat.mjs';
import { prepareComposer, readSessionUi, writeSessionUi } from './services/session-ui';
import { browserCache, cacheEntries, cacheKeys, cacheTabId, migrateWorkspaceCache } from './services/browser-cache';
import { migrateLegacyCache } from './services/legacy-cache';
import { emailAuthRequest } from './services/email-auth';
import { installBrowserSession, clearBrowserSession, type BrowserSession } from './services/browser-session';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
export const uid = () =>
  globalThis.crypto?.randomUUID?.() ||
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const n = (Math.random() * 16) | 0;
    return (c === 'x' ? n : (n & 3) | 8).toString(16);
  });
const now = () => new Date().toISOString();
function stored(key: string, fallback = '') {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}
function keep(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    notify('浏览器无法保存本机副本，请导出重要内容。');
  }
}
// Retired feed links remain compatible, but only discovery is exposed.
const visibleTarget = (target: Target): Target =>
  ['homeCore', 'follow'].includes(target.page) ? { page: 'discover' } : target;
const routeFromHash = (initial = false): Target => {
  let [path, query] = location.hash.slice(1).split('?');
  // Local visual preview replays on reload only, never on Back/Forward.
  if (initial && new URLSearchParams(location.search).get('preview') === 'splash') {
    path = 'splash'; query = '';
  }
  const p = new URLSearchParams(query);
  return visibleTarget({
    // A bare app URL opens the brand welcome page. Existing deep links and
    // invalid-link recovery retain their destinations.
    page: allRoutes.has(path) ? path : path ? 'discover' : 'splash',
    id: p.get('id') || undefined,
    tab: p.get('tab') || undefined,
    entry: p.get('entry') === 'latest' ? 'latest' : p.get('entry') === 'top' ? 'top' : undefined,
    draft: p.get('draft') === '1' ? true : undefined,
  });
};
export const app = reactive({
  data: emptyWorkspace(),
  route: routeFromHash(true),
  authenticated: false,
  connecting: false,
  key: '',
  busy: false,
  busyLabel: '',
  error: '',
  toast: '',
  saveState: '',
  saveError: '',
  workSaveIssues: [] as WorkSaveIssue[],
  cacheError: '',
  recoveryAvailable: false,
  saveRetrying: false,
  capabilities: {} as Capabilities,
  configurations: [] as Configuration[],
  defaultConfiguration: '',
  currentSessionId: '',
  partial: '',
  audioStatus: '',
  sheet: '',
  selectedMessageId: '',
  authOpen: false,
  revision: 0,
  ready: false,
  businessMode: false,
  search: '',
  drafts: {} as Record<string, string>,
});
let api: GatewayApi | undefined,
  connection: ChatConnection | undefined,
  helper: ChatConnection | undefined;
let toastTimer: ReturnType<typeof setTimeout>,
  saveTail = Promise.resolve(),
  identity = 0,
  connectionEpoch = 0;
let unconfirmedSave:
  | { owner: number; revision: number; writeId: string; snapshot: Workspace }
  | undefined;
type NavigationEntry = { target: Target; scroll: number };
const navStack: NavigationEntry[] = [];
const navigationStateKey = 'xinyuzhou2Navigation';
let navigationScope = uid();
let navigationEntryId = uid();
const navigationScroll = new Map<string, number>();
let pendingPageScroll: { target: Target; scroll: number; expiresAt?: number } | undefined;
let historyNavigationPending = false;
let queuedNavigation: Target | undefined;
let uiAccount = '';
let messageListScroll = 0;
let inboxConversationEntry = false;
watch(() => app.drafts, (drafts) => {
  if (!uiAccount) return;
  const sessionIds = new Set(app.data.sessions.map((session) => session.id));
  writeSessionUi(uiAccount, 'composer', Object.fromEntries(Object.entries(drafts).filter(([id, text]) => sessionIds.has(id) && typeof text === 'string' && text.length)));
}, { deep: true, flush: 'sync' });
const targetKey = (target: Target) =>
  JSON.stringify([target.page, target.id || '', target.tab || '', target.draft ? 'draft' : 'saved']);
function routeUrl(target: Target) {
  const query = new URLSearchParams();
  if (target.id) query.set('id', target.id);
  if (target.tab) query.set('tab', target.tab);
  if (target.entry) query.set('entry', target.entry);
  if (target.draft) query.set('draft', '1');
  return '#' + target.page + (query.size ? '?' + query : '');
}
const scrollTop = () =>
  document.querySelector<HTMLElement>('[data-scroll-root]')?.scrollTop ??
  window.scrollY;
function navigationState(scroll = 0) {
  return {
    ...history.state,
    [navigationStateKey]: { scope: navigationScope, id: navigationEntryId, stack: clone(navStack), scroll },
  };
}
function resetNavigation() {
  navStack.length = 0;
  navigationScope = uid();
  navigationEntryId = uid();
  navigationScroll.clear();
  messageListScroll = 0;
  inboxConversationEntry = false;
  pendingPageScroll = undefined;
  historyNavigationPending = false;
  queuedNavigation = undefined;
  history.replaceState(navigationState(scrollTop()), '');
}
// Both browser Back and in-app Back use the same history entries. Each entry
// carries its own parent stack and scroll position, including for guest visits.
history.scrollRestoration = 'manual';
if (routeFamily(app.route.page) === 'conversation') {
  // A fresh conversation deep link also needs a same-document Back target.
  history.replaceState(navigationState(), '', '#messages');
  navStack.push({ target: { page: 'messages' }, scroll: 0 });
  navigationEntryId = uid();
  inboxConversationEntry = true;
  history.pushState(navigationState(), '', routeUrl(app.route));
} else history.replaceState(navigationState(), '', routeUrl(app.route));
function rememberPageScroll(saveHistory = false) {
  if (pendingPageScroll) return;
  if (app.route.page === 'messages') messageListScroll = scrollTop();
  navigationScroll.set(navigationEntryId, scrollTop());
  // Avoid replaceState on each scroll frame: mobile browsers rate-limit history
  // writes. The in-memory position also covers native Back/Forward transitions.
  if (saveHistory) history.replaceState(navigationState(scrollTop()), '');
  if (!uiAccount) return;
  const positions = readSessionUi<Record<string, number>>(uiAccount, 'scroll', {});
  positions[targetKey(app.route)] = scrollTop();
  writeSessionUi(uiAccount, 'scroll', Object.fromEntries(Object.entries(positions).slice(-100)));
}
let scrollFrame = 0;
document.addEventListener?.('scroll', () => {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => { scrollFrame = 0; rememberPageScroll(); });
}, { capture: true, passive: true });
window.addEventListener('pagehide', () => rememberPageScroll(true));
function setRoute(target: Target, replace = false) {
  target = visibleTarget(target);
  app.route = { ...target };
  const url = routeUrl(target);
  navigationEntryId = uid();
  history[replace ? 'replaceState' : 'pushState'](navigationState(), '', url);
  pendingPageScroll = { target: clone(target), scroll: 0 };
  requestAnimationFrame(restorePageScroll);
  app.sheet = '';
}
export function navigate(target: Target | string, id?: string) {
  const t = visibleTarget(typeof target === 'string' ? { page: target, id } : target);
  if (!allRoutes.has(t.page)) {
    notify('这个入口尚未开放。');
    return;
  }
  if (historyNavigationPending) {
    queuedNavigation = clone(t);
    return;
  }
  if (targetKey(t) === targetKey(app.route)) {
    pendingPageScroll = undefined;
    const root = document.querySelector<HTMLElement>('[data-scroll-root]');
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 'instant' : 'smooth';
    (root || window).scrollTo({ top: 0, behavior });
    app.sheet = '';
    return;
  }
  const position = pendingPageScroll && targetKey(pendingPageScroll.target) === targetKey(app.route)
    ? pendingPageScroll.scroll : scrollTop();
  rememberPageScroll(true);
  pendingPageScroll = undefined;
  // Inbox/conversation is one replaceable entry. Repeated opening/returning
  // never accumulates duplicate inbox entries in the browser's history.
  const fromInbox = app.route.page === 'messages' && routeFamily(t.page) === 'conversation';
  const reuseInbox = fromInbox && inboxConversationEntry;
  if (!reuseInbox) navStack.push({ target: clone(app.route), scroll: position });
  if (fromInbox) inboxConversationEntry = true;
  setRoute(t, reuseInbox);
}
export function back() {
  if (routeFamily(app.route.page) === 'conversation') { returnToMessageList(); return; }
  if (historyNavigationPending) return;
  rememberPageScroll(true);
  if (navStack.length && history.state?.[navigationStateKey]?.scope === navigationScope) {
    historyNavigationPending = true;
    history.back();
    return;
  }
  navStack.length = 0;
  setRoute({ page: 'discover' }, true);
}
// Resolve a temporary opening screen without adding another Back destination.
export function returnToMessageList(force = false) {
  if (!force && app.route.page === 'messages') return;
  if (!force) rememberPageScroll(true);
  historyNavigationPending = false;
  queuedNavigation = undefined;
  (document.activeElement as HTMLElement | null)?.blur();
  const remembered = readSessionUi<Record<string, number>>(uiAccount, 'scroll', {})[targetKey({ page: 'messages' })];
  const position = remembered ?? messageListScroll;
  while (navStack.length && (navStack.at(-1)!.target.page === 'messages' || routeFamily(navStack.at(-1)!.target.page) === 'conversation')) navStack.pop();
  setRoute({ page: 'messages' }, true);
  pendingPageScroll = { target: { page: 'messages' }, scroll: position };
  restorePageScroll();
}
export function replaceRoute(target: Target) {
  // Lazy opening/splash completion belongs to the entry being left. It must
  // not replace the Back destination when its asynchronous result arrives.
  if (historyNavigationPending) return;
  if (allRoutes.has(target.page)) setRoute(target, true);
}
export function restorePageScroll() {
  const pending = pendingPageScroll;
  if (!pending || targetKey(pending.target) !== targetKey(app.route)) return;
  requestAnimationFrame(() => {
    if (
      pendingPageScroll !== pending ||
      targetKey(pending.target) !== targetKey(app.route)
    )
      return;
    const root = document.querySelector<HTMLElement>('[data-scroll-root]');
    const maximum = root ? root.scrollHeight - root.clientHeight : document.documentElement.scrollHeight - window.innerHeight;
    pending.expiresAt ??= Date.now() + 5000;
    if (maximum < pending.scroll - 1 && Date.now() < pending.expiresAt) {
      setTimeout(() => { if (pendingPageScroll === pending) restorePageScroll(); }, 100);
      return;
    }
    pendingPageScroll = undefined;
    if (root) root.scrollTop = pending.scroll;
    else window.scrollTo({ top: pending.scroll, behavior: 'instant' });
  });
}
window.addEventListener('popstate', (event) => {
  const leavingConversation = routeFamily(app.route.page) === 'conversation';
  historyNavigationPending = false;
  const queued = queuedNavigation;
  queuedNavigation = undefined;
  rememberPageScroll();
  app.route = routeFromHash();
  const state = event.state?.[navigationStateKey];
  const ownEntry = state?.scope === navigationScope && Array.isArray(state.stack);
  navigationEntryId = ownEntry ? state.id : uid();
  navStack.splice(0, navStack.length, ...(ownEntry ? state.stack : []));
  // A new hash/deep link also dispatches popstate, with no owned state. Only
  // traversal of an existing app entry is the native Back/Forward action.
  if (leavingConversation && state && Array.isArray(state.stack)) { inboxConversationEntry = false; returnToMessageList(true); return; }
  const remembered = readSessionUi<Record<string, number>>(uiAccount, 'scroll', {})[targetKey(app.route)];
  const position = ownEntry ? navigationScroll.get(navigationEntryId) ?? state.scroll : remembered;
  pendingPageScroll = { target: clone(app.route), scroll: typeof position === 'number' && position > 0 ? position : 0 };
  // A hash opened directly or an entry from before an account switch starts a
  // new in-app trail; its Back button must not replay another account's trail.
  if (!ownEntry || location.hash !== routeUrl(app.route))
    history.replaceState(navigationState(pendingPageScroll.scroll), '', routeUrl(app.route));
  restorePageScroll();
  app.sheet = '';
  if (queued) navigate(queued);
});
export function notify(message: string) {
  app.toast = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (app.toast = ''), 5000);
}
const memoryNotices = new WeakMap<BusinessWorkspace, Map<string, string>>();
export function notifyMemoryDiscard(s: Session) {
  const client = api?.business, notice = s.compressionNoticeId || s.memoryNoticeId;
  if (!client || !app.authenticated || app.connecting || !notice || !app.data.sessions.includes(s)) return false;
  let seen = memoryNotices.get(client);
  if (!seen) { seen = new Map(); memoryNotices.set(client, seen); }
  const section = 'memory-notice:' + s.conversationId;
  const previous = seen.get(s.conversationId) || readSessionUi(client.account.account_id, section, { id: '' }).id;
  if (previous === notice) return false;
  seen.set(s.conversationId, notice);
  writeSessionUi(client.account.account_id, section, { id: notice });
  notify(notice === s.memoryNoticeId
    ? s.memoryNoticeReason === 'compression_failed'
      ? '记忆压缩未成功，部分旧记忆已跳过，聊天原文仍保留。'
      : '记忆处理风控提示：部分记忆已丢弃，聊天原文仍保留。'
    : '记忆已压缩，聊天原文仍保留。');
  return true;
}
export function report(e: unknown) {
  if (isSaveFailure(e)) return;
  app.error = e instanceof Error ? e.message : String(e);
  notify(app.error);
}
function localName() {
  return (
    'xinyuzhou2:workspace:' +
    (app.authenticated ? String(api?.business?.account?.account_id || 'guest') : 'guest')
  );
}
const liveEditorRecovery = new Map<string, string>();
const pendingCacheClock = new Map<string, { request?: string; at: number }>();
const cacheWarning = '浏览器恢复副本未保存，请保持页面打开并导出本机副本。服务器保存状态另行显示。';
window.addEventListener('xinyuzhou2:cache-error', event => {
  if ((event as CustomEvent).detail === uiAccount) app.cacheError = cacheWarning;
});
function cacheKey() { return localName() + ':tab:' + cacheTabId(); }
async function cacheWorkspace(snapshot: Workspace = app.data, required = false, saveId?: string) {
  const key = cacheKey(), owner = identity;
  const sessions = snapshot.sessions.map(session => {
    const clockKey = key + ':' + session.id, previous = pendingCacheClock.get(clockKey);
    const at = previous
      ? previous.request === session.pendingRequestId ? previous.at : Date.now()
      : session.pendingRequestId ? Date.now() : 0;
    pendingCacheClock.set(clockKey, { request: session.pendingRequestId, at });
    return { ...session, cachePendingChangedAt: at };
  });
  const value = JSON.stringify({ ...snapshot, sessions, cacheSavedAt: Date.now(), cacheSaveId: saveId });
  try { await browserCache.setItem(key, value); }
  catch (error) {
    if (owner === identity) app.cacheError = cacheWarning;
    if (required) throw new Error('本机请求恢复信息未保存，本次请求尚未发送。');
  }
}
// Export only the current account. Recovery copies never silently overwrite
// newer server data, even if a different window was the last writer.
export async function exportLocalRecovery() {
  const key = localName(), owner = identity;
  try {
    const rows = (await cacheEntries(key)).filter(row => row.key === key || row.key.startsWith(key + ':'));
    rows.push(...await cacheEntries('xinyuzhou2:session-ui:' + key.split(':').at(-1) + ':composer:'));
    const legacy = await browserCache.getItem('xinyuzhou2:legacy-workspace:' + key.split(':').at(-1));
    if (legacy) rows.push({ key: 'legacy-original', value: legacy });
    if (owner !== identity) return;
    const data = { current: clone(app.data), composer: clone(app.drafts), copies: rows, editors: [...liveEditorRecovery].filter(([name]) => name.startsWith(key + ':')) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = '芯宇宙-本机恢复副本.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    if (owner !== identity) return;
    // IndexedDB itself may be unavailable: still allow rescue of live edits.
    const url = URL.createObjectURL(new Blob([JSON.stringify({ current: app.data, composer: app.drafts, editors: [...liveEditorRecovery].filter(([name]) => name.startsWith(key + ':')) })], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = '芯宇宙-当前页面副本.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
export function cacheEditorRecovery(id: string, content: unknown) {
  const owner = identity, key = localName() + ':editor:' + cacheTabId() + ':' + id, value = JSON.stringify(content);
  liveEditorRecovery.set(key, value);
  void browserCache.setItem(key, value)
    .then(() => { if (owner === identity) app.recoveryAvailable = true; })
    .catch(() => { if (owner === identity) app.cacheError = cacheWarning; });
}
// Only used until already queued snapshots have drained after a rejected creation.
const discardedSessionIds = new Set<string>();
const openingSessions = new Map<string, Promise<void>>();
export function persist(workId?: string): Promise<void> {
  return persistWithRetention([], [], workId);
}
function persistWithRetention(retainDraftIds: string[], manualDeleteIds: string[] = [], workId?: string): Promise<void> {
  const snapshot = clone(app.data),
    owner = identity,
    client = api;
  const cacheSaveId = uid(), cacheSaveKey = cacheKey();
  const cached = cacheWorkspace(snapshot, !client || !app.authenticated, cacheSaveId);
  applyAppearance();
  if (!client || !app.authenticated) {
    return cached.then(() => { if (owner === identity) app.saveState = '已保存在本机'; }).catch(error => {
      if (owner === identity) { app.saveState = '本机保存失败'; app.cacheError = cacheWarning; }
      throw ownSaveFailure(error);
    });
  }
  app.saveState = '正在保存';
  let workIssues: WorkSaveIssue[] = [];
  const op = saveTail
    .then(async () => {
      await cached;
      if (owner !== identity) return;
      if (app.saveError && !client.business) throw new Error(app.saveError);
      const attempt = {
        owner,
        revision: app.revision,
        writeId: uid(),
        snapshot,
      };
      unconfirmedSave = attempt;
      snapshot.sessions = snapshot.sessions.filter(s => !discardedSessionIds.has(s.id));
      const saved = await client.save(
        snapshot,
        attempt.revision,
        attempt.writeId,
        retainDraftIds,
        manualDeleteIds,
      );
      if (owner !== identity) return;
      app.revision = saved.revision;
      workIssues = saved.workIssues || [];
      app.workSaveIssues = workIssues;
      client.business?.syncMetadata(app.data);
      // A partial save is not an acknowledgement of the rejected work edits.
      // Keep the recovery copy available after refresh or a later successful save.
      try {
        if (workIssues.length) {
          for (const issue of workIssues) {
            const recovery = {
              roles: snapshot.roles.filter(role => role.id === issue.workId),
              stories: snapshot.stories.filter(story => story.id === issue.workId),
              cacheSavedAt: Date.now(),
            };
            await browserCache.setItem(cacheSaveKey + ':unsynced:' + issue.workId, JSON.stringify(recovery));
          }
          if (owner === identity) app.recoveryAvailable = true;
        } else await browserCache.setItem(cacheSaveKey + ':ack', cacheSaveId);
      }
      catch { if (owner === identity) app.cacheError = cacheWarning; }
      if (owner !== identity) return;
      if (unconfirmedSave === attempt) unconfirmedSave = undefined;
      app.saveError = '';
      app.saveState = workIssues.length ? '部分作品未保存' : '已保存';
    })
    .catch((e) => {
      const failure = ownSaveFailure(e);
      if (owner === identity) {
        app.saveError = failure.message;
        app.saveState = '保存待重试';
      }
      throw failure;
    });
  saveTail = op.catch(() => {});
  return op.then(() => {
    if (owner !== identity) return;
    const issue = workIssues.find(item => item.workId === workId);
    // The initiating editor must not publish or announce success for this work.
    // Other callers can finish their independently saved operation.
    if (issue) throw ownSaveFailure(new Error(`作品「${issue.name}」未保存：${issue.message}`));
  });
}
export async function retrySave() {
  const client = api,
    owner = identity;
  if (!client || app.saveRetrying) return;
  app.saveRetrying = true;
  try {
    await saveTail;
    if (owner !== identity) return;
    if (client.business) {
      const saved = await client.business.save(clone(app.data));
      if (owner !== identity) return;
      client.business.syncMetadata(app.data);
      app.revision = saved.revision;
      app.saveError = '';
      app.workSaveIssues = saved.workIssues || [];
      app.saveState = app.workSaveIssues.length ? '部分作品未保存' : '已保存';
      return;
    }
    const attempt =
      unconfirmedSave?.owner === owner ? unconfirmedSave : undefined;
    const remote = await client.state();
    if (owner !== identity) return;
    if (
      attempt &&
      remote.writeId === attempt.writeId &&
      remote.revision === attempt.revision + 1
    )
      app.revision = remote.revision;
    else if (remote.revision !== app.revision)
      throw new Error(
        '另一设备已修改内容。请先导出本机备份，再重新连接获取最新内容。',
      );
    else if (attempt) {
      const saved = await client.save(
        attempt.snapshot,
        attempt.revision,
        attempt.writeId,
      );
      if (owner !== identity) return;
      app.revision = saved.revision;
    }
    if (unconfirmedSave === attempt) unconfirmedSave = undefined;
    app.saveError = '';
    if (
      !attempt ||
      JSON.stringify(attempt.snapshot) !== JSON.stringify(app.data)
    )
      await persist();
    else app.saveState = '已保存';
  } catch (e) {
    if (owner === identity) {
      app.saveError = ownSaveFailure(e).message;
      app.saveState = '保存待重试';
    }
  } finally {
    app.saveRetrying = false;
  }
}
const appearanceKeys = ['hue', 'saturation', 'mode', 'fontSize', 'glass', 'reducedMotion', 'tilt', 'background'] as const;
function appearanceOnly(value: Record<string, unknown>) {
  return Object.fromEntries(appearanceKeys.filter((key) => value[key] !== undefined).map((key) => [key, value[key]]));
}
export function applyAppearance() {
  const p = app.data.preferences;
  const root = document.documentElement;
  root.dataset.theme = p.mode;
  root.dataset.motion = p.reducedMotion ? 'reduced' : 'full';
  applyPlatformTheme(root, p);
  // Platform font scale only; retain the persisted reading-size ABI used by
  // authored frames. Old preferences are displayed within the new 90–120% range.
  root.style.setProperty('--fs', String(Math.min(1.2, Math.max(.9, p.fontSize / 15))));
  root.style.setProperty('--reading-size', p.fontSize + 'px');
  root.style.colorScheme = p.mode;
  keep('xinyuzhou2:appearance', JSON.stringify(appearanceOnly({ ...p })));
}
function hydrate(value: Workspace | null) {
  const blank = emptyWorkspace();
  const next = value?.version === 2 ? { ...blank, ...value } : blank;
  next.preferences = { ...blank.preferences, ...next.preferences };
  next.stories = [
    ...next.stories.filter((x) => !x.builtIn),
    ...clone(builtInStories),
  ];
  for (const s of next.sessions) {
    if (s.pending && s.status === 'running') s.status = 'uncertain';
    if ((s.pending || s.pendingRequestId) && !s.pendingStartedAt)
      s.pendingStartedAt = Date.now();
  }
  app.data = next;
  try {
    const local = JSON.parse(stored('xinyuzhou2:appearance', 'null'));
    if (local && typeof local === 'object') app.data.preferences = { ...app.data.preferences, ...appearanceOnly(local) };
  } catch {}
  // Migrate only the two previous factory palettes; preserve user presets.
  if ([335, 345].includes(app.data.preferences.hue) && app.data.preferences.saturation === 50) {
    app.data.preferences.hue = 345;
    app.data.preferences.saturation = 40;
  }
  applyAppearance();
  void refreshArtwork(identity);
}
async function refreshArtwork(owner: number) {
  const client = api;
  if (!client) return;
  const items: any[] = [
    ...app.data.roles,
    ...app.data.stories,
    ...app.data.sessions,
    ...Object.values(app.data.drafts).filter(
      (v: any) => v && typeof v === 'object' && v.imageId,
    ),
  ];
  const urls = new Map<string, Promise<string>>();
  await Promise.allSettled(
    items
      .filter((item) => item.imageId)
      .map(async (item) => {
        let job = urls.get(item.imageId);
        if (!job) {
          job = client.imageResolve(item.imageId);
          urls.set(item.imageId, job);
        }
        const url = await job;
        if (owner !== identity) return;
        item.cover = url;
        for (const s of app.data.sessions)
          if (s.contentId === item.id && !s.imageId) s.cover = url;
      }),
  );
}
export async function connect(input: string | BrowserSession, accept = false, broadcast = true) {
  if (app.busy) throw new Error('请先停止当前生成。');
  const epoch = ++connectionEpoch;
  app.connecting = true;
  try {
    const legacyKey = typeof input === 'string' ? input.trim() : '';
    const session = typeof input === 'string'
      ? await emailAuthRequest<BrowserSession>('exchange', { sk: legacyKey }) : input;
    if (epoch !== connectionEpoch) return;
    const key = installBrowserSession(session);
    const client = new GatewayApi(key);
    const capability = await client.request<Capabilities>('capabilities');
    if (epoch !== connectionEpoch) return;
    const consent = await client.request<{
      accepted: boolean;
      version: string;
    }>('webapp/consent');
    if (epoch !== connectionEpoch) return;
    if (!consent.accepted) {
      if (!accept) throw new Error('请先阅读并确认内测协议与隐私政策。');
      await client.request('webapp/consent', 'POST', {
        version: consent.version,
        accepted: true,
      });
      if (epoch !== connectionEpoch) return;
    }
    const config = await client.request<{
      data: Configuration[];
      default: string;
    }>('configurations');
    if (epoch !== connectionEpoch) return;
    await client.enableBusiness();
    if (!client.business) throw new Error('业务服务暂不可用，请稍后重试。');
    if (epoch !== connectionEpoch) return;
    const saved = await client.state();
    if (epoch !== connectionEpoch) return;
    if (legacyKey) {
      try { await migrateLegacyCache(localStorage, legacyKey, session.account_id); }
      catch { throw new Error('本机草稿迁移未完成，原内容已保留。请释放浏览器存储空间后刷新重试。'); }
    }
    let recoveryCopies: Array<{ key: string; value: string }> = [];
    let cacheFailed = false, hasRecovery = false;
    const accountCache = 'xinyuzhou2:workspace:' + session.account_id;
    try {
      await migrateWorkspaceCache(localStorage, accountCache);
      await migrateWorkspaceCache(localStorage, 'xinyuzhou2:legacy-workspace:' + session.account_id);
      recoveryCopies = (await cacheEntries(accountCache + ':tab:')).filter(row => !row.key.endsWith(':ack'));
      const original = await browserCache.getItem(accountCache);
      if (original) recoveryCopies.push({ key: accountCache, value: original });
      hasRecovery = (await cacheKeys(accountCache + ':')).some(key => /:(editor|unsynced):|:localStorage-original$/.test(key));
      // Preserve interrupted server saves before this tab writes its next copy.
      for (const row of recoveryCopies.filter(row => row.key.startsWith(accountCache + ':tab:') && !row.key.endsWith(':ack'))) {
        const copy = JSON.parse(row.value);
        if (row.key === accountCache + ':tab:' + cacheTabId()) {
          for (const session of copy.sessions || []) pendingCacheClock.set(row.key + ':' + session.id, {
            request: session.pendingRequestId, at: session.cachePendingChangedAt ?? copy.cacheSavedAt ?? 0,
          });
        }
        if (copy.cacheSaveId && await browserCache.getItem(row.key + ':ack') !== copy.cacheSaveId) {
          await browserCache.setItem(accountCache + ':unsynced:' + copy.cacheSaveId, row.value);
          hasRecovery = true;
        }
      }
      await prepareComposer(session.account_id);
    } catch {
      cacheFailed = true;
      const original = stored(accountCache);
      if (original) recoveryCopies.push({ key: accountCache, value: original });
    }
    if (epoch !== connectionEpoch) return;
    connection?.close();
    helper?.close();
    rememberPageScroll();
    uiAccount = '';
    identity++;
    unconfirmedSave = undefined;
    api = client;
    connection = undefined; // Cookie clients use durable business tasks, never the legacy SK socket.
    app.key = key;
    app.authenticated = true;
    app.businessMode = !!client.business;
    app.capabilities = capability;
    app.configurations = config.data || [];
    app.defaultConfiguration = config.default || '';
    app.revision = saved.revision;
    app.saveError = '';
    app.workSaveIssues = [];
    app.cacheError = cacheFailed ? cacheWarning : '';
    app.recoveryAvailable = hasRecovery || recoveryCopies.some(row => row.key === accountCache);
    app.error = '';
    app.currentSessionId = '';
    app.partial = '';
    app.drafts = {};
    app.sheet = '';
    app.search = '';
    resetNavigation();
    hydrate(saved.state);
    if (client.business) restorePendingSubmissions(recoveryCopies);
    if (client.business) {
      const accountId = String(client.business.account?.account_id || '');
      const cachedDrafts = readSessionUi<Record<string, string>>(accountId, 'composer', {});
      for (const session of app.data.sessions) {
        const text = cachedDrafts[session.id];
        if (!app.drafts[session.id] && !session.pendingText && typeof text === 'string' && text.length <= 12000)
          app.drafts[session.id] = text;
      }
      uiAccount = accountId;
      const position = readSessionUi<Record<string, number>>(uiAccount, 'scroll', {})[targetKey(app.route)];
      if (typeof position === 'number' && position > 0) pendingPageScroll = { target: clone(app.route), scroll: position };
      restorePageScroll();
    }
    localStorage.removeItem('xinyuzhou2:sk');
    app.authOpen = false;
    app.saveState = '已连接';
    app.ready = true;
    if (broadcast) announceSessionChange();
    notify(
      client.business?.migration.unresolved?.length
        ? '已连接；旧数据已备份，部分历史条目需要核对。'
        : '已连接，角色与进度按当前账号保存。',
    );
  } catch (e) {
    if (epoch === connectionEpoch) throw e;
  } finally {
    if (epoch === connectionEpoch) app.connecting = false;
  }
}
function announceSessionChange() {
  try { localStorage.setItem('xinyuzhou2:auth-changed', uid()); } catch { /* Requests still recheck the server session. */ }
}
export async function disconnect() {
  if (app.authenticated) {
    try { await emailAuthRequest('logout', {}); }
    catch (e) { report(e); return; }
  }
  resetLocalSession();
  announceSessionChange();
  notify('已退出当前账号，原数据仍保留。');
}
function resetLocalSession() {
  ++connectionEpoch;
  activeBusinessTask?.controller.abort();
  activeBusinessTask = undefined;
  app.busy = false; app.busyLabel = '';
  rememberPageScroll();
  uiAccount = '';
  app.connecting = false;
  connection?.close();
  helper?.close();
  identity++;
  unconfirmedSave = undefined;
  api = undefined;
  connection = undefined;
  app.authenticated = false;
  app.businessMode = false;
  app.key = '';
  app.currentSessionId = '';
  app.saveError = '';
  app.workSaveIssues = [];
  app.cacheError = '';
  app.recoveryAvailable = false;
  app.revision = 0;
  app.capabilities = {};
  app.configurations = [];
  app.drafts = {};
  app.sheet = '';
  app.search = '';
  resetNavigation();
  clearBrowserSession();
  localStorage.removeItem('xinyuzhou2:sk');
  hydrate(null);
  const epoch = connectionEpoch;
  void readGuestCache().then(guest => { if (epoch === connectionEpoch && !app.authenticated && guest) hydrate(guest); }).catch(() => {});
}
window.addEventListener('storage', event => {
  if (event.key !== 'xinyuzhou2:auth-changed') return;
  resetLocalSession();
  const epoch = connectionEpoch;
  void emailAuthRequest<BrowserSession>('session').then(session => {
    if (epoch === connectionEpoch) return connect(session, false, false);
  }).catch(error => { if (epoch === connectionEpoch && error.status !== 401) report(error); });
});
function restorePendingSubmissions(copies: Array<{ key: string; value: string }>) {
  // Restore only unconfirmed requests, never overwrite newer cloud content
  // with the local workspace snapshot. The cache is scoped to this account.
  try {
    const snapshots = copies.filter(row => row.key === localName() || row.key.startsWith(localName() + ':tab:'))
      .flatMap(row => { try { return [JSON.parse(row.value)]; } catch { return []; } })
      .sort((a, b) => Number(b.cacheSavedAt || 0) - Number(a.cacheSavedAt || 0));
    // A save in another tab does not mean its idle copy cancelled this tab's
    // request. Compare per-conversation request changes, not whole-save time.
    const rows = snapshots.flatMap(value => [...(value.sessions || []), ...(value.recoverySubmissions || [])]
      .map(row => ({ ...row, cachePendingChangedAt: row.cachePendingChangedAt ?? value.cacheSavedAt ?? 0 })))
      .sort((a, b) => b.cachePendingChangedAt - a.cachePendingChangedAt);
    const seen = new Set<string>();
    const latest = new Map<string, (typeof rows)[number]>();
    for (const row of rows) if (!latest.has(row.id)) latest.set(row.id, row);
    const cached = rows.filter(row => {
      const key = row.id + ':' + (row.pendingRequestId || '');
      if (seen.has(key)) return false;
      seen.add(key);
      const newer = latest.get(row.id);
      return newer?.pendingRequestId || newer === row;
    });
    const restored = new Set<string>();
    for (const local of cached) {
      if (!local.pendingRequestId || !local.pendingSubmission) continue;
      const session = app.data.sessions.find((s) => s.id === local.id);
      if (!session || session.messages.some((m) => m.requestId === local.pendingRequestId)) continue;
      if (restored.has(session.id)) {
        // A second unconfirmed request for the same conversation cannot replace
        // the first one. Keep its text available in the composer for recovery.
        if (session.pendingRequestId !== local.pendingRequestId && local.pendingText && !app.drafts[session.id])
          app.drafts[session.id] = local.pendingText;
        continue;
      }
      restored.add(session.id);
      if (session.pending && session.lastTask?.request_id && session.lastTask.request_id !== local.pendingRequestId) {
        if (local.pendingText) app.drafts[session.id] = local.pendingText;
        continue;
      }
      session.pendingRequestId = local.pendingRequestId;
      session.pendingSubmission = local.pendingSubmission;
      session.pendingText = local.pendingText;
      session.pendingStartedAt = local.pendingStartedAt || Date.now();
      session.pendingNotice = local.pendingNotice;
      session.status = 'uncertain';
    }
  } catch { /* A corrupt local cache must not block cloud login. */ }
}
async function readGuestCache() {
  const key = 'xinyuzhou2:workspace:guest';
  try { await migrateWorkspaceCache(localStorage, key); } catch { return JSON.parse(stored(key, 'null')); }
  return JSON.parse(await browserCache.getItem(key + ':tab:' + cacheTabId()) || await browserCache.getItem(key) || 'null');
}
export async function bootstrap() {
  try {
    const guest = await readGuestCache();
    hydrate(guest);
  } catch {
    hydrate(null);
  }
  try {
    const legacy = stored('xinyuzhou2:sk');
    if (legacy) await connect(legacy);
    else {
      try { await connect(await emailAuthRequest<BrowserSession>('session'), false, false); }
      catch (error) {
        if ((error as {status?: number}).status !== 401) throw error;
        const key = await resolveLocalTestKey();
        if (key) await connect(key);
      }
    }
  } catch (error) { app.authOpen = true; report(error); }
  app.ready = true;
}
let exporting: { owner: number; task: Promise<void> } | undefined;
export function exportWorkspace(): Promise<void> {
  const owner = identity, client = businessClient(), authKey = app.key;
  if (exporting?.owner === owner) return exporting.task;
  const current = () => owner === identity && authKey === app.key && client === businessClient();
  const task = (async () => {
    notify('正在整理完整数据，请稍候…');
    try {
      const data = client ? await client.exportState() : clone(app.data);
      if (!current()) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = '芯宇宙-我的内容-' + new Date().toISOString().slice(0, 10) + '.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify('数据已导出。');
    } catch (e) {
      if (current()) notify('导出失败，未下载不完整的数据。请稍后重试。');
    }
  })();
  exporting = { owner, task };
  void task.finally(() => { if (exporting?.task === task) exporting = undefined; });
  return task;
}
export async function deleteMask(id: string) {
  const owner = app.data, account = identity;
  const index = owner.masks.findIndex(mask => mask.id === id);
  if (index < 0) return;
  const mask = owner.masks[index];
  const bindings = owner.sessions.filter(s => s.maskId === id);
  if (app.busy || bindings.some(s => s.pending || s.pendingRequestId || s.status !== 'idle'))
    throw new Error('请等待使用此面具的会话完成生成后再删除。');
  owner.masks = owner.masks.filter(item => item.id !== id);
  for (const s of bindings) s.maskId = '';
  try { await persist(); }
  catch (error) {
    if (owner === app.data && account === identity) {
      if (!owner.masks.some(item => item.id === id)) owner.masks.splice(index, 0, mask);
      for (const s of bindings) if (owner.sessions.includes(s) && !s.maskId) s.maskId = id;
      await cacheWorkspace(owner);
    }
    throw error;
  }
}
export async function saveRole(role: RoleCard, announce = true) {
  if (!role.name.trim() || (!role.identity.trim() && !role.personality.trim()))
    throw new Error('请填写角色名称与身份或性格。');
  if (characterCardCharacters(role) > CHARACTER_CARD_LIMIT)
    throw new Error(`角色卡不能超过 ${CHARACTER_CARD_LIMIT} Token，请精简后保存。`);
  const index = app.data.roles.findIndex((x) => x.id === role.id);
  const copy = clone(role);
  copy.updatedAt = now();
  copy.version = index < 0 ? 1 : app.data.roles[index].version + 1;
  if (index < 0) app.data.roles.push(copy);
  else app.data.roles[index] = copy;
  await persist(role.id);
  if (announce) notify('角色已保存，已有会话保留原设定。');
}
export async function deleteRole(id: string, announce = true, options: { draft?: boolean; retention?: boolean } = {}) {
  if (app.busy) throw new Error('请先停止生成。');
  const owner = app.data, account = identity;
  const removedRoles = owner.roles.filter((x) => x.id === id);
  const removedCollections = owner.collections.filter((x) => x.contentId === id && x.kind === 'role');
  const removedDrafts: Record<string, unknown> = {};
  const changedGroups: Record<string, { before: unknown; after: unknown }> = {};
  // A formal work and its explicit editing draft share an ID, not a lifetime.
  // Only deleting a draft (including its legacy private backing work) may
  // remove the saved editor content and metadata.
  const keepDraft = !options.draft && !!owner.drafts['role:' + id];
  for (const prefix of keepDraft ? ['localWork:'] : ['role:', 'roleIdea:', 'roleVariables:', 'roleEditor:', 'publicationVisibility:', 'localWork:']) {
    const key = prefix + id;
    if (Object.hasOwn(owner.drafts, key)) {
      removedDrafts[key] = owner.drafts[key];
      delete owner.drafts[key];
    }
  }
  // Other creation modes can share a group. Remove only references to this
  // role; keep sibling drafts and their navigation links intact.
  for (const [key, value] of Object.entries(owner.drafts)) {
    if (keepDraft) break;
    if (!key.startsWith('roleEditorGroup:') || !value || typeof value !== 'object') continue;
    const remaining = Object.fromEntries(Object.entries(value).filter(([, roleId]) => roleId !== id));
    if (Object.keys(remaining).length === Object.keys(value).length) continue;
    const after = Object.keys(remaining).length ? remaining : undefined;
    changedGroups[key] = { before: value, after };
    if (after) owner.drafts[key] = after;
    else delete owner.drafts[key];
  }
  owner.roles = owner.roles.filter((x) => x.id !== id);
  owner.collections = owner.collections.filter((x) => x.contentId !== id || x.kind !== 'role');
  try {
    await persistWithRetention(options.retention ? [id] : [], options.retention ? [] : [id]);
  } catch (error) {
    if (owner === app.data && account === identity) {
      if (!owner.roles.some((x) => x.id === id)) owner.roles.push(...removedRoles);
      for (const entry of removedCollections)
        if (!owner.collections.some((x) => x.contentId === entry.contentId && x.kind === entry.kind)) owner.collections.push(entry);
      for (const [key, value] of Object.entries(removedDrafts))
        if (!Object.hasOwn(owner.drafts, key)) owner.drafts[key] = value;
      for (const [key, value] of Object.entries(changedGroups))
        if (owner.drafts[key] === value.after) owner.drafts[key] = value.before;
      await cacheWorkspace(owner);
    }
    throw error;
  }
  if (owner !== app.data || account !== identity) return;
  if (announce) notify(keepDraft ? '作品已删除，手动草稿和已有会话保留。' : options.draft ? '草稿已删除，已有会话保留。' : '角色已移除，已有会话保留。');
}
export function rolePrompt(r: RoleCard, pureChatOverride?: RoleCard['pureChat']) {
  const pureChat = effectivePureChat(r, pureChatOverride ? { pureChat: pureChatOverride } : undefined);
  const lines = [
    `你扮演${characterNameOf(r)}。`,
    r.before,
    `身份：${r.identity}`,
    `性格与表达：${r.personality}`,
    `相遇情境：${r.scenario}`,
    r.after,
    characterExtensionsPrompt(r, { currentPacing: true, pureChat }),
    '以自然段输出，角色对白与叙述用空行区分，不写“旁白”标签。尊重用户行动，不替用户决定。',
    !pureChat.enabled && '【当前对话节奏｜替代旧版字数和段数要求】',
    !pureChat.enabled && CHARACTER_REPLY_STYLE,
    pureChat.enabled && pureChatPrompt(pureChat),
  ];
  return lines.filter(Boolean).join('\n');
}
export async function uploadPortrait(file: File) {
  if (!api) {
    app.authOpen = true;
    throw new Error('连接 SK 后即可上传图片。');
  }
  return api.imageUpload(file);
}
export async function resolvePortrait(id: string) {
  return api?.imageResolve(id) || '';
}
export async function toggleCollection(
  contentId: string,
  kind: 'role' | 'story',
) {
  if (api?.business) {
    const client=api.business, owner=identity;
    const work=client.works.get(contentId);
    if(!work)throw new Error('请先保存作品。');
    const items=await client.list('/library/collections');
    if(owner!==identity)return;
    const existing=items.find((row:any)=>row.work_id===work.id);
    if(existing)await client.write('/library/collections/'+existing.id,'DELETE',{});
    else await client.write('/library/collections','POST',{work_id:work.id});
    if(owner!==identity)return;
    app.data.collections=app.data.collections.filter(x=>x.contentId!==contentId);
    if(!existing)app.data.collections.push({contentId,kind,albumId:'',at:now()});
    return;
  }
  const i = app.data.collections.findIndex((x) => x.contentId === contentId);
  if (i < 0)
    app.data.collections.push({ contentId, kind, albumId: '', at: now() });
  else app.data.collections.splice(i, 1);
  await persist();
}
function buildSession(
  contentId: string,
  kind: 'role' | 'story',
): Session | undefined {
  const c =
    kind === 'role'
      ? app.data.roles.find((x) => x.id === contentId)
      : app.data.stories.find((x) => x.id === contentId);
  if (!c) {
    notify('内容已不存在。');
    return;
  }
  let prompt =
    kind === 'role'
      ? rolePrompt(c as RoleCard)
      : (c as (typeof app.data.stories)[number]).prompt;
  if (kind === 'story') {
    const story = c as (typeof app.data.stories)[number];
    const cast = story.castIds
      .map((id) => app.data.roles.find((r) => r.id === id))
      .filter((r): r is RoleCard => !!r)
      .map((r) => `${r.name}：${r.identity}；${r.personality}`)
      .join('\n');
    if (cast) prompt += '\n参演角色：\n' + cast;
    if (story.chapters.length)
      prompt +=
        '\n章节规划：' + story.chapters.map((ch) => ch.title).join(' / ');
  }
  if (!api?.business && prompt.length > 3900)
    throw new Error('当前无法使用这份角色设定，请重新连接后重试。');
  return {
    id: uid(),
    contentId,
    kind,
    title: c.name,
    cover: c.cover,
    imageId: c.imageId,
    prompt,
    appearance: kind === 'role' && c.imageId && !(c as RoleCard).backgroundImageId ? { background_asset_id: c.imageId } : {},
    roleSnapshot: kind === 'role' ? clone({
      name: c.name,
      authorNote: (c as RoleCard).authorNote,
      thinkingPhrases: (c as RoleCard).thinkingPhrases,
      backgroundImageId: (c as RoleCard).backgroundImageId,
      voiceConfigurationId: (c as RoleCard).voiceConfigurationId,
      characterName: characterNameOf(c),
      displayRules: (c as RoleCard).displayRules,
      commands: (c as RoleCard).commands,
      presentation: (c as RoleCard).presentation,
      variables: (c as RoleCard).variables,
      innerOs: (c as RoleCard).innerOs !== false,
      pureChat: clone((c as RoleCard).pureChat || { enabled: false, supplementalDescription: true, beforeStatus: true, afterStatus: true }),
      artwork: clone((c as RoleCard).artwork || {}), imageId: c.imageId,
    }) : undefined,
    chatOptions: kind === 'role' ? clone((c as RoleCard).pureChat || { enabled: false, supplementalDescription: true, beforeStatus: true, afterStatus: true }) : undefined,
    configurationId:
      kind === 'role'
        ? (c as RoleCard).configurationId
        : app.defaultConfiguration,
    conversationId: '',
    revision: 0,
    messages: c.opening
      ? [{ id: uid(), role: 'assistant', text: c.opening, at: now(),
          stateSnapshot: kind === 'role'
            ? { variables: presentationInitialValues((c as RoleCard).variables) }
            : undefined }]
      : [],
    summary: '',
    choices: [],
    maskId: '',
    audio: false,
    updatedAt: now(),
    unread: false,
    status: 'idle',
    scroll: 0,
  };
}
async function saveNewSession(session: Session) {
  const owner = identity, client = api;
  const task = (async () => {
    try { await persist(session.contentId); }
    catch (error) {
      // A lost response is not a confirmed rejection: keep its existing
      // idempotent recovery path instead of risking a duplicate cloud session.
      if (owner !== identity || client !== api || !client?.business ||
          client.business.conversations.has(session.id) || isUncertainResponse(error)) throw error;
      discardedSessionIds.add(session.id);
      app.data.sessions = app.data.sessions.filter(s => s.id !== session.id);
      delete app.drafts[session.id];
      await cacheWorkspace();
      if (owner !== identity) throw error;
      try {
        // Finish other drafts/preferences and remove only this failed session
        // from snapshots queued while its creation was in flight.
        await persist();
      } catch { throw error; }
      finally { discardedSessionIds.delete(session.id); }
      // The failed creation now belongs to its initiating page, not the save banner.
      throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), error);
    }
  })();
  openingSessions.set(session.id, task);
  try { await task; }
  finally { openingSessions.delete(session.id); }
}
export async function openSession(
  contentId: string,
  kind: 'role' | 'story',
  fullscreen = true,
): Promise<Session | undefined> {
  if (app.connecting) return;
  const owner = identity;
  let s = app.data.sessions
    .filter((x) => x.contentId === contentId && x.kind === kind)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (!s) {
    const fresh = buildSession(contentId, kind);
    if (!fresh) return;
    app.data.sessions.push(fresh);
    s = app.data.sessions.at(-1)!;
    await saveNewSession(s);
    if (api?.business && owner === identity) await api.business.refresh(s);
  }
  if (openingSessions.has(s.id)) await openingSessions.get(s.id);
  if (owner !== identity) return;
  s.unread = false;
  app.currentSessionId = s.id;
  if (fullscreen)
    navigate({ page: kind === 'role' ? 'chatRoom' : 'reader', id: s.id });
  return s;
}
export async function newSession(contentId: string, kind: 'role' | 'story') {
  if (app.busy || app.connecting) return;
  const owner = identity, client = businessClient();
  app.busy = true;
  app.busyLabel = '正在开启会话';
  try {
    const source = client?.works.get(contentId)?.source_publication_id;
    if (source) {
      try {
        const copy = await copyPublication(source);
        if (owner !== identity || client !== businessClient()) return;
        contentId = copy.client_ref || copy.id;
      } catch (e) {
        // Withdrawing the original must not disable the user's retained copy.
        // A transport/auth failure is not absence: keep those errors visible.
        if ((e as { status?: number })?.status !== 404) throw e;
      }
    }
    if (owner !== identity || client !== businessClient()) return;
    if (client && !source) await client.refreshWork(contentId, app.data);
    if (owner !== identity || client !== businessClient()) return;
    const s = buildSession(contentId, kind);
    if (!s) return;
    app.data.sessions.push(s);
    await saveNewSession(s);
    if (api?.business && owner === identity) await api.business.refresh(s);
    if (owner !== identity) return;
    app.currentSessionId = s.id;
    navigate({ page: kind === 'role' ? 'chatRoom' : 'reader', id: s.id });
  } finally {
    if (owner === identity) {
      app.busy = false;
      app.busyLabel = '';
    }
  }
}
export async function removeSession(id: string) {
  const owner = identity,
    client = api,
    s = app.data.sessions.find((x) => x.id === id);
  if (s?.pending || s?.status === 'running')
    throw new Error('请先停止并确认该会话请求的结果。');
  if (s?.conversationId && client && !client.business)
    await client.request(
      'conversations/' + encodeURIComponent(s.conversationId) + '/close',
      'POST',
      {},
    );
  if (owner !== identity) return;
  app.data.sessions = app.data.sessions.filter((x) => x.id !== id);
  delete app.drafts[id];
  await persist();
}
export function sessionFor(id?: string) {
  return app.data.sessions.find(
    (x) => x.id === (id || app.route.id || app.currentSessionId),
  );
}
export function businessClient() {
  return api?.business;
}
export async function previewRolePresentation(payload: RenderPresentationOptions) {
  const owner = identity, client = api?.business;
  if (!client) return { ...renderPresentation(payload), source: 'local' as const };
  const result = await client.api.request('/api/v1/works/preview', 'POST', {
    kind: 'character', name: payload.character?.trim() || '未命名角色',
    content: { presentation: payload.presentation, variables: payload.variables },
    values: payload.values, text: payload.text,
  });
  if (owner !== identity) throw new Error('账号已切换，请重新校验当前草稿。');
  return { ...result, source: 'server' as const };
}
export async function reloadBusinessData() {
  const owner = identity,
    client = api?.business;
  if (!client) return;
  const saved = await client.load();
  if (owner !== identity) return;
  app.revision = saved.revision;
  hydrate(saved.state);
}
export async function copyPublication(publicationId: string) {
  const owner = identity,
    client = api?.business;
  if (!client) throw new Error('请先连接 SK 后再使用此功能。');
  await persist();
  const work = await client.write(
    `/discovery/works/${publicationId}/copies`,
    'POST',
    {},
  );
  assertOwner(owner, app.key);
  // The copy response already contains the saved work. Loading the whole
  // workspace here reread every old conversation and its messages serially.
  const cast = work.kind === 'story'
    ? await Promise.all((work.content.castIds || []).map((id: string) => client.read('/works/' + encodeURIComponent(id))))
    : [];
  // Finish snapshots captured before this copy before extending the local
  // baseline, otherwise a queued save could mistake the new work for a deletion.
  let barrier;
  do { barrier = saveTail; await barrier; } while (barrier !== saveTail);
  assertOwner(owner, app.key);
  for (const row of [...cast, work]) {
    const id = row.client_ref || row.id;
    if (client.works.has(id)) continue;
    const model = client.adoptWork(row);
    if (row.kind === 'character') app.data.roles.push(model as RoleCard);
    else app.data.stories.push(model as Story);
  }
  return work;
}
export async function summarizeSession(s: Session) {
  const owner = identity,
    client = api?.business;
  if (!client) throw new Error('请先连接 SK 后再使用此功能。');
  if (app.busy) return;
  app.busy = true;
  app.busyLabel = '正在整理会话';
  try {
    await persist();
    const conv = client.conversation(s);
    const result = await runBusinessTask(client, `/conversations/${conv.id}/summaries`, {
      expected_revision: conv.revision,
    });
    assertOwner(owner, app.key);
    await client.refresh(s);
    assertOwner(owner, app.key);
    // The conversation watcher may already have announced this committed change.
    if (result.summary_updated || result.memory_discarded) notifyMemoryDiscard(s);
    else notify('本次无需压缩记忆。');
  } finally {
    if (owner === identity) {
      app.busy = false;
      app.busyLabel = '';
    }
  }
}
let generationEpoch = 0;
let activeBusinessTask:
  | { client: BusinessWorkspace; controller: AbortController; id?: string }
  | undefined;
async function runBusinessTask(
  client: BusinessWorkspace,
  path: string,
  body: Record<string, unknown>,
  key = uid(),
  accepted?: (task: any) => void,
  onEvent?: (event: any) => void,
  onStatus?: (task: any) => void,
  signal?: AbortSignal,
) {
  const owner = identity,
    authKey = app.key,
    task = {
      client,
      controller: new AbortController(),
      id: undefined as string | undefined,
    };
  const abort = () => {
    task.controller.abort();
    if (task.id) void client.write('/tasks/' + task.id + '/cancel', 'POST', {}).catch(() => {});
  };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  activeBusinessTask = task;
  const events = typeof WebSocket === 'function' ? new BusinessEvents(authKey) : undefined;
  try {
    // Notifications are an accelerator, not a prerequisite for submission.
    // A blocked/lost socket must still leave HTTP recovery usable.
    try { void events?.open(key, task.controller.signal, onEvent || (() => {})).catch(() => {}); }
    catch { events?.close(); }
    const response = await client.task(path, body, key, events?.done, () => assertOwner(owner, authKey));
    assertOwner(owner, authKey);
    task.id = response.id;
    accepted?.(response);
    if (task.controller.signal.aborted) {
      await client.write('/tasks/' + task.id + '/cancel', 'POST', {});
      throw cancelledTask();
    }
    const result = await client.wait(response, task.controller.signal, onStatus, events);
    if (events && onEvent)
      await events.done.catch(() => {
        if (owner === identity && !task.controller.signal.aborted)
          notify('文字已保存，音频连接中断。');
      });
    assertOwner(owner, authKey);
    return result;
  } catch (error) {
    if (signal) abort();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    events?.close();
    if (activeBusinessTask === task) activeBusinessTask = undefined;
  }
}
const memoryLoads = new WeakMap<BusinessWorkspace, Map<string, Promise<void>>>();
export async function ensureSessionMemories(s: Session) {
  const client = api?.business;
  if (!client || s.memoriesState === 'loaded') return;
  await refreshBusinessMemories(s, client, true);
}
async function refreshBusinessMemories(s: Session, client: BusinessWorkspace, required = false) {
  // Turns and rollbacks keep already-open memory views current. Closed views
  // need no per-conversation requests; inference and export read on the server.
  if (!required && (!s.memoriesState || s.memoriesState === 'unloaded')) return;
  let loads = memoryLoads.get(client);
  if (!loads) { loads = new Map(); memoryLoads.set(client, loads); }
  const pending = loads.get(s.id);
  if (pending) {
    if (required) return pending;
    // A mutation may finish after an earlier read captured its snapshot.
    // Wait for it, then fetch the committed state instead of reusing stale rows.
    await pending.catch(() => {});
    if (client !== api?.business) return;
    return refreshBusinessMemories(s, client, true);
  }
  const owner = identity, authKey = app.key, conv = client.conversation(s);
  s.memoriesState = 'loading'; s.memoriesError = '';
  const load = (async () => {
    try {
      await saveTail;
      assertOwner(owner, authKey);
      const rows = (await client.read(`/conversations/${conv.id}/memories`)).items;
      assertOwner(owner, authKey);
      app.data.memories = app.data.memories.filter(
        (m) => m.sourceSessionId !== s.id,
      );
      for (const [id, row] of client.memories)
        if (row.conversation_id === conv.id) client.memories.delete(id);
      for (const row of rows) {
        const mid = row.client_ref || row.id;
        client.memories.set(mid, row);
        app.data.memories.push({
          id: mid,
          roleId: s.contentId,
          sourceSessionId: s.id,
          text: row.text,
          enabled: row.enabled,
          category: '事实',
          sourceMessageIds: row.source_message_ids,
          updatedAt: row.updated_at,
        });
      }
      s.memoriesState = 'loaded';
    } catch (error) {
      if (owner === identity) { s.memoriesState = 'error'; s.memoriesError = (error as Error).message; }
      throw error;
    } finally { loads!.delete(s.id); }
  })();
  loads.set(s.id, load);
  return load;
}
function playerMessageSnapshot(s: Session) {
  const mask = app.data.masks.find(item => item.id === s.maskId);
  return { persona: { name: mask?.name || app.data.profile.name || '你', avatar_asset_id: mask?.avatarImageId || null } };
}
async function sendBusinessMessage(
  s: Session,
  text: string,
  client: BusinessWorkspace,
  inputAudio?: Uint8Array,
) {
  const owner = identity,
    authKey = app.key;
  app.busy = true;
  app.busyLabel = '正忙，请稍候…';
  app.currentSessionId = s.id;
  app.error = '';
  try {
    if (s.pending || s.pendingRequestId) {
      await recoverSession(s);
      assertOwner(owner, authKey);
      notify('已查询上次请求，请确认后再发送。');
      app.drafts[s.id] = text;
      return;
    }
    await persist();
    assertOwner(owner, authKey);
    const conv = client.conversation(s),
      rid = uid();
    s.pendingRequestId = rid;
    s.pendingText = text;
    s.pendingSubmission = {
      expected_revision: conv.revision,
      input: inputAudio ? { audio: opusBase64(inputAudio) } : { text },
      audio: !!s.audio,
    };
    startPending(s);
    s.status = 'running';
    s.messages.push({
      id: 'pending-' + rid,
      role: 'user',
      stateSnapshot: playerMessageSnapshot(s),
      text: inputAudio ? '语音识别中…' : text,
      at: now(),
      requestId: rid,
    });
    await cacheWorkspace(app.data, true);
    assertOwner(owner, authKey);
    const result = await runBusinessTask(
      client,
      `/conversations/${conv.id}/turns`,
      s.pendingSubmission,
      rid,
      (task) => {
        s.pending = task.id;
      },
      inputAudio || s.audio
        ? (event) => {
            if (owner !== identity || authKey !== app.key) return;
            if (event.type === 'input.transcript.final') {
              const pending = s.messages.find((m) => m.id === 'pending-' + rid);
              if (pending) pending.text = event.text;
            } else audioListener?.(event);
          }
        : undefined,
      (task) => {
        if (owner !== identity || authKey !== app.key) return;
        if (
          [
            'queued',
            'pending',
            'waiting_license',
            'running',
            'awaiting_upstream',
          ].includes(task.status)
        )
          app.busyLabel = '正忙，请稍候…';
      },
    );
    assertOwner(owner, authKey);
    await client.refresh(s);
    s.pendingRequestId = undefined;
    s.pendingText = undefined;
    s.pendingSubmission = undefined;
    clearPendingNotice(s);
    app.partial = '';
    await cacheWorkspace();
    assertOwner(owner, authKey);
    if (app.data.preferences.replyHints) {
      app.busyLabel = '正在准备回复提示';
      try {
        const hints = await runBusinessTask(client, '/assist/reply-hints', {
          text: result.message.text,
          configuration_id: s.configurationId,
        });
        assertOwner(owner, authKey);
        const choices = JSON.parse(
          hints.text.replace(/^```(?:json)?\s*|\s*```$/g, ''),
        );
        s.choices = Array.isArray(choices)
          ? choices
              .filter((v: any) => typeof v === 'string' && v.length <= 50)
              .slice(0, 3)
          : [];
      } catch {
        if (owner === identity) notify('正文已保存，回复提示暂未生成。');
      }
    }
  } catch (e) {
    if (owner !== identity) return;
    const error = e as any;
    if (error.details?.terminalStatus) {
      try {
        await client.refresh(s);
        assertOwner(owner, authKey);
        s.pendingRequestId = undefined;
        s.pendingText = undefined;
        s.pendingSubmission = undefined;
        clearPendingNotice(s);
        s.status = 'idle';
        report(e);
      } catch {
        // The task is terminal, but a transient refresh failure must not leave
        // the session in an impossible running state. Keep the durable request
        // envelope so the recovery button can query it again later.
        if (owner !== identity) return;
        s.status = 'uncertain';
        app.error = '';
        notify('任务已结束，但结果暂未同步，请稍后查询。');
        await cacheWorkspace();
      }
    } else if (s.pending || error.code === 'task_submission_unknown') {
      // The task was accepted but has not reached a durable terminal state.
      // Keep the task ID for recovery and avoid exposing a transient upstream
      // timeout/busy message as if it were the final result.
      s.status = 'uncertain';
      app.error = '';
      if (error.code === 'task_pending') {
        s.pendingNotice = '超时';
        notify('请求超时，任务仍可查询。');
      }
    } else {
      // No durable task exists, so this is a submission/validation failure.
      const pendingRequestId = s.pendingRequestId;
      const optimistic = pendingRequestId
        ? pendingUser(s, pendingRequestId)
        : undefined;
      if (optimistic)
        s.messages = s.messages.filter((m) => m.id !== optimistic.id);
      s.pendingRequestId = undefined;
      s.pendingText = undefined;
      s.pendingSubmission = undefined;
      clearPendingNotice(s);
      s.status = 'idle';
      report(e);
    }
    if (owner !== identity) return;
    app.drafts[s.id] = text;
    await cacheWorkspace();
  } finally {
    if (owner === identity) {
      app.busy = false;
      app.busyLabel = '';
    }
  }
}
const recoveryJobs = new Map<string, Promise<void>>();
function cancelledTask() {
  return Object.assign(new Error('操作已停止或 SK 已切换'), {
    code: 'cancelled',
  });
}
function assertOwner(owner: number, key: string, epoch?: number) {
  if (
    owner !== identity ||
    key !== app.key ||
    !app.authenticated ||
    (epoch !== undefined && epoch !== generationEpoch)
  )
    throw cancelledTask();
}
function pendingUser(s: Session, rid: string) {
  return (
    s.messages.find((m) => m.role === 'user' && m.requestId === rid) ||
    (!s.messages.at(-1)?.requestId &&
    s.messages.at(-1)?.role === 'user' &&
    (s.messages.at(-1)?.text === s.pendingText ||
      s.messages.at(-1)?.text === '语音识别中…')
      ? s.messages.at(-1)
      : undefined)
  );
}
function startPending(s: Session) {
  s.pendingStartedAt = Date.now();
  s.pendingNotice = undefined;
}
function clearPendingNotice(s: Session) {
  s.pendingStartedAt = undefined;
  s.pendingNotice = undefined;
}
function discardPending(s: Session, rid: string) {
  if (s.pending !== rid) return;
  const message = pendingUser(s, rid),
    draft = s.pendingText || '';
  if (message) s.messages = s.messages.filter((m) => m.id !== message.id);
  if (draft && !app.drafts[s.id]) app.drafts[s.id] = draft;
  s.pending = undefined;
  s.pendingText = undefined;
  clearPendingNotice(s);
  s.status = 'idle';
  app.partial = '';
}
async function helperRequest(
  prompt: string,
  text: string,
  configurationId = app.defaultConfiguration,
) {
  if (!app.authenticated || !api) throw new Error('请先连接 SK。');
  if (api.business) {
    const kind = prompt.includes('状态栏预览')
      ? 'status-preview'
      : prompt.includes('润色')
        ? 'polish'
        : prompt.includes('角色创作')
          ? 'character-draft'
          : 'reply-hints';
    const result = await runBusinessTask(api.business, '/assist/' + kind, {
      text,
      configuration_id: configurationId,
    });
    return result.text as string;
  }
  if (prompt.length > 3900)
    throw new Error('辅助生成的设定过长，请先精简，内容不会被静默截断。');
  const owner = identity,
    key = app.key,
    epoch = generationEpoch,
    ownerApi = api,
    client = new ChatConnection(key);
  helper = client;
  let conversationId = '';
  try {
    const result = await client.generate({
      prompt,
      configurationId,
      text,
      requestId: uid(),
      onSession: (binding) => {
        assertOwner(owner, key, epoch);
        conversationId = binding.conversationId;
      },
    });
    assertOwner(owner, key, epoch);
    return result.text;
  } finally {
    client.close();
    if (helper === client) helper = undefined;
    if (conversationId)
      void ownerApi
        .request(
          'conversations/' + encodeURIComponent(conversationId) + '/close',
          'POST',
          {},
        )
        .catch(() => {});
  }
}
// Both creator entry points use one durable task and its one JSON retry.
// Reuse durable task waiting; account changes and explicit cancellation still stop it.
export async function callCreatorAI(messages: string, options: { json: true; mode?: 'idea' | 'draft' }) {
  if (app.busy || app.connecting) throw new Error('请等待当前操作结束。');
  const owner = identity, key = app.key, client = api?.business;
  if (!app.authenticated || !client) return { data: {}, fallback: true };
  const controller = new AbortController();
  app.busy = true;
  app.busyLabel = '正在装扮这张卡…';
  try {
    const result = await runBusinessTask(client, '/assist/character-draft', {
        text: messages, creator_mode: options.mode || 'draft', configuration_id: app.defaultConfiguration,
      }, uid(), undefined, undefined, undefined, controller.signal);
    assertOwner(owner, key);
    return { data: parseCreatorJSON(result.text), fallback: !!result.creator_fallback };
  } catch {
    controller.abort();
    assertOwner(owner, key);
    return { data: {}, fallback: true };
  } finally {
    if (owner === identity) { app.busy = false; app.busyLabel = ''; }
  }
}
export async function askAssistant(
  prompt: string,
  text: string,
  configurationId = app.defaultConfiguration,
) {
  if (app.busy || app.connecting) throw new Error('请等待当前操作结束。');
  const owner = identity;
  app.busy = true;
  app.busyLabel = '正在生成';
  try {
    return await helperRequest(prompt, text, configurationId);
  } finally {
    if (owner === identity) {
      app.busy = false;
      app.busyLabel = '';
    }
  }
}
function composition(s: Session) {
  const mask = app.data.masks.find((x) => x.id === s.maskId);
  const memories = app.data.memories
    .filter((x) => x.roleId === s.contentId && x.enabled)
    .map((x) => x.text)
    .join('\n');
  return [
    s.prompt,
    mask ? `用户身份：${mask.name}\n${mask.description}` : '',
    memories ? `双方已知的事实：\n${memories}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}
async function prepare(s: Session, inputLength = 0) {
  const owner = identity,
    key = app.key,
    epoch = generationEpoch,
    base = composition(s);
  if (base.length > 3100)
    throw new Error('角色、面具与固定记忆合计过长，请精简到 3100 字符以内。');
  const configuration = s.configurationId || app.defaultConfiguration;
  const checkpoint =
    s.summary &&
    Number.isInteger(s.checkpoint) &&
    s.checkpoint! >= 0 &&
    s.checkpoint! <= s.messages.length
      ? s.checkpoint!
      : 0;
  const history = s.messages
    .slice(checkpoint)
    .map((m) => (m.role === 'user' ? '用户：' : '角色：') + (m.role !== 'user' && s.roleSnapshot?.presentation?.version === 2 ? plainProse(m.text) : m.text))
    .join('\n\n');
  const changed =
    String(app.data.drafts['binding:' + s.id] || '') !== base ||
    String(app.data.drafts['bindingConfig:' + s.id] || '') !== configuration;
  let summary = checkpoint ? s.summary : '',
    material = [summary, history].filter(Boolean).join('\n\n');
  if (
    s.conversationId &&
    !changed &&
    base.length + material.length + inputLength <= 9000
  )
    return { conversationId: s.conversationId };
  let nextCheckpoint = checkpoint;
  if (base.length + material.length + 120 > 3900) {
    app.busyLabel = '正在整理上下文';
    // Only unsummarized messages are folded in; old facts are not summarized again on every turn.
    const source = history || (summary ? '请进一步精简已有摘要。' : '');
    for (let offset = 0; offset < source.length; offset += 2200) {
      assertOwner(owner, key, epoch);
      summary = await helperRequest(
        '将互动历史整理成事实摘要。保留角色关系、玩家身份、关键事件、约定、未解决问题。避免虚构，输出不超过500字。',
        `已有摘要：${summary}\n新增历史：${source.slice(offset, offset + 2200)}`,
        configuration,
      );
      assertOwner(owner, key, epoch);
      if (summary.length > Math.min(700, 3900 - base.length - 120))
        throw new Error('摘要过长，原始对话已保留，请精简设定后重试。');
    }
    material = summary;
    nextCheckpoint = s.messages.length;
  }
  const prompt =
    base +
    (material
      ? '\n\n以下是已经发生的会话，请从末尾继续，不重复开场：\n' + material
      : '');
  if (prompt.length > 4000)
    throw new Error('整理后的会话仍超出预算，请精简角色或记忆。');
  assertOwner(owner, key, epoch);
  s.summary = summary;
  s.checkpoint = nextCheckpoint;
  app.data.drafts['binding:' + s.id] = base;
  app.data.drafts['bindingConfig:' + s.id] = configuration;
  s.conversationId = '';
  s.revision = 0;
  return { prompt };
}
export async function recoverSession(s: Session, signal?: AbortSignal) {
  if (api?.business) {
    const owner = identity,
      authKey = app.key,
      client = api.business;
    // Keep one recovery operation per account/session/request.  Two clicks on
    // "查询结果" must not race two refreshes and clear a newer submission.
    const rid = s.pendingRequestId || s.pending || 'refresh';
    const jobKey = owner + ':business:' + s.id + ':' + rid;
    const existing = recoveryJobs.get(jobKey);
    if (existing) return existing;
    const job = (async () => {
      const pendingRequestId = s.pendingRequestId;
      // Clone the exact envelope before any await.  A later turn may replace
      // the reactive object while this lookup is in flight.
      const pendingSubmission = s.pendingSubmission
        ? clone(s.pendingSubmission)
        : undefined;
      const sameRequest = () =>
        !signal?.aborted &&
        (s.pendingRequestId || s.pending || 'refresh') === rid &&
        (!pendingSubmission ||
          JSON.stringify(s.pendingSubmission) ===
            JSON.stringify(pendingSubmission));
      let task;
      if (pendingRequestId) {
        try {
          task = await client.read(
            '/requests/' + encodeURIComponent(pendingRequestId),
            signal,
          );
        } catch (e) {
          if ((e as any).status !== 404) throw e;
          // Never retry an old account after an SK switch.  This check must be
          // before client.conversation()/task(), because those are writes.
          assertOwner(owner, authKey);
          if (!sameRequest()) return;
          // A query may race the original POST. Re-submit the exact original
          // envelope/key, so the server either returns that task or creates it
          // once. Never issue a fresh request ID after an uncertain submission.
          if (pendingSubmission) {
            try {
              task = await client.task(
                `/conversations/${client.conversation(s).id}/turns`,
                pendingSubmission,
                pendingRequestId,
              );
            } catch (error) {
              if ((error as any).code === 'task_submission_unknown') throw error;
              if (
                !(
                  Number((error as any).status) >= 400 &&
                  Number((error as any).status) < 500
                )
              )
                throw error;
              task = {
                status: 'failed',
                error: { message: (error as Error).message },
              };
            }
          }
        }
      } else if (s.pending) task = await client.read('/tasks/' + s.pending, signal);
      assertOwner(owner, authKey);
      if (!sameRequest()) return;
      const taskStatus = task?.task_status || task?.status;
      if (
        task &&
        [
          'queued',
          'pending',
          'waiting_license',
          'running',
          'awaiting_upstream',
        ].includes(taskStatus)
      ) {
        // Do not overwrite a newer task that was created while this lookup ran.
        s.pending = task.id;
        s.lastTask = task;
        s.status = 'running';
        await cacheWorkspace();
        return;
      }
      // Refresh a detached snapshot, so a late response cannot mutate the live
      // session before the owner and original request have been rechecked.
      const refreshed = clone(s);
      await client.refresh(refreshed, signal);
      assertOwner(owner, authKey);
      if (!sameRequest()) return;
      Object.assign(s, refreshed);
      if (task && ['failed', 'cancelled', 'expired'].includes(taskStatus)) {
        const message =
          task.error?.message ||
          (taskStatus === 'cancelled' ? '任务已取消。' : '生成未完成。');
        app.error = message;
        notify(message);
      }
      // Owner and original request were checked before applying the refresh.
      if (taskStatus !== 'completed' && s.pendingText)
        app.drafts[s.id] = s.pendingText;
      s.pendingText = undefined;
      s.pendingRequestId = undefined;
      s.pendingSubmission = undefined;
      if (!s.pending) clearPendingNotice(s);
      await cacheWorkspace();
    })();
    recoveryJobs.set(jobKey, job);
    try {
      return await job;
    } finally {
      if (recoveryJobs.get(jobKey) === job) recoveryJobs.delete(jobKey);
    }
  }
  if (!api || !s.pending) return;
  const owner = identity,
    key = app.key,
    client = api,
    rid = s.pending,
    jobKey = owner + ':' + s.id + ':' + rid;
  const existing = recoveryJobs.get(jobKey);
  if (existing) return existing;
  const job = (async () => {
    let result: any;
    try {
      result = await client.request<any>('requests/' + encodeURIComponent(rid));
    } catch (e) {
      assertOwner(owner, key);
      if (s.pending !== rid) return;
      if ((e as any).status === 404) {
        discardPending(s, rid);
        await persist();
        notify('上次请求尚未被受理，输入已放回对话框。');
        return;
      }
      throw e;
    }
    assertOwner(owner, key);
    if (s.pending !== rid) return;
    if (result.status === 'completed') {
      const rawText = result.result?.assistant_text ?? result.assistant_text;
      const parsed = parseInnerOs(rawText || '', !!s.roleSnapshot && s.roleSnapshot.innerOs !== false);
      const text = parsed.text;
      if (typeof text !== 'string' || !text.trim())
        throw new Error('请求完成但缺少正文，请保留记录。');
      const user = pendingUser(s, rid);
      if (user) {
        user.requestId = rid;
        if (typeof result.result?.user_text === 'string')
          user.text = result.result.user_text;
      }
      if (
        !s.messages.some((m) => m.role === 'assistant' && m.requestId === rid)
      )
        s.messages.push({
          id: uid(),
          role: 'assistant',
          text,
          at: now(),
          requestId: rid,
          innerOs: result.result?.message?.inner_os || result.message?.inner_os || parsed.innerOs || undefined,
        });
      if (typeof result.conversation_id === 'string')
        s.conversationId = result.conversation_id;
      if (Number.isInteger(result.conversation_revision))
        s.revision = result.conversation_revision;
      s.pending = undefined;
      s.pendingText = undefined;
      clearPendingNotice(s);
      s.status = 'idle';
      s.updatedAt = now();
      app.partial = '';
    } else if (['failed', 'cancelled'].includes(result.status))
      discardPending(s, rid);
    else {
      s.status = 'uncertain';
      throw new Error('上次请求仍在进行，请稍后查询或停止。');
    }
    await persist();
  })();
  recoveryJobs.set(jobKey, job);
  try {
    await job;
  } finally {
    if (recoveryJobs.get(jobKey) === job) recoveryJobs.delete(jobKey);
  }
}
export async function sendMessage(
  s: Session,
  text: string,
  inputAudio?: Uint8Array,
) {
  text = text.trim();
  if ((!text && !inputAudio) || app.busy || app.connecting) return;
  if (!app.authenticated || !api || (!api.business && !connection)) {
    app.authOpen = true;
    return;
  }
  if (text.length > CHAT_INPUT_LIMIT) {
    app.drafts[s.id] = text;
    notify('输入超过 800 字符，请拆分内容。');
    return;
  }
  if (api.business) {
    if ((inputAudio || s.audio) && s.model && s.model !== 'qwen3.7-plus') {
      report(new Error('此模型仅支持文字，请关闭语音或切换模型。'));
      return;
    }
    await sendBusinessMessage(s, text, api.business, inputAudio);
    return;
  }
  const owner = identity,
    key = app.key,
    client = connection!,
    ownerApi = api,
    epoch = ++generationEpoch;
  app.busy = true;
  app.busyLabel = '正在回复';
  app.currentSessionId = s.id;
  app.partial = '';
  app.error = '';
  let userMessage: Message | undefined,
    rid = '',
    started = false;
  try {
    if (s.pending) {
      const previous = s.pending,
        previousText = s.pendingText;
      await recoverSession(s);
      assertOwner(owner, key, epoch);
      if (s.pending) return;
      if (
        s.messages.some(
          (m) => m.role === 'assistant' && m.requestId === previous,
        )
      ) {
        if (text !== previousText) app.drafts[s.id] = text;
        notify('上次回复已恢复，本次没有重复发送。');
        return;
      }
    }
    const args = await prepare(s, text.length);
    assertOwner(owner, key, epoch);
    if (app.drafts[s.id] === text) app.drafts[s.id] = '';
    rid = uid();
    userMessage = {
      id: uid(),
      role: 'user',
      stateSnapshot: playerMessageSnapshot(s),
      text: text || '语音识别中…',
      at: now(),
      requestId: rid,
    };
    s.messages.push(userMessage);
    s.pending = rid;
    s.pendingText = text;
    startPending(s);
    s.status = 'running';
    s.choices = [];
    await persist();
    assertOwner(owner, key, epoch);
    started = true;
    const result = await client.generate({
      ...args,
      configurationId: s.configurationId || app.defaultConfiguration,
      text,
      requestId: rid,
      audio: s.audio,
      inputAudio,
      onSession: async (binding) => {
        assertOwner(owner, key, epoch);
        s.conversationId = binding.conversationId;
        s.revision = binding.revision;
        await persist();
        assertOwner(owner, key, epoch);
      },
      onDelta: (value) => {
        if (owner === identity && key === app.key && epoch === generationEpoch)
          app.partial = parseInnerOs(value, !!s.roleSnapshot && s.roleSnapshot.innerOs !== false).text;
      },
      onTranscript: (value) => {
        if (
          owner === identity &&
          key === app.key &&
          epoch === generationEpoch &&
          userMessage
        )
          userMessage.text = value;
      },
      onAudio: (event) => {
        if (owner === identity && key === app.key) audioListener?.(event);
      },
    });
    assertOwner(owner, key);
    if (s.pending !== rid) return;
    s.conversationId = result.conversationId;
    s.revision = result.revision;
    if (result.transcript && userMessage) userMessage.text = result.transcript;
    const parsedReply = parseInnerOs(
      result.text,
      !!s.roleSnapshot && s.roleSnapshot.innerOs !== false,
    );
    if (!s.messages.some((m) => m.role === 'assistant' && m.requestId === rid))
      s.messages.push({
        id: uid(),
        role: 'assistant',
        text: parsedReply.text,
        at: now(),
        requestId: rid,
        innerOs: parsedReply.innerOs || undefined,
      });
    s.status = 'idle';
    s.pending = undefined;
    s.pendingText = undefined;
    clearPendingNotice(s);
    s.updatedAt = now();
    s.unread = app.route.id !== s.id && app.route.page !== 'homeCore';
    app.partial = '';
    await persist();
    if (app.data.preferences.replyHints && epoch === generationEpoch) {
      app.busyLabel = '正在准备回复提示';
      try {
        const raw = await helperRequest(
          '根据最后一段故事或角色对话，写3个玩家可以选择的简短回复。只输出JSON字符串数组，每项不超过30字，不替玩家决定。',
          (s.roleSnapshot?.presentation?.version === 2 ? plainProse(parsedReply.text) : parsedReply.text).slice(-2500),
          s.configurationId || app.defaultConfiguration,
        );
        assertOwner(owner, key, epoch);
        const choices = JSON.parse(
          raw.replace(/^```(?:json)?\s*|\s*```$/g, ''),
        );
        if (Array.isArray(choices))
          s.choices = choices
            .filter((x) => typeof x === 'string' && x.length <= 50)
            .slice(0, 3);
        await persist();
      } catch {
        if (owner === identity && key === app.key)
          notify('正文已保存，回复提示暂未生成。');
      }
    }
  } catch (e) {
    if (owner !== identity || key !== app.key) return;
    const error = e as any;
    if (error.details?.conversationId && s.pending === rid)
      s.conversationId = error.details.conversationId;
    if (rid && s.pending === rid) {
      if (
        !started ||
        error.details?.submitted === false ||
        ['failed', 'cancelled'].includes(error.details?.terminalStatus)
      )
        discardPending(s, rid);
      else {
        s.status = 'uncertain';
        if (error.details?.timeout) s.pendingNotice = '超时';
        if (error.code === 'cancelled')
          try {
            await ownerApi.request(
              'requests/' + encodeURIComponent(rid) + '/cancel',
              'POST',
              {},
            );
            assertOwner(owner, key);
            await recoverSession(s);
          } catch {
            /* Keep uncertain until an authoritative result can be read. */
          }
      }
    } else if (!rid && text && !app.drafts[s.id]) app.drafts[s.id] = text;
    if (owner === identity && key === app.key) {
      await persist().catch(() => {});
      if (owner === identity && key === app.key) report(e);
    }
  } finally {
    if (owner === identity && key === app.key) {
      app.busy = false;
      app.busyLabel = '';
    }
  }
}
let audioListener: ((event: unknown) => void) | undefined;
export function setAudioListener(
  listener: ((event: unknown) => void) | undefined,
) {
  audioListener = listener;
}
export function cancelGeneration() {
  if (activeBusinessTask) {
    const task = activeBusinessTask;
    task.controller.abort();
    if (task.id)
      void task.client
        .write('/tasks/' + task.id + '/cancel', 'POST', {})
        .catch(report);
  } else if (api?.business) {
    const s = sessionFor();
    if (s?.pending)
      void api.business
        .write('/tasks/' + s.pending + '/cancel', 'POST', {})
        .then(() => recoverSession(s))
        .catch(report);
  }
  ++generationEpoch;
  connection?.cancel();
  helper?.cancel();
  if (app.busy) app.busyLabel = '正在停止';
}
export async function rollback(s: Session, messageId: string) {
  if (app.busy) throw new Error('请先停止生成。');
  if (api?.business) {
    const client = api.business,
      owner = identity;
    await persist();
    const conv = client.conversation(s);
    await client.write(`/conversations/${conv.id}/rollback`, 'POST', {
      revision: conv.revision,
      message_id: messageId,
    });
    assertOwner(owner, app.key);
    await client.refresh(s);
    await refreshBusinessMemories(s, client);
    notify('已回溯，原文仍保留在历史中。');
    return;
  }
  const i = s.messages.findIndex((m) => m.id === messageId);
  if (i < 0) return;
  const removed = new Set(s.messages.slice(i).map((m) => m.id));
  s.messages = s.messages.slice(0, i);
  s.summary = '';
  s.conversationId = '';
  s.pending = undefined;
  clearPendingNotice(s);
  s.status = 'idle';
  s.choices = [];
  app.data.memories = app.data.memories.filter(
    (m) =>
      !(
        m.sourceSessionId === s.id &&
        m.sourceMessageIds.some((id) => removed.has(id))
      ),
  );
  await persist();
  notify('已回溯，后续生成将使用保留的历史。');
}
export async function generateCandidates(
  s: Session,
  m: Message,
  instruction = '',
) {
  if (app.busy || app.connecting) return;
  if (!app.authenticated) {
    app.authOpen = true;
    return;
  }
  if (api?.business) {
    const owner = identity,
      client = api.business;
    app.busy = true;
    app.busyLabel = '正在生成候选';
    try {
      await persist();
      const conv = client.conversation(s);
      const result = await runBusinessTask(client, `/conversations/${conv.id}/candidates`, {
        expected_revision: conv.revision,
        instruction,
      });
      assertOwner(owner, app.key);
      await client.refresh(s);
      await refreshBusinessMemories(s, client);
      const fresh = s.messages.find((x) => x.id === m.id);
      if (fresh) Object.assign(m, fresh);
      return result.candidate?.id as string | undefined;
    } finally {
      if (owner === identity) {
        app.busy = false;
        app.busyLabel = '';
      }
    }
  }
  if (s.pending) throw new Error('请先查询并确认上次请求结果。');
  const index = s.messages.findIndex((message) => message.id === m.id);
  if (index !== s.messages.length - 1 || m.role !== 'assistant') {
    notify('候选重说用于最后一条角色回复，历史消息可先回溯。');
    return;
  }
  if (instruction.length > 100)
    throw new Error('改写要求请控制在 100 字以内。');
  const owner = identity,
    key = app.key,
    epoch = ++generationEpoch;
  app.busy = true;
  app.busyLabel = '正在生成候选';
  try {
    const context = s.messages
      .slice(0, index)
      .map((x) => (x.role === 'user' ? '用户：' : '角色：') + x.text)
      .join('\n');
    if (!context.trim()) throw new Error('请先完成一轮对话，再生成回复候选。');
    if (context.length + composition(s).length > 8500)
      throw new Error('历史较长，请继续对话整理上下文后再生成候选。');
    assertOwner(owner, key, epoch);
    const text = await helperRequest(
      composition(s) +
        '\n根据所给对话写最后一轮的另一种合理回复。只输出正文。' +
        (instruction ? '改写要求：' + instruction : ''),
      context,
      s.configurationId || app.defaultConfiguration,
    );
    assertOwner(owner, key, epoch);
    if (!text.trim()) throw new Error('候选没有返回正文，原回复已保留。');
    if (!m.candidates) m.candidates = [m.text];
    m.candidates.push(text);
    // Preview candidates are archived; only selectCandidate changes the answer.
    await persist();
    assertOwner(owner, key, epoch);
  } finally {
    if (owner === identity && key === app.key) {
      app.busy = false;
      app.busyLabel = '';
    }
  }
}
export async function selectCandidate(s: Session, m: Message, index: number) {
  if (app.busy || app.connecting) return;
  if (api?.business) {
    const cid = m.candidateIds?.[index];
    if (!cid) throw new Error('候选不存在。');
    const owner = identity,
      client = api.business,
      conv = client.conversation(s);
    await client.write(
      `/conversations/${conv.id}/candidates/${cid}/select`,
      'POST',
      { revision: conv.revision },
    );
    assertOwner(owner, app.key);
    await client.refresh(s);
    await refreshBusinessMemories(s, client);
    return;
  }
  if (s.pending) throw new Error('请先确认未完成请求的结果。');
  if (s.messages.at(-1)?.id !== m.id || m.role !== 'assistant')
    throw new Error('只能切换最后一条角色回复。');
  if (
    !Number.isInteger(index) ||
    index < 0 ||
    typeof m.candidates?.[index] !== 'string'
  )
    throw new Error('候选不存在。');
  if (!m.candidates[index].trim()) throw new Error('候选正文为空。');
  m.text = m.candidates[index];
  m.selectedCandidate = index;
  s.conversationId = '';
  s.revision = 0;
  s.summary = '';
  s.checkpoint = 0;
  s.choices = [];
  delete app.data.drafts['binding:' + s.id];
  delete app.data.drafts['bindingConfig:' + s.id];
  await persist();
}
