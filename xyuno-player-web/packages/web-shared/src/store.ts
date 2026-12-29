import { startTiming, markReply } from './services/reply-timing';
import { generationErrors } from './services/user-messages';
import { CHAT_INPUT_LIMIT } from '../../contracts/runtime/context-policy.mjs';
import { parseCreatorJSON } from '../../contracts/runtime/creator-ai.mjs';
import { nextTick, reactive, shallowRef, watch } from 'vue';
import { playerPlatform } from './services/player-platform';
import { resolveLocalTestKey } from './services/local-test-session';
import { applyPlatformTheme } from './services/platform-theme';
import { isSaveFailure, ownSaveFailure, isUpstreamCongestion, sessionUiError } from './services/error-feedback';
import type {
  Capabilities,
  Configuration,
  GameplayValue,
  Message,
  RoleCard,
  Session,
  Story,
  Target,
  Workspace,
} from '../../contracts/types';
import { emptyWorkspace, builtInStories } from './catalog';
import { allRoutes, routeFamily } from './routes';
import { GatewayApi } from './services/api';
import { ChatConnection } from './services/chat';
import { BusinessWorkspace, isUncertainResponse, type WorkSaveIssue } from './services/business';
import { BusinessEvents, opusBase64 } from './services/business-events';
import { authoringBudget, authorSaveLimit, type RoleTemplate } from './services/authoring-budget';
import { presentationInitialValues, renderPresentation, type RenderPresentationOptions } from '../../contracts/runtime/role-presentation.mjs';
import { dialogueMode } from '../../contracts/runtime/pure-chat.mjs';
import { plainProse } from '../../contracts/runtime/semantic-prose.mjs';
import { splitChatImages } from '../../contracts/runtime/chat-images.mjs';
import { parseInnerOs, stripInnerOs } from '../../contracts/runtime/inner-os.mjs';
import { editReplyText } from '../../contracts/runtime/reply-edit.mjs';
import { characterNameOf, isMultiCharacterCard } from '../../contracts/runtime/character-contract.mjs';
import { localRoleFields, localSessionPrompt } from './services/local-role-prompt';
import { renderLingxinRole, LINGXIN_ROLE_LIMIT } from '../../contracts/lingxin/role-prompt-budget.mjs';
export { rolePrompt } from './services/local-role-prompt';
import { prepareComposer, readSessionUi, writeSessionUi } from './services/session-ui';
import { browserCache, cacheEntries, cacheKeys, cacheTabId, migrateWorkspaceCache } from './services/browser-cache';
import { migrateLegacyCache } from './services/legacy-cache';
import { emailAuthRequest } from './services/email-auth';
import { installBrowserSession, clearBrowserSession, type BrowserSession } from './services/browser-session';
import { authorUnits, selectedContent, storiesOf } from '../../contracts/runtime/story-lines.mjs';
import { recordDiagnostic } from './services/diagnostics';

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
    notify('本地存储异常，请尽快导出重要数据');
  }
}
// Retired feed links remain compatible, but only discovery is exposed.
const visibleTarget = (target: Target): Target =>
  target.page === 'follow' ? {page:'discover',tab:'following'} :
  target.page === 'homeCore' ? {page:'discover'} :
  target.page === 'activityCenter' ? {page:'splash'} :
  target.page === 'membership' ? {page:'charging', tab:'membership', id:target.id} :
  target.page === 'points' ? {page:'charging'} : target;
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
    focus: p.get('focus') || undefined,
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
  workspaceStatus: 'idle' as 'idle' | 'loading' | 'ready' | 'error',
  workspaceError: '',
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
  // Navigation can change currentSessionId while a send is still preparing.
  deviceGeneration: undefined as {sessionId:string; key:string} | undefined,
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
/** Model transport capabilities loaded from the authenticated business API. */
export const modelStreamingCapabilities = new Map<string, boolean>();
// Only the browser that submitted this turn may animate its newly saved reply.
export const bufferedFreeMessageId = shallowRef('');
export const livePanel = shallowRef<{
  requestId: string;
  variables: Record<string, GameplayValue>;
  reached: Set<string>;
  panels: Partial<Record<'before' | 'after', string>>;
}>();

function mergeLivePanel(s: Session, requestId: string, event: any) {
  const previous = livePanel.value?.requestId === requestId ? livePanel.value : undefined;
  const last = s.messages.slice().reverse().find(message => message.role === 'assistant');
  const definitions = s.roleSnapshot?.variables;
  const reached = new Set(previous?.reached);
  const variables = { ...(previous?.variables ?? {
    ...presentationInitialValues(definitions), ...last?.stateSnapshot?.variables,
  }) } as Record<string, GameplayValue>;
  for (const update of Array.isArray(event.updates) ? event.updates : []) {
    if (!update || typeof update.key !== 'string' || !definitions || !Object.hasOwn(definitions, update.key)) continue;
    reached.add([update.side,update.key,update.index ?? ''].join(':'));
    if (update.held === true) continue;
    if (update.index === undefined) variables[update.key] = update.value;
    else if (Number.isInteger(update.index) && update.index >= 0 && update.index < 64) {
      const lastValue = variables[update.key];
      const items = Array.isArray(lastValue) ? [...lastValue] : [];
      items[update.index] = update.value;
      variables[update.key] = items;
    }
  }
  const panels = { ...previous?.panels };
  for (const side of ['before', 'after'] as const)
    if (typeof event.panels?.[side] === 'string') panels[side] = event.panels[side];
  livePanel.value = { requestId, variables, panels, reached };
}
type ChatQuote = {purpose_revision?:number;prices?:Record<string,number>;free_prices?:Record<string,number>;model:string;revision:number;max_charge:number;available:boolean;wallet_available?:number;
  daily_free?:{unlimited:boolean;limit:number;signed_in:boolean;remaining:number|null};short_memory?:{charge_below:number;default_interval:number}};
export const chatAvailable = shallowRef<number>();
export const chatQuotes = reactive(new Map<string,ChatQuote>());
export const chatBillNotice = reactive({session:'',key:'',message:'',charged:false});
let modelRead = 0;
let loadingConfiguration: string | undefined;
const offerConfiguration = shallowRef<string>();
export function needsModelSwitch(session: Session) {
  if (offerConfiguration.value === undefined ||
      offerConfiguration.value !== (session.configurationId || app.defaultConfiguration)) return false;
  const model = session.model || 'bluecatfree';
  return !modelStreamingCapabilities.has(model) || chatQuotes.get(model)?.available === false;
}
function resetModels() {
  offerConfiguration.value = undefined;
  chatQuotes.clear();
  chatAvailable.value = undefined;
  modelStreamingCapabilities.clear();
}
function clearChatOffers() {
  ++modelRead;
  loadingConfiguration = undefined;
  resetModels();
  Object.assign(chatBillNotice,{session:'',key:'',message:'',charged:false});
}
export function quoteLabel(model?:string, { showPrice = true, operation = '' } = {}) {
  const q = chatQuotes.get(model || 'bluecatfree');
  if (!q) return chatQuotes.size ? '当前模型暂不可用，请切换模型' : '';
  if (!q.available) return '当前模型暂不可用，请切换模型';
  if (q.daily_free && (operation || showPrice)) return q.daily_free.unlimited
    ? '会员生效中 · FREE 对话和记忆不限轮次，不扣电量'
    : 'FREE 今日剩余 '+q.daily_free.remaining+' 次 · 04:00 自动刷新 · 自动压缩不计次，对话和手动重建记忆各用 1 次，不扣电量';
  if (q.prices && operation && Object.values(q.prices).some(Boolean)) {
    const p=q.prices;
    const label:Record<string,string>={turn:'聊天',replace:'修改重发',candidate:'重说',rewrite:'改写'};
    const fee=label[operation]+' '+p[operation]/1000000+' 电量/次'+(q.free_prices?.[operation]
      ? ' · 可用 '+q.free_prices[operation]/1000000+' 免费电量抵扣（限时优先）' : '');
    if (operation==='candidate'||operation==='rewrite') return fee;
    const memory=[['摘要',p.summary],[q.short_memory ? '短记忆（周期低于'+q.short_memory.charge_below+'轮）' : '短记忆',p.short],['长记忆',p.long]] as const;
    const charged=memory.filter(([,cost])=>cost).map(([name,cost])=>name+' '+cost/1000000);
    return fee+(charged.length ? ' · '+charged.join('、')+' 电量/项，保存后另扣' : '');
  }
  if (!showPrice) return !q.prices && q.max_charge && operation
    ? `回复、记忆每次各 ${q.max_charge/1000000} 电量` : '';
  const balance = chatAvailable.value == null ? '' : `可用 ${chatAvailable.value/1000000} 电量 · `;
  if (q.prices) {
    const names:Record<string,string>={turn:'聊天',replace:'修改重发',candidate:'重说',rewrite:'改写',summary:'摘要',short:'短记忆',long:'长记忆',regenerate:'手动重建'};
    const prices=q.prices;
    if (q.short_memory && prices.short) names.short+='（周期低于'+q.short_memory.charge_below+'轮）';
    const items=Object.keys(names).filter(k=>model!=='bluecatfree'||k!=='long');
    if (items.every(k=>prices[k]===0)) return balance+'聊天和记忆免费';
    const free=items.filter(k=>q.free_prices?.[k]).map(k=>names[k]+' '+q.free_prices![k]/1000000);
    const discount=free.length ? '。免费电量抵扣（限时优先）'+free.join(' · ')+' 电量/次' : '';
    return balance+items.map(k=>names[k]+' '+prices[k]/1000000).join(' · ')+' 电量/次'+discount+'。部分回复和拒答计费，记忆保存成功才计费';
  }
  return balance + (q.max_charge ? `回复、记忆每次各 ${q.max_charge/1000000} 电量。服务器收到模型回复即扣一次，含部分回复和拒答，后续解析失败仍计费。未回复不收聊天费，记忆按成功次数另扣，玩家偏好免费` : '每次 0 电量');
}
// The picker and conversation share one catalog. A slower read must not
// replace a newer selection, even when both reads belong to the same login.
export async function readChatModels(client: BusinessWorkspace, configuration: string) {
  const request = ++modelRead, owner = identity;
  loadingConfiguration = configuration;
  // During a same-configuration refresh keep the last labels in the picker,
  // but invalidate submission until the new read succeeds.
  if (configuration !== offerConfiguration.value) resetModels();
  if (client.device) offerConfiguration.value = undefined;
  try {
    const result = await client.read('/models?configuration_id=' + encodeURIComponent(configuration));
    if (owner === identity && client === businessClient() && request === modelRead && Array.isArray(result.items)) {
      setModelStreamingCapabilities(result.items);
      client.device?.setModelCatalog(modelStreamingCapabilities.keys());
      offerConfiguration.value = configuration;
    }
    return result;
  } finally {
    if (request === modelRead) {
      loadingConfiguration = undefined;
      if (offerConfiguration.value === undefined) resetModels();
    }
  }
}
export async function loadChatQuotes(configuration: string) {
  const client = businessClient();
  if (!client?.local('/conversations')) return;
  try { await readChatModels(client, configuration); }
  catch { /* A new click can retry the catalog read, never the turn. */ }
}

type ChatSelection = {
  owner: number; room: string; configuration: string; model: string;
  chat_quote?: Pick<ChatQuote, 'model' | 'revision' | 'max_charge' | 'purpose_revision'> & { rule_version: 2 };
};
// Only chat_quote goes on the wire. Keep the click's scope across input
// moderation, foreground acquisition and workspace persistence.
export function confirmedQuote(s: Session, candidate = false, prior?: ChatSelection,
  conversation?: { model?: string; configuration_id?: string }): ChatSelection | undefined {
  const model = s.model || 'bluecatfree', configuration = s.configurationId || app.defaultConfiguration;
  const selection = { owner: identity, room: s.id, configuration, model };
  if (prior && (prior.owner !== identity || prior.room !== s.id || prior.configuration !== configuration ||
      prior.model !== model || (conversation?.model && conversation.model !== model) ||
      (conversation?.configuration_id && conversation.configuration_id !== configuration))) {
    notify('会话或模型已变化，本次未发送。请重新确认。');
    return;
  }
  if (!businessClient()?.device) return selection;
  const q = offerConfiguration.value === configuration ? chatQuotes.get(model) : undefined;
  const external = model !== 'bluecatfree';
  const unpriced = !external && offerConfiguration.value === configuration && modelStreamingCapabilities.has(model) && !chatQuotes.size;
  if (!unpriced && (!q || q.model !== model || q.available !== true ||
      !Number.isSafeInteger(q.revision) || q.revision <= 0 || q.revision > 2147483647 ||
      !Number.isSafeInteger(q.max_charge) || q.max_charge < 0 || q.max_charge > 9e15 ||
      (q.prices && !q.daily_free && q.purpose_revision === undefined) ||
      (q.purpose_revision !== undefined && (!Number.isSafeInteger(q.purpose_revision) || q.purpose_revision <= 0)) ||
      (external && !candidate && !modelStreamingCapabilities.get(model)))) {
    const missing = offerConfiguration.value === configuration && !modelStreamingCapabilities.has(model);
    if (loadingConfiguration !== configuration) void loadChatQuotes(configuration);
    notify(missing || q?.available === false ? '当前模型暂不可用，请切换模型。' : '模型报价尚未就绪，本次未发送。请确认报价后再试。');
    return;
  }
  if (prior) {
    const previous = prior.chat_quote;
    if (previous?.model !== q?.model || previous?.revision !== q?.revision || previous?.max_charge !== q?.max_charge ||
        previous?.purpose_revision !== q?.purpose_revision) {
      notify('模型报价已变化，本次未发送。请确认新价格后再试。');
      return;
    }
    return prior;
  }
  return q ? { ...selection, chat_quote: { model, revision:q.revision, max_charge:q.max_charge,
    rule_version:2, purpose_revision:q.purpose_revision } } : selection;
}
function chargeText(item:{charged?:number;free_charged?:number;timed_share?:number;timed_general_share?:number}) {
  const free=item.free_charged || 0;
  const timed=Math.min(item.timed_share || 0,free);
  const general=item.charged || 0;
  const temporary=Math.min(item.timed_general_share || 0,general);
  return [timed && timed/1000000+' 限时免费电量',free>timed && (free-timed)/1000000+' 永久免费电量',
    temporary && temporary/1000000+' 限时通用电量',general>temporary && (general-temporary)/1000000+' 永久通用电量'].filter(Boolean).join(' + ');
}
function displayBill(key:string,bill:any) {
  if (key !== chatBillNotice.key) return;
  const freeQuote=chatQuotes.get('bluecatfree');
  if (freeQuote && bill?.daily_free) freeQuote.daily_free=bill.daily_free;
  if (bill?.wallet_available != null) chatAvailable.value = bill.wallet_available;
  if (bill?.rule_version===2) {
    const messages:string[]=[];
    const items=[bill,...(bill.memories || [])];
    const pending=items.some(item=>item.held>0 || item.free_held>0);
    const insufficient=items.some(item=>item.reason==='insufficient_balance');
    const freeShort=items.some(item=>item.reason==='free_balance_insufficient');
    if (chargeText(bill)) messages.push('聊天已扣 '+chargeText(bill));
    else if (bill.price && bill.operation!=='memory_task' && bill.state!=='queued' && !bill.held && !bill.free_held) messages.push('聊天未扣电');
    for (const memory of bill.memories || []) {
      if (chargeText(memory)) messages.push('记忆已扣 '+chargeText(memory));
    }
    if (pending) messages.push('生成结果待核对，请查看消耗明细');
    if (items.some(item=>item.reason==='free_daily_limit')) messages.push('今日 FREE 次数已用完，下次将在北京时间 04:00 自动刷新');
    if (insufficient) messages.push('可用电量不足，请补充电量或切换免费模型');
    if (freeShort) messages.push('免费电量不足');
    // The panel suppresses routine receipts only. A posted item must
    // never hide a warning about another item in the same operation.
    chatBillNotice.charged=!pending && !insufficient && !freeShort && items.some(item=>item.charged || item.free_charged) &&
      items.every(item=>item.state==='charged' || item.state==='free');
    chatBillNotice.message=messages.length ? messages.join('，')+'。' : '';
    return;
  }
  chatBillNotice.charged = bill?.state === 'charged';
  chatBillNotice.message = !bill ? '扣电状态待确认，请查看消耗明细，勿重复提交。'
    : bill.state === 'charged' ? `模型已受理，已扣 ${bill.charged/1000000} 电量。`
    : bill.state === 'rejected' ? '未派发，未扣电。'
    : bill.state === 'stopped' || bill.state === 'released' ? '未扣电，预留已释放。'
    : bill.state === 'free' ? '' : `已预留 ${bill.held/1000000} 电量，受理待核实，请查看消耗明细。`;
}
async function checkBill(client:BusinessWorkspace,key:string,stop=false) {
  try {
    const path='/local-chat/billing/'+encodeURIComponent(key);
    const result = stop ? await client.write(path,'POST',{}) : await client.read(path);
    displayBill(key,result.billing);
    if (stop && (['pending','reserved'].includes(result.billing?.state) ||
        result.billing?.memories?.some((item:{held:number;free_held:number})=>item.held>0 || item.free_held>0)))
      setTimeout(()=>{if (chatBillNotice.key === key) void checkBill(client,key);},1200);
  } catch { displayBill(key,null); }
}
function setModelStreamingCapabilities(
  rows: Array<{ id?: unknown; stream?: unknown; chat_quote?:ChatQuote }>,
) {
  resetModels();
  for (const row of rows) {
    if (typeof row.id === 'string') {
      modelStreamingCapabilities.set(row.id, row.stream === true);
      if (row.chat_quote) {
        chatQuotes.set(row.id,row.chat_quote);
        chatAvailable.value = row.chat_quote.wallet_available;
      }
      else chatQuotes.delete(row.id);
    }
  }
}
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
export function currentNavigationEntry() { return navigationEntryId; }
function routeUrl(target: Target) {
  const query = new URLSearchParams();
  if (target.id) query.set('id', target.id);
  if (target.focus) query.set('focus',target.focus);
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
// Only the initial route belongs to this reload. Later visits (even to the
// same room) get a new route object and keep their normal entry behaviour.
export const reloadedConversation = routeFamily(app.route.page) === 'conversation' &&
  (performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload'
  ? app.route : undefined;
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
    notify('该功能即将上线，敬请期待');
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
  if (app.route.page === 'chargingOrders') return setRoute({page:'charging'}, true);
  if (['charging','walletLedger'].includes(app.route.page)) return setRoute({page:'profile',tab:'wallet'},true);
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
export const toastHost = shallowRef<HTMLDialogElement>();
export function notify(message: string, host?: HTMLDialogElement) {
  toastHost.value = host;
  app.toast = message;
  clearTimeout(toastTimer);
  if (message) toastTimer = setTimeout(() => { app.toast = ''; toastHost.value = undefined; }, 5000);
}
type MemoryFailure = NonNullable<Session['memoryNoticeReason']>;
const memoryFailureMessages: Partial<Record<MemoryFailure, string>> = {
  moderation: '有些记忆因为神秘力量被拦截，不过聊天记录还在哦～ [MEM-001]',
  invalid_output: '有些记忆因为神秘力量被拦截，不过聊天记录还在哦～ [MEM-002]',
};
type MemoryNotice = { id: string; reason?: MemoryFailure };
const memoryNotices = new WeakMap<BusinessWorkspace, Map<string, MemoryNotice>>();
function acknowledgeMemoryNotice(s: Session): MemoryFailure | undefined {
  const client = api?.business, notice = s.compressionNoticeId || s.memoryNoticeId;
  if (!client || !app.authenticated || app.connecting || !notice || !app.data.sessions.includes(s)) return;
  let seen = memoryNotices.get(client);
  if (!seen) { seen = new Map(); memoryNotices.set(client, seen); }
  const section = 'memory-notice:' + s.conversationId;
  const previous = seen.get(s.conversationId) ?? readSessionUi<MemoryNotice>(client.account.account_id, section, { id: '' });
  // A successful compression retains the previous discard ID and reason on the server.
  const reason = notice === s.memoryNoticeId ? s.memoryNoticeReason || 'moderation' : undefined;
  if (previous.id === notice && previous.reason === reason) return;
  const current = { id: notice, reason };
  seen.set(s.conversationId, current);
  writeSessionUi(client.account.account_id, section, current);
  // Existing tabs may have acknowledged this exact job before reasons were stored.
  if (previous.id !== notice && previous.reason !== reason) return reason;
}
export function notifyMemoryDiscard(s: Session) {
  const reason = acknowledgeMemoryNotice(s);
  if (!reason) return false;
  const message = memoryFailureMessages[reason];
  if (!message) return false;
  notify(message);
  return true;
}
export function report(e: unknown) {
  if (isSaveFailure(e)) return;
  recordDiagnostic(e);
  const message = e instanceof Error ? e.message : String(e);
  notify(message);
}
export function reportReply(e: unknown, fallback?: string, canQuery = false) {
  const {code = '', details, status, deliveryKey} = (e || {}) as {
    code?: string; details?: {chatBill?: boolean; terminalStatus?: string}; status?: number; deliveryKey?: string;
  };
  recordDiagnostic(e, { requestId: deliveryKey });
  if (code === 'cancelled' || isSaveFailure(e)) return;
  if (code==='delivery_changed' && status===409)
    return notify('聊天服务已更新，本次未发送。请刷新后再试。');
  if (code==='delivery_unavailable') return notify('无法确认聊天服务状态，本次未发送。请刷新后再试。');
  const checkBill = !!details?.chatBill;
  const specific = ['reply_parse_failed','empty_response','upstream_empty_response','content_rejected'].includes(code);
  if (fallback && !specific) return notify(fallback);
  // A lost response is not evidence of failure. Keep the original request
  // and never suggest a second submission while the outcome is unknown.
  const pending: Record<string, string> = {
    connection_error: '当前网络不稳定，请查询原请求的结果，勿重复发送。 [NET-001]',
    request_state_unknown: '请求状态待确认，请查询原请求的结果，勿重复发送。 [NET-002]',
    invalid_response: '暂未读到完整结果，请查询原请求，勿重复发送。',
    unconfirmed_response: '生成结果尚未确认，请查询原请求，勿重复发送。 [MDL-004]',
    provider_result_unknown: '生成结果尚未确认，请查询原请求，勿重复发送。 [MDL-004]',
    task_submission_unknown: '尚未确认是否提交成功，请查询原请求，勿重复发送。',
    task_pending: '回复仍在处理中，请查询原请求，勿重复发送。',
  };
  // The local task can be final even when the provider's outcome is unknown.
  const terminalReason = details?.terminalStatus === 'failed' &&
    (code === 'connection_error' || (code === 'provider_result_unknown' && !canQuery));
  if (Object.hasOwn(pending,code) && !terminalReason) {
    if (!details?.terminalStatus && (canQuery || deliveryKey)) return;
    return notify(pending[code]);
  }
  const messages: Record<string, string> = {
    content_rejected: '内容被神秘力量拒绝，请换种说法重试～ [REJECTED]',
    provider_rate_limited: '上游模型繁忙，请稍后再试～ [MDL-001]',
    provider_rejected: '上游模型繁忙，请稍后再试～ [MDL-002]',
    provider_http_error: '上游模型繁忙，请稍后再试～ [MDL-002]',
    upstream_unavailable: '上游模型繁忙，请稍后再试～ [MDL-002]',
    agent_inference_unavailable: '上游模型繁忙，请稍后再试～ [MDL-002]',
    empty_response: '模型没有返回正文，请稍后重试。 [MDL-003]',
    upstream_empty_response: '模型没有返回正文，请稍后重试。 [MDL-003]',
    reply_parse_failed: '已收到模型输出，但未能解析出有效正文。 [MDL-005]',
    connection_error: '当前网络连接异常。 [NET-001]',
    provider_result_unknown: '本轮未收到回复，上游模型的生成结果尚未确认。 [MDL-004]',
    inference_capacity: '当前排队已满，请稍后再试。',
    generation_timeout: '等待回复超时，原对话已保留。',
    not_sent: '本次请求未派发，原对话已保留。',
    rate_limited: '操作过于频繁，请稍后再试。',
    upstream_congested: '网络有点拥堵，稍后再试一下吧~',
    upstream_busy: '上游模型繁忙，请稍后再试。',
    upstream_timeout: '等待模型回复超时。',
    delivery_conflict: '本机进度已变化，已保留当前分支。',
    conversation_busy: '当前回复仍在处理中，请查询原请求。',
    insufficient_balance: '可用电量不足，请补充电量或切换免费模型。',
    free_daily_limit: '今日 FREE 次数已用完，下次将在北京时间 04:00 自动刷新。',
    invalid_model: '模型列表已变化，请重新选择模型。原对话已保留。',
    model_not_available: '当前模型暂不可用，请切换模型。原对话已保留。',
    model_route_changed: '模型线路已变更，请确认模型后再试。原对话已保留。',
    chat_price_changed: '电量价格已变化，请刷新并确认聊天与记忆单价。',
    chat_price_unavailable: '当前模型暂不可用，请刷新或切换模型。',
  };
  if (['free_daily_limit','insufficient_balance','chat_price_changed','chat_price_unavailable','model_not_available','model_route_changed','invalid_model'].includes(code)) {
    // Preserve the candidate-specific wording, including after a quote change.
    const message = e instanceof Error ? e.message : '';
    if (code==='chat_price_unavailable' && message==='当前模型暂时无法生成候选，原回复已保留。请刷新或切换模型后重试。')
      return notify(message);
    return notify(messages[code]);
  }
  // Device validation can finish before a task exists. Only local wording
  // may cross this boundary, not the exception text of a failed task.
  if (!code && e instanceof Error && [
    '本机状态已变化或空间不足，本次请求尚未发送。','本轮仍在处理中，请查询原结果。',
    '本机会话材料缺失，请重新打开或从备份恢复。','聊天服务版本已变化，请刷新。',
    '无法保存本机记录，请检查设备空间并刷新后重试。','登录状态已变化。',
    '请先查询并确认上次请求结果。','改写要求请控制在 100 字以内。',
    '请先完成一轮对话，再生成回复候选。','历史较长，请继续对话整理上下文后再生成候选。',
    '候选没有返回正文，原回复已保留。',generationErrors.version,
  ].includes(e.message)) return notify(e.message);
  const reason = Object.hasOwn(messages,code) ? messages[code] : '回复未完成，原对话已保留。';
  notify(checkBill && status!==429 ? reason + ' 请核对消耗明细。' : reason);
}
function localName() {
  return (
    'xinyuzhou2:workspace:' +
    (app.authenticated ? String(api?.business?.account?.account_id || 'guest') : 'guest')
  );
}
const liveEditorRecovery = new Map<string, string>();
const pendingCacheClock = new Map<string, { request?: string; at: number }>();
const cacheWarning = () => (playerPlatform ? '此应用的' : '浏览器') + '恢复副本未保存，请保持页面打开并导出本机副本。服务器保存状态另行显示。';
window.addEventListener('xyuno-backup-warning', () => {
  const device=api?.business?.device;
  if (device?.recoveryNotice && !app.connecting) notify(device.recoveryNotice);
});
window.addEventListener('xinyuzhou2:cache-error', event => {
  if ((event as CustomEvent).detail === uiAccount) app.cacheError = cacheWarning();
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
    if (playerPlatform && app.authenticated) {
      const {id,pendingRequestId,pendingSubmission,pendingText,pendingStartedAt,pendingNotice,pendingDialogueMode}=session;
      return {id,pendingRequestId,pendingSubmission,pendingText,pendingStartedAt,pendingNotice,pendingDialogueMode,cachePendingChangedAt:at};
    }
    return { ...session, cachePendingChangedAt: at };
  });
  const value = JSON.stringify({ ...snapshot, sessions, cacheSavedAt: Date.now(), cacheSaveId: saveId });
  try { await browserCache.setItem(key, value); }
  catch (error) {
    if (owner === identity) app.cacheError = cacheWarning();
    if (required) throw new Error('本机请求恢复信息未保存，本次请求尚未发送。');
  }
}
// Export only the current account. Recovery copies never silently overwrite
// newer server data, even if a different window was the last writer.
export async function exportLocalRecovery() {
  const key = localName(), owner = identity;
  try {
    const rows = (await cacheEntries(key)).filter(row => row.key === key || row.key.startsWith(key + ':'));
    if (playerPlatform && app.authenticated) rows.push(...await cacheEntries(key + ':editor:').catch(()=>[]));
    rows.push(...await cacheEntries('xinyuzhou2:session-ui:' + key.split(':').at(-1) + ':composer:'));
    const legacy = await browserCache.getItem('xinyuzhou2:legacy-workspace:' + key.split(':').at(-1));
    if (legacy) rows.push({ key: 'legacy-original', value: legacy });
    if (owner !== identity) return;
    const data = { current: clone(app.data), composer: clone(app.drafts), copies: rows, editors: [...liveEditorRecovery].filter(([name]) => name.startsWith(key + ':')) };
    const file = new Blob([JSON.stringify(data)], { type: 'application/json' });
    if (playerPlatform) {
      await playerPlatform.save(file, 'recovery').catch(() => notify('文件保存失败。'));
      return;
    }
    const url = URL.createObjectURL(file);
    const link = document.createElement('a'); link.href = url; link.download = '芯宇宙-本机恢复副本.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    if (owner !== identity) return;
    // IndexedDB itself may be unavailable: still allow rescue of live edits.
    const file = new Blob([JSON.stringify({ current: app.data, composer: app.drafts, editors: [...liveEditorRecovery].filter(([name]) => name.startsWith(key + ':')) })], { type: 'application/json' });
    if (playerPlatform) {
      await playerPlatform.save(file, 'recovery').catch(() => notify('文件保存失败。'));
      return;
    }
    const url = URL.createObjectURL(file);
    const link = document.createElement('a'); link.href = url; link.download = '芯宇宙-当前页面副本.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
export function cacheEditorRecovery(id: string, content: unknown, save: () => Promise<void>) {
  const owner = identity, key = localName() + ':editor:' + cacheTabId() + ':' + id;
  const value = JSON.stringify(content);
  liveEditorRecovery.set(key, value);
  return save().then(() => {
    if (liveEditorRecovery.get(key) === value) liveEditorRecovery.delete(key);
    if (owner === identity) app.recoveryAvailable = true;
  }).catch(error => {
    if (owner === identity) app.cacheError = cacheWarning();
    throw error;
  });
}
// Only used until already queued snapshots have drained after a rejected creation.
const discardedSessionIds = new Set<string>();
const openingSessions = new Map<string, Promise<void>>();
export function persist(workId?: string): Promise<void> {
  return persistWithRetention([], [], workId);
}
function persistWithRetention(retainDraftIds: string[], manualDeleteIds: string[] = [], workId?: string): Promise<void> {
  if (app.workspaceStatus === 'loading' || app.workspaceStatus === 'error')
    return Promise.reject(new Error('资料尚未恢复，已保留原内容，请先重试加载。'));
  const snapshot = clone(app.data),
    owner = identity,
    client = api;
  const cacheSaveId = uid(), cacheSaveKey = cacheKey();
  const savedCopy = client?.business && app.authenticated
    ? playerPlatform?.storage.saving(client.business.account.account_id) : undefined;
  const cached = cacheWorkspace(snapshot, !client || !app.authenticated, cacheSaveId);
  applyAppearance();
  if (!client || !app.authenticated) {
    return cached.then(() => { if (owner === identity) app.saveState = '已保存在本机'; }).catch(error => {
      if (owner === identity) { app.saveState = '本机保存失败'; app.cacheError = cacheWarning(); }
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
      catch { if (owner === identity) app.cacheError = cacheWarning(); }
      if (owner !== identity) return;
      if (unconfirmedSave === attempt) unconfirmedSave = undefined;
      app.saveError = '';
      app.saveState = workIssues.length ? '部分作品未保存' : '已保存';
      savedCopy?.(!workIssues.length && !client.business?.hasUnconfirmedSave);
    })
    .catch((e) => {
      savedCopy?.(false);
      const failure = ownSaveFailure(e);
      if (owner === identity) {
        app.saveError = failure.message;
        app.saveState = '保存待重试';
      }
      throw failure;
    });
  // A later save can change the visible status before this write settles.
  playerPlatform?.updates?.hold(op);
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
  const savedCopy = client.business && playerPlatform?.storage.saving(client.business.account.account_id);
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
      savedCopy?.(!app.workSaveIssues.length && !client.business.hasUnconfirmedSave);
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
    savedCopy?.(false);
    if (owner === identity) {
      app.saveError = ownSaveFailure(e).message;
      app.saveState = '保存待重试';
    }
  } finally {
    if (!playerPlatform || owner === identity) app.saveRetrying = false;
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
  app.workspaceStatus = 'loading';
  app.workspaceError = '';
  let sessionVerified = false;
  try {
    const legacyKey = typeof input === 'string' ? input.trim() : '';
    const session = typeof input === 'string'
      ? await emailAuthRequest<BrowserSession>('exchange', { sk: legacyKey }) : input;
    if (epoch !== connectionEpoch) return;
    sessionVerified = true;
    const key = installBrowserSession(session);
    const client = new GatewayApi(key);
    const restored = await playerPlatform?.storage.activate(session.account_id,client);
    const capability = await client.request<Capabilities>('capabilities');
    if (epoch !== connectionEpoch) return;
    const consent = await client.request<{
      accepted: boolean;
      version: string;
    }>('webapp/consent');
    if (epoch !== connectionEpoch) return;
    if (!consent.accepted) {
      if (!accept) throw Object.assign(new Error('请先阅读并确认内测协议与隐私政策。'), { code: 'consent_required' });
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
    let cacheFailure = '', hasRecovery = false;
    let cacheStep = '迁移';
    const accountCache = 'xinyuzhou2:workspace:' + session.account_id;
    try {
      await migrateWorkspaceCache(localStorage, accountCache);
      await migrateWorkspaceCache(localStorage, 'xinyuzhou2:legacy-workspace:' + session.account_id);
      cacheStep = '读取';
      recoveryCopies = (await cacheEntries(accountCache + ':tab:')).filter(row => !row.key.endsWith(':ack') && (!playerPlatform || !row.key.includes(':unsynced:')));
      const original = await browserCache.getItem(accountCache);
      if (original) recoveryCopies.push({ key: accountCache, value: original });
      hasRecovery = (await cacheKeys(accountCache + ':')).some(key => /:(editor|unsynced):|:localStorage-original$/.test(key));
      if (playerPlatform && !hasRecovery) {
        // Editor copies retain their web store. Its availability cannot gate chat.
        hasRecovery = !!(await cacheKeys(accountCache + ':editor:').catch(()=>[])).length;
      }
      // Preserve interrupted server saves before this tab writes its next copy.
      for (const row of recoveryCopies.filter(row => row.key.startsWith(accountCache + ':tab:') && !row.key.endsWith(':ack'))) {
        const copy = JSON.parse(row.value);
        if (row.key === accountCache + ':tab:' + cacheTabId()) {
          for (const session of copy.sessions || []) pendingCacheClock.set(row.key + ':' + session.id, {
            request: session.pendingRequestId, at: session.cachePendingChangedAt ?? copy.cacheSavedAt ?? 0,
          });
        }
        if (copy.cacheSaveId && await browserCache.getItem(row.key + ':ack') !== copy.cacheSaveId) {
          cacheStep = '保存';
          await browserCache.setItem(accountCache + ':unsynced:' + copy.cacheSaveId, row.value);
          cacheStep = '读取';
          hasRecovery = true;
        }
      }
      await prepareComposer(session.account_id);
    } catch {
      cacheFailure = cacheStep === '保存' ? cacheWarning() :
        (playerPlatform ? '此应用的' : '浏览器的') + '恢复副本' + cacheStep + '未完成，请重试加载。';
      const original = stored(accountCache);
      if (original) recoveryCopies.push({ key: accountCache, value: original });
    }
    const deliveries = await client.business?.device?.deliveries();
    if (epoch !== connectionEpoch) return;
    connection?.close();
    helper?.close();
    rememberPageScroll();
    uiAccount = '';
    api?.business?.device?.dispose();
    identity++;
    if (playerPlatform) app.saveRetrying = false;
    clearChatOffers();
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
    app.cacheError = cacheFailure;
    app.recoveryAvailable = hasRecovery || recoveryCopies.some(row => row.key === accountCache);
    app.error = '';
    app.currentSessionId = '';
    app.deviceGeneration = undefined;
    app.partial = '';
    app.drafts = {};
    app.sheet = '';
    app.search = '';
    resetNavigation();
    hydrate(saved.state);
    if (client.business) restorePendingSubmissions(recoveryCopies,deliveries);
    if (deliveries?.size) for (const room of app.data.sessions) {
      const key=room.conversationId && deliveries.get(room.conversationId);
      if (!key) continue;
      if (room.pendingRequestId!==key) {
        room.pendingSubmission=undefined;
        room.pendingText=undefined;
      }
      room.pendingRequestId=key;
      room.status='uncertain';
    }
    if (client.business) {
      const device=client.business.device;
      if (device) device.onMemoryNotice=(id,message)=>{
        if (api?.business?.device===device && app.data.sessions.some(s=>s.conversationId===id)) notify(message);
      };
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
    app.workspaceStatus = 'ready';
    if (!cacheFailure) restored?.();
    if (broadcast) announceSessionChange();
    notify(
      client.business?.device?.recoveryNotice || (client.business?.migration.unresolved?.length
        ? '已连接；旧数据已备份，部分历史条目需要核对。'
        : '已连接，角色与进度按当前账号保存。'),
    );
  } catch (e) {
    if (epoch === connectionEpoch) {
      const error = e as { status?: number; code?: string };
      if (sessionVerified && requiresLogin(error)) {
        resetLocalSession();
        app.authOpen = true;
        throw e;
      }
      if (sessionVerified && error.code !== 'consent_required') {
        app.workspaceStatus = 'error';
        app.workspaceError = '资料暂未加载完成，原内容仍保留。请重试加载，无需重新输入密码。';
        app.authOpen = false;
        app.ready = true;
        return;
      }
      app.workspaceStatus = 'idle';
      throw e;
    }
  } finally {
    if (epoch === connectionEpoch) app.connecting = false;
  }
}
function announceSessionChange() {
  try { localStorage.setItem('xinyuzhou2:auth-changed', uid()); } catch { /* Requests still recheck the server session. */ }
}
export function finishNativeDeactivation(pending:boolean) {
  if (!playerPlatform) return;
  // The native success callback has already revoked this exact session.
  resetLocalSession();
  announceSessionChange();
  notify(pending
    ? '账户已注销，本账号在此应用中的记录已锁定。请重新打开应用以继续清理。其他设备及已导出的备份不受影响。'
    : '账户已注销，公开内容已下架。本账号在此应用中的聊天记录已清理。其他设备及已导出的备份不受影响。');
}
export async function disconnect() {
  if (app.authenticated) {
    try { await emailAuthRequest('logout', {}); }
    catch (e) {
      if (!playerPlatform) { report(e); return; }
      playerPlatform.revoke();
      resetLocalSession();
      notify('此应用已退出，本账号已保存的记录仍保留。服务器尚未确认撤销登录。');
      return;
    }
  }
  resetLocalSession();
  announceSessionChange();
  notify(playerPlatform ? '已退出当前账号，此应用中的本机记录仍保留。' : '已退出当前账号，此浏览器中的本机记录仍保留。');
}
function resetLocalSession() {
  ++connectionEpoch;
  clearChatOffers();
  activeBusinessTask?.controller.abort();
  activeBusinessTask = undefined;
  app.busy = false; app.busyLabel = '';
  rememberPageScroll();
  uiAccount = '';
  app.connecting = false;
  app.workspaceStatus = 'idle';
  app.workspaceError = '';
  connection?.close();
  helper?.close();
  api?.business?.device?.dispose();
  identity++;
  if (playerPlatform) app.saveRetrying = false;
  unconfirmedSave = undefined;
  api = undefined;
  connection = undefined;
  app.authenticated = false;
  app.businessMode = false;
  app.key = '';
  app.currentSessionId = '';
  app.deviceGeneration = undefined;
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
window.addEventListener('xyuno-session-revoked', () => {
  playerPlatform?.revoke();
  if (!app.authenticated) return;
  resetLocalSession();
  app.authOpen = true;
  notify('当前登录已失效，可能已在其他设备登录。本机聊天记录已保留。');
});
window.addEventListener('storage', event => {
  if (event.key !== 'xinyuzhou2:auth-changed') return;
  resetLocalSession();
  const epoch = connectionEpoch;
  app.workspaceStatus = 'loading';
  void emailAuthRequest<BrowserSession>('session').then(session => {
    if (epoch === connectionEpoch) return connect(session, false, false);
  }).catch(error => { if (epoch === connectionEpoch) workspaceRestoreFailed(error); });
});
function requiresLogin(cause: unknown) {
  const error = cause as { status?: number; code?: string } | undefined;
  return error?.status === 401 || (error?.status === 403 && ['account_unavailable', 'support_only'].includes(error.code || ''));
}
function workspaceRestoreFailed(cause: unknown) {
  const error = cause as { status?: number; code?: string } | undefined;
  if (requiresLogin(error) || error?.code === 'consent_required') {
    resetLocalSession();
    app.authOpen = true;
    return;
  }
  app.workspaceStatus = 'error';
  app.workspaceError = '暂时无法恢复连接，请重试加载。原内容仍保留。';
  app.ready = true;
}
export async function retryWorkspace() {
  if (app.connecting) return;
  const epoch = connectionEpoch;
  app.connecting = true;
  app.workspaceStatus = 'loading';
  try {
    // A failed legacy-cache migration must retry that migration before clearing
    // its only credential/namespace reference, even if the Cookie already works.
    const session = stored('xinyuzhou2:sk') || await emailAuthRequest<BrowserSession>('session');
    if (epoch === connectionEpoch) {
      await connect(session, false, false);
      if (app.authenticated && !app.workspaceError && routeFamily(app.route.page) === 'authentication') navigate('discover');
    }
  } catch (error) { if (epoch === connectionEpoch) workspaceRestoreFailed(error); }
  finally { if (epoch === connectionEpoch) app.connecting = false; }
}
function restorePendingSubmissions(copies: Array<{ key: string; value: string }>, deliveries?: Map<string,string>) {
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
      if (playerPlatform && (!session.conversationId || deliveries?.get(session.conversationId)!==local.pendingRequestId)) continue;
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
      session.pendingDialogueMode = local.pendingDialogueMode;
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
    if (playerPlatform?.hasSession === false) { app.ready = true; return; }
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
  } catch (error) { workspaceRestoreFailed(error); }
  app.ready = true;
}
let exporting: { owner: number; task: Promise<void> } | undefined;
export function exportWorkspace(): Promise<void> {
  const owner = identity, client = businessClient(), authKey = app.key;
  if (exporting?.owner === owner) return exporting.task;
  const current = () => owner === identity && authKey === app.key && client === businessClient();
  const task = (async () => {
    if (client?.device) return notify('请在账号设置中导出本机聊天。');
    notify('正在整理完整数据，请稍候…');
    try {
      if (client) {
        const backup = await client.write('/backups/export','POST',{});
        if (!current()) return;
        const link = document.createElement('a');
        link.href = backup.url;
        link.rel = 'noreferrer';
        link.click();
        notify('加密备份已开始下载。');
        return;
      }
      const data = clone(app.data);
      if (!current()) return;
      const file = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      if (playerPlatform) {
        await playerPlatform.save(file, 'recovery').catch(() => notify('文件保存失败。'));
        return;
      }
      const url = URL.createObjectURL(file);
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
export async function saveRole(role: RoleCard, _announce = true, template?: RoleTemplate) {
  if (!role.name.trim() || (!role.identity.trim() && !role.personality.trim()))
    throw new Error('请填写角色名称与身份或性格。');
  if (role.promptTier && (!businessClient() || template)) {
    const budget = authoringBudget(role);
    if (budget.contentUsed > authorSaveLimit) throw new Error(`Token 超了 ${budget.contentUsed - budget.limit}，请删减后再提交。`);
  }
  const index = app.data.roles.findIndex((x) => x.id === role.id);
  const copy = clone(role);
  if (copy.promptTier !== 'extended' && (!businessClient() || template) &&
      storiesOf(copy).some(line => authorUnits(selectedContent(copy,line)) > LINGXIN_ROLE_LIMIT)) copy.promptTier = 'extended';
  copy.updatedAt = now();
  copy.version = index < 0 ? 1 : app.data.roles[index].version + 1;
  if (index < 0) app.data.roles.push(copy);
  else app.data.roles[index] = copy;
  await persist(role.id);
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
export async function uploadPortrait(file: File) {
  if (!api) {
    app.authOpen = true;
    throw new Error('请先连接服务后再使用此功能');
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
// Maximum conversation variable accepted by the legacy gateway.
const LOCAL_WIRE_LIMIT = 10_000;
function buildSession(
  contentId: string,
  kind: 'role' | 'story',
  storyId?: string,
): Session | undefined {
  let c =
    kind === 'role'
      ? app.data.roles.find((x) => x.id === contentId)
      : app.data.stories.find((x) => x.id === contentId);
  if (!c) {
    notify('内容已不存在。');
    return;
  }
  if (storyId) {
    const line = storiesOf(c).find(line=>line.id===storyId);
    if (!line) throw new Error('这条世界线已不存在');
    c = selectedContent(c,line);
  }
  const promptFields = kind === 'role' && !api?.business ? localRoleFields(c as RoleCard) : undefined;
  let prompt =
    kind === 'role'
      ? renderLingxinRole(c, { fields: promptFields }).text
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
  if (!api?.business && prompt.length > LOCAL_WIRE_LIMIT)
    throw new Error('当前无法使用这份角色设定，请重新连接后重试。');
  return {
    id: uid(),
    contentId,
    kind,
    title: storyId ? (c as RoleCard).storyTitle || c.name : c.name,
    storyId,
    cover: c.cover,
    imageId: c.imageId,
    prompt,
    ...(kind === 'role' ? { projectedStatusPrompt: true as const } : {}),
    appearance: kind === 'role' && c.imageId && !(c as RoleCard).backgroundImageId ? { background_asset_id: c.imageId } : {},
    roleSnapshot: kind === 'role' ? clone({
      promptFields,
      cardType: (c as RoleCard).cardType,
      name: c.name,
      storyTitle: (c as RoleCard).storyTitle,
      authorNote: (c as RoleCard).authorNote,
      thinkingPhrases: (c as RoleCard).thinkingPhrases,
      backgroundImageId: (c as RoleCard).backgroundImageId,
      voiceConfigurationId: (c as RoleCard).voiceConfigurationId,
      characterName: characterNameOf(c),
      multiCharacter: isMultiCharacterCard(c as RoleCard),
      displayRules: (c as RoleCard).displayRules,
      commands: (c as RoleCard).commands,
      presentation: (c as RoleCard).presentation,
      before: (c as RoleCard).before,
      after: (c as RoleCard).after,
      hasOpeningText: !!c.opening?.trim(),
      variables: (c as RoleCard).variables,
      innerOs: (c as RoleCard).innerOs !== false,
      pureChat: { enabled: (c as RoleCard).pureChat?.enabled === true },
      stageEnabled: (c as RoleCard).stageEnabled,
      artwork: clone((c as RoleCard).artwork || {}), imageId: c.imageId,
    }) : undefined,
    chatOptions: kind === 'role' ? { enabled: false, beforeStatus: true, afterStatus: true } : undefined,
    innerOs: kind === 'role' ? (c as RoleCard).innerOs !== false : undefined,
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
  storyId?: string,
): Promise<Session | undefined> {
  if (app.connecting) return;
  const owner = identity;
  let s = app.data.sessions
    .filter((x) => !storyId && x.contentId === contentId && x.kind === kind)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (!s) {
    if (api?.business?.works?.get(contentId)?.directory) await api.business.ensureWork(contentId, app.data);
    if (owner !== identity) return;
    const fresh = buildSession(contentId, kind, storyId);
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
export async function newSession(contentId: string, kind: 'role' | 'story', storyId?: string) {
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
    const s = buildSession(contentId, kind, storyId);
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
export function sessionWriteBlocked(s?: Session) {
  return app.busy || !!s?.pending || !!s?.pendingRequestId;
}
export function businessClient() {
  return api?.business;
}
export async function ensureWorkDetails(id: string) {
  const client = api?.business, owner = identity, state = app.data;
  if (!client) return;
  // Do not move a comparison baseline ahead of queued saves.
  await saveTail;
  assertOwner(owner, app.key);
  await client.ensureWork(id, state);
  assertOwner(owner, app.key);
}
export async function ensureEditorDrafts(id: string) {
  const client = api?.business, owner = identity, state = app.data;
  if (!client) return;
  await saveTail;
  assertOwner(owner, app.key);
  await client.ensureDrafts(['role:', 'story:', 'roleVariables:', 'roleIdea:', 'storyVersions:'].map(prefix => prefix + id), state);
  assertOwner(owner, app.key);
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
  if (!client) throw new Error('请先连接服务后再使用此功能');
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
  if (!client) throw new Error('请先连接服务后再使用此功能');
  if (sessionWriteBlocked(s)) return;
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
    if (result.summary_updated || result.memory_discarded) {
      acknowledgeMemoryNotice(s);
      const message = result.memory_discarded ? memoryFailureMessages[s.memoryNoticeReason || 'moderation'] : '记忆已压缩，聊天原文仍保留。';
      if (message) notify(message);
    }
  } finally {
    if (owner === identity) {
      app.busy = false;
      app.busyLabel = '';
    }
  }
}
let generationEpoch = 0;
let activeBusinessTask:
  | { client: BusinessWorkspace; controller: AbortController; id?: string; chatKey?:string; room?:string; operation?:string }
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
  intentId?: string,
) {
  const owner = identity,
    authKey = app.key,
    task = {
      client,
      controller: new AbortController(),
      id: undefined as string | undefined,
      room:client.local(path) && /^\/conversations\/[\w-]+\/(turns|candidates)$/.test(path) ? path.split('/')[2] : undefined,
      operation:key,
      chatKey: body.chat_quote && client.local(path) ? key : undefined,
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
    const local = client.local(path);
    if (local) {
      let response, billReceived = false;
      if (task.chatKey) Object.assign(chatBillNotice,{session:app.data.sessions.find(
        s=>s.conversationId === path.split('/')[2])?.id || app.route.id,key,message:'',charged:false});
      try {
        response = await local.request(path, 'POST', body, key, task.controller.signal, async frame => {
          assertOwner(owner, authKey);
          if (frame.type === 'accepted') {
            await accepted?.(frame.task);
            onStatus?.(frame.task);
          } else if (frame.type === 'event') {
            const event = frame.event;
            markReply(key,'dispatch');
            if (event.type === 'chat.billing') {
              billReceived = true;
              displayBill(key,event.billing);
              return;
            }
            onEvent?.(event.type === 'text.delta' || event.type === 'text.final'
              ? { ...event, type:'response.' + event.type } : event);
          }
        }, undefined, undefined, intentId);
      } catch (error) {
        const {deliveryKey,code,status}=error as any;
        if (deliveryKey || code==='delivery_unavailable' || (code==='delivery_changed' && status===409)) throw error;
        const details = (error as any).details || {};
        if (task.chatKey && owner === identity && !task.controller.signal.aborted) {
          if (!billReceived) {
            if (details.billing) displayBill(key,details.billing);
            else void checkBill(client,key);
          }
          if (['free_daily_limit','chat_price_changed','chat_price_unavailable','model_not_available','model_route_changed','invalid_model'].includes((error as any).code))
            await loadChatQuotes(sessionFor()?.configurationId || app.defaultConfiguration);
        }
        throw Object.assign(error as Error, {details:{...details,chatBill:!!task.chatKey,
          terminalStatus:task.controller.signal.aborted ? 'cancelled' : 'failed'}});
      }
      assertOwner(owner, authKey);
      try { return await client.wait(response, task.controller.signal, onStatus); }
      catch (error) {
        if (task.chatKey) Object.assign(error as Error,{details:{...(error as any).details,chatBill:true}});
        throw error;
      }
    }
    // Notifications are an accelerator, not a prerequisite for submission.
    // A blocked/lost socket must still leave HTTP recovery usable.
    try { void events?.open(key, task.controller.signal, onEvent || (() => {})).catch(() => {}); }
    catch { events?.close(); }
    const response = await client.task(path, body, key, events?.done, () => assertOwner(owner, authKey));
    assertOwner(owner, authKey);
    task.id = response.id;
    await accepted?.(response);
    if (task.controller.signal.aborted) {
      await client.write('/tasks/' + task.id + '/cancel', 'POST', {});
      throw cancelledTask();
    }
    const result = await client.wait(response, task.controller.signal, onStatus, events);
    // The durable result is final. Allow late audio frames to drain briefly.
    if (events && onEvent && body.audio) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          events.done.catch(() => {}),
          new Promise<void>(resolve => { timer = setTimeout(resolve, 1000); }),
        ]);
      } finally { clearTimeout(timer); }
    }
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
      if (owner === identity) { s.memoriesState = 'error'; s.memoriesError = sessionUiError(error, 'memory'); }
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
function innerOsEnabled(s: Session) {
  return !!s.roleSnapshot && s.roleSnapshot.innerOs !== false && s.innerOs !== false;
}
async function ensureModelStreamingCapability(
  client: BusinessWorkspace,
  model: string | undefined,
  configuration: string,
) {
  if (!model || model === 'bluecatfree' || modelStreamingCapabilities.has(model)) return;
  try {
    await readChatModels(client, configuration);
  } catch {
    // Capability discovery is advisory.  A failed discovery keeps the
    // request on the durable non-streaming path instead of blocking chat.
  }
}
type SendOptions = {
  promptHint?: string; replaceId?: string; moderated?: boolean | string[];
  quote?: ChatSelection; onReady?: () => boolean | void;
};
async function sendBusinessMessage(
  s: Session,
  text: string,
  client: BusinessWorkspace,
  inputAudio?: Uint8Array,
  options: SendOptions = {},
) {
  const owner = identity,
    authKey = app.key, epoch = generationEpoch;
  const recovering = s.pending || s.pendingRequestId;
  const selection = recovering ? undefined : confirmedQuote(s, false, options.quote);
  if (!recovering && !selection) return;
  let releaseIntent:(()=>Promise<void>)|undefined;
  const timingKey=uid();
  startTiming(timingKey);
  if (client.device) app.deviceGeneration={sessionId:s.id,key:timingKey};
  app.busy = true;
  app.busyLabel = '正忙，请稍候…';
  app.currentSessionId = s.id;
  app.error = '';
  try {
    const intent=await client.device?.intend();
    releaseIntent=intent;
    assertOwner(owner,authKey,epoch);
    if (s.pending || s.pendingRequestId) {
      await recoverSession(s);
      assertOwner(owner, authKey);
      if (!s.lastTask)
      app.drafts[s.id] = text;
      return;
    }
    await persist();
    assertOwner(owner, authKey);
    assertOwner(owner, authKey, epoch);
    const conv = client.conversation(s), rid = timingKey;
    if (!client.device) await ensureModelStreamingCapability(client, s.model, s.configurationId || app.defaultConfiguration);
    assertOwner(owner, authKey, epoch);
    if (!selection || !confirmedQuote(s, false, selection, client.device && conv)) return;
    if (options.onReady?.() === false) return;
    s.pendingRequestId = rid;
    // A replacement can fail before the first accepted frame calls startPending.
    if (client.device && options.replaceId) s.replyStopped = false;
    app.partial = '';
    livePanel.value = undefined;
    s.pendingText = text;
    s.pendingSubmission = {
      ...(selection.chat_quote && { chat_quote: selection.chat_quote }),
      expected_revision: conv.revision,
      input: inputAudio ? { audio: opusBase64(inputAudio) } : { text, ...(options.moderated && { moderated:options.moderated }), ...(options.promptHint && { prompt_hint: options.promptHint }) },
      ...(options.replaceId && { replace_message_id: options.replaceId }),
      audio: !!s.audio,
      // Only an explicitly enabled model capability may opt into streaming;
      // legacy routes remain byte-for-byte compatible with their old request.
      ...(s.model && modelStreamingCapabilities.get(s.model) === true
        ? { stream: true }
        : {}),
    };
    s.status = 'running';
    const pendingMessage: Message = {
      id: 'pending-' + rid,
      role: 'user',
      stateSnapshot: playerMessageSnapshot(s),
      text: inputAudio ? '语音识别中…' : text,
      at: now(),
      requestId: rid,
    };
    let showPending = !options.replaceId;
    if (showPending) {
      startPending(s);
      s.messages.push(pendingMessage);
    }
    await cacheWorkspace(app.data, true);
    assertOwner(owner, authKey);
    assertOwner(owner, authKey, epoch);
    const bufferedFree = (!s.model || s.model === 'bluecatfree') && !s.audio && !inputAudio;
    let streamedText = '', receivedTextDelta = false;
    const result = await runBusinessTask(
      client,
      `/conversations/${conv.id}/turns`,
      s.pendingSubmission,
      rid,
      async (task) => {
        s.pending = task.id;
        if (options.replaceId) {
          const from = s.messages.findIndex(m => m.id === options.replaceId);
          if (from >= 0) s.messages.splice(from);
          await new Promise(resolve => setTimeout(resolve, 350));
          assertOwner(owner, authKey, epoch);
          if (s.pendingRequestId !== rid) return;
          s.messages.push(pendingMessage);
          startPending(s);
          showPending = true;
          if (!bufferedFree || receivedTextDelta) app.partial = parseInnerOs(streamedText, innerOsEnabled(s)).text;
        }
      },
      (event) => {
        if (owner !== identity || authKey !== app.key || generationEpoch !== epoch || s.pendingRequestId !== rid) return;
        if (event.type === 'response.text.delta') {
          streamedText += String(event.text || '');
          if (event.text) receivedTextDelta = true;
          if (showPending) app.partial = parseInnerOs(
            streamedText,
            innerOsEnabled(s),
          ).text;
          markReply(rid,'body',app.partial.length);
        } else if (event.type === 'response.text.final') {
          streamedText = String(event.text || '');
          if (showPending && (!bufferedFree || receivedTextDelta)) app.partial = parseInnerOs(
            streamedText,
            innerOsEnabled(s),
          ).text;
        } else if (event.type === 'response.panel.patch') {
          markReply(rid,'panel');
          mergeLivePanel(s, rid, event);
        } else if (event.type === 'reset') {
          app.partial = '';
          livePanel.value = undefined;
        } else if (event.type === 'input.transcript.final') {
          const pending = s.messages.find((m) => m.id === 'pending-' + rid);
          if (pending) pending.text = event.text;
        } else if (inputAudio || s.audio) audioListener?.(event);
      },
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
      undefined, intent?.id,
    );
    assertOwner(owner, authKey);
    const bufferedId = bufferedFree && !receivedTextDelta && generationEpoch === epoch ? result.message?.id : undefined;
    if (bufferedId) bufferedFreeMessageId.value = bufferedId;
    try {
      await client.refresh(s);
    } finally {
      if (bufferedId) {
        await nextTick();
        if (bufferedFreeMessageId.value === bufferedId) bufferedFreeMessageId.value = '';
      }
    }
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
          ...(result.auto_hint && { auto_hint: result.auto_hint }),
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
      } catch (e) {
        if (owner === identity) reportReply(e, generationErrors.hint);
      }
    }
  } catch (e) {
    if (owner !== identity) return;
    const error = e as any;
    if (error.deliveryKey) {
      app.partial='';
      livePanel.value=undefined;
    }
    if (error.details?.terminalStatus) {
      try {
        await client.refresh(s);
        assertOwner(owner, authKey);
        s.pendingRequestId = undefined;
        s.pendingText = undefined;
        s.pendingSubmission = undefined;
        clearPendingNotice(s);
        s.status = 'idle';
        if (error.details.terminalStatus === 'cancelled') s.replyStopped = true;
        else { app.drafts[s.id] = text; reportReply(e); }
      } catch {
        // The task is terminal, but a transient refresh failure must not leave
        // the session in an impossible running state. Keep the durable request
        // envelope so background recovery can query it again later.
        if (owner !== identity) return;
        s.status = 'uncertain';
        app.error = '';
        if (error.details.terminalStatus !== 'cancelled')
          reportReply(e, undefined, !!(s.pendingRequestId || s.pending));
        await cacheWorkspace();
      }
    } else if (error.code === 'cancelled' && s.pending) {
      // Only the server can say whether stopping beat completion.
      try {
        await recoverSession(s);
        if (owner !== identity) return;
        if (s.lastTask?.status === 'completed' || s.lastTask?.task_status === 'completed')
          notify('已停止，模型在你按停止前已完成这一段。');
      } catch { if (owner === identity) s.status = 'uncertain'; }
    } else if (s.pending || error.code === 'task_submission_unknown') {
      // The task was accepted but has not reached a durable terminal state.
      // Keep the task ID for recovery and avoid exposing a transient upstream
      // timeout/busy message as if it were the final result.
      s.status = 'uncertain';
      app.error = '';
      if (error.code === 'task_pending') s.pendingNotice = '超时';
      reportReply(e, undefined, true);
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
      app.drafts[s.id] = text;
      if (error.code === 'cancelled') s.replyStopped = true;
      else reportReply(e);
    }
    if (owner !== identity) return;
    await cacheWorkspace();
  } finally {
    markReply(timingKey,'finish');
    if (app.deviceGeneration?.key===timingKey) app.deviceGeneration=undefined;
    await releaseIntent?.().catch(()=>{});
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
  s.replyStopped = false;
  s.pendingDialogueMode = s.kind === 'role' ? dialogueMode(s.roleSnapshot, { pureChat: s.chatOptions }) : undefined;
  s.pendingStartedAt = Date.now();
  s.pendingNotice = undefined;
}
function clearPendingNotice(s: Session) {
  s.pendingDialogueMode = undefined;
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
  if (prompt.length > LOCAL_WIRE_LIMIT)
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
function composition(s: Session, historyReserve = 0, voice = false) {
  const mask = app.data.masks.find((x) => x.id === s.maskId);
  const memories = app.data.memories
    .filter((x) => x.roleId === s.contentId && x.enabled)
    .map((x) => x.text)
    .join('\n');
  const extra = [
    mask ? `用户身份：${mask.name}\n${mask.description}` : '',
    memories ? `双方已知的事实：\n${memories}` : '',
  ].filter(Boolean).join('\n\n');
  const card = app.data.roles.find(r => r.id === s.contentId);
  const capacity = LOCAL_WIRE_LIMIT - historyReserve - (extra ? extra.length + 2 : 0);
  let role = localSessionPrompt(s, card, LINGXIN_ROLE_LIMIT, voice);
  if (role.length > capacity) {
    role = localSessionPrompt(s, card, Math.max(0,LINGXIN_ROLE_LIMIT - (role.length-capacity)), voice);
  }
  return [role, extra].filter(Boolean).join('\n\n');
}
export async function prepareLocalSession(s: Session, inputLength = 0, voice = !!s.audio) {
  const owner = identity,
    key = app.key,
    epoch = generationEpoch,
    base = composition(s, 0, voice);
  if (base.length > LOCAL_WIRE_LIMIT)
    throw new Error(`角色、面具与固定记忆合计过长，请精简到 ${LOCAL_WIRE_LIMIT} 字符以内。`);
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
  const historyHeader = '\n\n以下是已经发生的会话，请从末尾继续，不重复开场：\n';
  let requestBase = base;
  if (material && base.length + historyHeader.length + material.length > LOCAL_WIRE_LIMIT)
    requestBase = composition(s, historyHeader.length + Math.min(700, material.length), voice);
  if (material && requestBase.length + historyHeader.length + material.length > LOCAL_WIRE_LIMIT) {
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
      if (summary.length > Math.min(700, LOCAL_WIRE_LIMIT - requestBase.length - historyHeader.length))
        throw new Error('摘要过长，原始对话已保留，请精简设定后重试。');
    }
    material = summary;
    nextCheckpoint = s.messages.length;
  }
  const prompt = requestBase + (material ? historyHeader + material : '');
  if (prompt.length > LOCAL_WIRE_LIMIT)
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
      if (pendingRequestId && client.device && s.conversationId) {
        // A missing receipt must never fall through to the cloud resubmission path.
        const row=await client.device.recover(s.conversationId,pendingRequestId,signal);
        assertOwner(owner,authKey);
        if (!sameRequest()) return;
        if (row?.billing || (!row && pendingSubmission && 'chat_quote' in pendingSubmission)) {
          Object.assign(chatBillNotice,{session:s.id,key:pendingRequestId,message:'',charged:false});
          if (row?.billing) displayBill(pendingRequestId,row.billing);
          else void checkBill(client,pendingRequestId);
        }
        if (row && ['queued','running','unknown'].includes(row.state)) {
          s.status='uncertain';
          return;
        }
        await client.refresh(s,signal);
        assertOwner(owner,authKey);
        if (!sameRequest()) return;
        const result=row?.task || (s.lastTask?.request_id===pendingRequestId && s.lastTask);
        const state=row?.state==='expired' ? 'expired' : result?.status || result?.task_status || row?.state;
        s.replyStopped = state === 'cancelled';
        if (state!=='completed' && state!=='saved') {
          if (s.pendingText && !app.drafts[s.id]) app.drafts[s.id]=s.pendingText;
          if (state==='expired' && row?.billing?.generation==='completed')
            notify('本轮已生成，但取回时间已过，未保存到本机。请核对电量明细。');
          else if (state==='failed' && (result?.error?.code || row?.billing?.generation==='not_sent'))
            reportReply({
              code:result?.error?.code || row?.billing?.reason || 'not_sent',
              details:{terminalStatus:state,chatBill:!!row?.billing && row.billing.generation!=='not_sent'},
            });
          else if (!s.replyStopped) notify(state==='conflict' ? '本机进度已变化，已保留当前分支。' :
            '未能保存这轮回复，已保留原进度。请查看本轮状态和电量明细。');
        }
        s.pending = undefined;
        s.pendingRequestId = undefined;
        s.pendingSubmission = undefined;
        s.pendingText = undefined;
        clearPendingNotice(s);
        s.status = 'idle';
        await cacheWorkspace();
        return;
      }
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
                error: { code: (error as { code?: string }).code, message: (error as Error).message },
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
      if (task) s.lastTask = task;
      if (task && ['failed', 'cancelled', 'expired'].includes(taskStatus)) {
        const message =
          task.error?.message ||
          (taskStatus === 'cancelled' ? '任务已取消。' : '生成未完成。');
        if (taskStatus === 'cancelled') s.replyStopped = true;
        else reportReply(Object.assign(new Error(message), { code: task.error?.code }));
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
        notify('当前网络不稳定，请重试～ [NET-003]');
        return;
      }
      throw e;
    }
    assertOwner(owner, key);
    if (s.pending !== rid) return;
    if (result.status === 'completed') {
      const rawText = result.result?.assistant_text ?? result.assistant_text;
      const parsed = parseInnerOs(rawText || '', innerOsEnabled(s));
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
          stateSnapshot: result.result?.message?.state_snapshot || { dialogueMode: s.pendingDialogueMode },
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
    } else if (['failed', 'cancelled'].includes(result.status)) {
      discardPending(s, rid);
      s.replyStopped = result.status === 'cancelled';
      if (!s.replyStopped)
        reportReply(Object.assign(new Error(result.error?.message || '生成未完成。'), { code: result.error?.code }));
    } else {
      s.status = 'uncertain';
      throw new Error('上一条回复还在生成，请稍后再查。');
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
  options: SendOptions = {},
) {
  if (inputAudio) return;
  s.audio = false;
  text = text.trim();
  if ((!text && !inputAudio && !options.promptHint) || app.busy || app.connecting) return;
  if (!app.authenticated || !api || (!api.business && !connection)) {
    app.authOpen = true;
    return;
  }
  if ((api.business ? splitChatImages(text).text.length : text.length) > CHAT_INPUT_LIMIT) {
    app.drafts[s.id] = text;
    notify('字数超了（最多 800 字），拆成两段发哦～');
    return;
  }
  if (api.business) {
    if ((inputAudio || s.audio) && s.model && s.model !== 'bluecatfree') {
      app.drafts[s.id] = text;
      report(new Error('此模型仅支持文字，请关闭语音或切换模型。'));
      return;
    }
    await sendBusinessMessage(s, text, api.business, inputAudio, options);
    return;
  }
  if (options.onReady?.() === false) return;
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
    if (options.replaceId) {
      await rollbackLocal(s, options.replaceId);
      await new Promise(resolve => setTimeout(resolve, 350));
      assertOwner(owner, key, epoch);
    }
    const modelText = options.promptHint ? [text, '（OOC，仅本轮的场外指导，角色听不见）' + options.promptHint].filter(Boolean).join('\n') : text;
    const args = await prepareLocalSession(s, modelText.length, !!(inputAudio || s.audio));
    assertOwner(owner, key, epoch);
    if (app.drafts[s.id] === text) app.drafts[s.id] = '';
    rid = uid();
    userMessage = {
      id: uid(),
      role: 'user',
      stateSnapshot: playerMessageSnapshot(s),
      text: inputAudio ? '语音识别中…' : text,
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
      text: modelText,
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
          app.partial = parseInnerOs(value, innerOsEnabled(s)).text;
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
      innerOsEnabled(s),
    );
    if (!s.messages.some((m) => m.role === 'assistant' && m.requestId === rid))
      s.messages.push({
        id: uid(),
        role: 'assistant',
        text: parsedReply.text,
        at: now(),
        requestId: rid,
        innerOs: parsedReply.innerOs || undefined,
        stateSnapshot: { dialogueMode: s.pendingDialogueMode },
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
      } catch (e) {
        if (owner === identity && key === app.key)
          reportReply(e, generationErrors.hint);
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
      if (owner === identity && key === app.key) {
        if (error.code === 'cancelled' && !s.pending) notify('已停止');
        else reportReply(e);
      }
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
export function cancelGeneration(sessionId?:string, requestId?:string) {
  const s=sessionFor(sessionId), task=activeBusinessTask;
  if (sessionId && !s) return;
  const pending=s?.pendingRequestId, active=app.deviceGeneration;
  if (requestId && api?.business?.device && requestId!==(pending || task?.operation || active?.key)) return;
  // The visible room may be awaiting a previous result while a different
  // operation owns the foreground controller and its generation epoch.
  if (pending && s?.conversationId && api?.business?.device &&
      (task?.room!==s.conversationId || task.operation!==pending)) {
    // A local send can still be persisting its envelope before runBusinessTask.
    if (!task && active?.sessionId===s.id && active.key===pending) {
      ++generationEpoch;
      return;
    }
    const client=api.business;
    void api.business.device.operation(s.conversationId,pending,'stop')
      .then(()=>api?.business===client && s.pendingRequestId===pending ? recoverSession(s) : undefined).catch(report);
    return;
  }
  if (task?.room && task.room!==s?.conversationId) return;
  if (active && active.sessionId!==s?.id) return;
  if (task) {
    if (task.room && task.operation && task.client.device) {
      void task.client.device.operation(task.room,task.operation,'stop')
        .then(row=>{ if(row?.billing) displayBill(task.operation!,row.billing); }).catch(report);
    } else if (task.chatKey) void checkBill(task.client,task.chatKey,true);
    task.controller.abort();
    if (task.id)
      void task.client
        .write('/tasks/' + task.id + '/cancel', 'POST', {})
        .catch(report);
  } else if (api?.business) {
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
  if (sessionWriteBlocked(s)) throw new Error('请先停止生成。');
  if (api?.business) {
    const client = api.business,
      owner = identity;
    await persist();
    assertOwner(owner, app.key);
    if (sessionWriteBlocked(s)) throw new Error('请先停止生成。');
    const conv = client.conversation(s);
    await client.write(`/conversations/${conv.id}/rollback`, 'POST', {
      revision: conv.revision,
      message_id: messageId,
    });
    assertOwner(owner, app.key);
    await client.refresh(s);
    await refreshBusinessMemories(s, client);
    return;
  }
  await rollbackLocal(s, messageId);
}
async function rollbackLocal(s: Session, messageId: string) {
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
}
export async function generateCandidates(
  s: Session,
  m: Message,
  instruction = '',
  moderated: boolean | string[] = false,
  quote?: ChatSelection,
  requestId = uid(),
) {
  if (app.busy || app.connecting || s.pendingRequestId) return;
  if (!app.authenticated) {
    app.authOpen = true;
    return;
  }
  if (api?.business) {
    const selection = confirmedQuote(s, true, quote);
    if (!selection) return false;
    const owner = identity, authKey=app.key, startEpoch=generationEpoch,
      client = api.business;
    app.busy = true;
    if (client.device) app.deviceGeneration={sessionId:s.id,key:requestId};
    app.busyLabel = '正在生成候选';
    try {
      await persist();
      assertOwner(owner,authKey,startEpoch);
      const conv = client.conversation(s);
      if (!confirmedQuote(s, true, selection, client.device && conv)) return false;
      if (client.device) s.replyStopped = false;
      const result = await runBusinessTask(client, `/conversations/${conv.id}/candidates`, {
        ...(selection.chat_quote && { chat_quote: selection.chat_quote }),
        expected_revision: conv.revision,
        instruction,
        ...(moderated && { moderated }),
      },requestId);
      assertOwner(owner, authKey);
      await client.refresh(s);
      await refreshBusinessMemories(s, client);
      const fresh = s.messages.find((x) => x.id === m.id);
      if (fresh) Object.assign(m, fresh);
      return result.candidate?.id as string | undefined;
    } catch (error) {
      const key=(error as any).deliveryKey;
      if (key && owner===identity) {
        s.pendingRequestId=key;
        s.status='uncertain';
      } else if (owner===identity && app.deviceGeneration?.key===requestId &&
          (error as any).details?.terminalStatus==='cancelled') {
        s.replyStopped = true;
      }
      throw error;
    } finally {
      if (app.deviceGeneration?.key===requestId) app.deviceGeneration=undefined;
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
export async function selectCandidate(s: Session, m: Message, index: number, edits?: string[]) {
  if (app.busy || app.connecting) return;
  if (api?.business) {
    const cid = index === -1 && edits ? 'current' : m.candidateIds?.[index];
    if (!cid) throw new Error('候选不存在。');
    const owner = identity,
      client = api.business,
      conv = client.conversation(s);
    await client.write(
      `/conversations/${conv.id}/candidates/${cid}/select`,
      'POST',
      { revision: conv.revision, ...(edits ? { message_id: m.id, edits } : {}) },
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
    (index !== -1 || !edits) && (index < 0 || typeof m.candidates?.[index] !== 'string')
  )
    throw new Error('候选不存在。');
  const source = index === -1 ? m.text : m.candidates![index];
  let content = edits ? editReplyText(source, edits) : source;
  if (!content.trim()) throw new Error('候选正文为空。');
  if (content !== source) {
    content = stripInnerOs(content);
    m.candidates ||= [m.text];
    m.candidates.push(content); index = m.candidates.length - 1;
    delete m.innerOs;
    if (m.stateSnapshot) delete m.stateSnapshot.inner_os;
  }
  m.text = content;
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
