<script lang="ts">
import { reactive } from 'vue';
// Filters stay local to this browser tab; authenticated accounts are isolated.
const browsing = reactive<
  Record<
    string,
    {
      query: string;
      category: string;
      type: string;
      sort: string;
      topic: string;
      orientation: string;
      preference: string;
      gameplay: string;
      world: string;
      recommended: string;
    }
  >
>({});
</script>
<script setup lang="ts">
import { useListWindow } from '../services/list-window';
import {
  computed,
  onMounted,
  onBeforeUnmount,
  nextTick,
  ref,
  watch,
} from 'vue';
import {
  app,
  navigate,
  notify,
  openSession,
  report,
  restorePageScroll,
  businessClient,
  sendMessage,
  removeSession,
  persist,
} from '../../../../packages/web-shared/src/store';
import Icon from '../../../../packages/web-shared/src/components/Icon.vue';
import CollapsibleSearch from '../components/CollapsibleSearch.vue';
import Artwork from '../../../../packages/web-shared/src/components/Artwork.vue';
import FeedConversation from '../components/FeedConversation.vue';
import ExploreTabs from '../components/ExploreTabs.vue';
import Prose from '../../../../packages/web-shared/src/components/Prose.vue';
import RolePresentationFrame from '../../../../packages/web-shared/src/components/RolePresentationFrame.vue';
import RoleCardView from '../../../../packages/web-shared/src/components/RoleCard.vue';
import { plainProse } from '../../../../packages/contracts/runtime/semantic-prose.mjs';
import { productList } from '../services/catalog';
import { startPublicationSession } from '../services/publication-session';
import { isConversationUnavailable, operationError } from '../../../../packages/web-shared/src/services/error-feedback';
import DevelopmentButton from '../components/DevelopmentButton.vue';
import { messageUnread, watchMessageHome } from '../services/message-unread';
import { productRequest } from '../../../../packages/web-shared/src/services/product';
import { clearSessionUi, readSessionUi, writeSessionUi } from '../../../../packages/web-shared/src/services/session-ui';
import { useSessionRemarks } from '../services/session-remarks';
import '../styles/home-feed.css';
import { isV1023Visible } from '../../../../packages/web-shared/src/v1023';
import LoadMore from '../components/LoadMore.vue';
import MessageSessionRow from '../components/MessageSessionRow.vue';
import PublicationLikeButton from '../../../../packages/web-shared/src/components/PublicationLikeButton.vue';
import { observePublicationLikes, publicationLikes } from '../services/publication-likes';
import '../styles/message-inbox.css';
const props = defineProps<{ family: string }>();
const filterDrawer = ref(false);
const filterRoot = ref<HTMLElement>();
const followingTab = computed(() => app.route.page === 'discover' && app.route.tab === 'following');
const followingSummary = ref<{author_count:number;recent_card_count:number;visible_card_count:number;as_of:string}>();
const sortOpen = ref(false), sortRoot = ref<HTMLElement>(), sortMenu = ref<HTMLElement>(), sortTrigger = ref<HTMLButtonElement>();
function closeSort(restoreFocus = true) {
  sortOpen.value = false;
  if (restoreFocus) sortTrigger.value?.focus({ preventScroll: true });
}
async function toggleSort() {
  if (sortOpen.value) { closeSort(); return; }
  filterDrawer.value = false;
  sortOpen.value = true;
  await nextTick();
  sortMenu.value?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
}
function chooseSort(value: string) { sort.value = value; closeSort(); }
function sortKeys(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeSort(); return; }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const items = [...(sortMenu.value?.querySelectorAll<HTMLButtonElement>('button') || [])];
  const current = items.indexOf(document.activeElement as HTMLButtonElement);
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  items[index]?.focus();
}
function sortFocusOut(event: FocusEvent) {
  if (!(event.relatedTarget instanceof Node) || !sortRoot.value?.contains(event.relatedTarget)) closeSort(false);
}
watch(filterDrawer, open => { if (open) closeSort(false); });
const filterGroups = [
  { key: 'orientation', name: '性向', options: ['BG', 'GB', 'GL', 'BL', '全性向', '人外', '其他'] },
  { key: 'preference', name: '偏好', options: ['洁', '不洁', '限左', '限右', '不限左右'] },
  { key: 'gameplay', name: '玩法', options: ['单人卡', '多人卡', '工具卡', '模拟器'] },
  { key: 'world', name: '世界观', options: ['近代现代', '架空历史', '幻想未来', '仙侠古风'] },
  { key: 'recommended', name: '推荐标签', options: ['甜宠', '纯爱', '青梅竹马', '暗恋', '双强', '久别重逢', '温柔人夫', '系统', '同人', '救赎', '穿书', '攻略', '民国', '宫斗', '斯文败类', '疯批', '男鬼'] },
] as const;
type FilterKey = typeof filterGroups[number]['key'];
function selectedFilter(key: FilterKey, option: string) {
  return key === 'recommended' ? filters.value.recommended.split('|').includes(option) : filters.value[key] === option;
}
function selectFilter(key: FilterKey, option: string) {
  if (key === 'recommended') {
    const selected = filters.value.recommended.split('|').filter(Boolean);
    filters.value.recommended = (selected.includes(option) ? selected.filter(v => v !== option) : [...selected, option]).join('|');
  } else filters.value[key] = filters.value[key] === option ? '' : option;
}
const allFilters = computed(() => filterGroups.every(group => !filters.value[group.key]) && category.value === '全部' && topic.value === '全部分类');
function clearFilters(resetSort = false) {
  for (const group of filterGroups) filters.value[group.key] = '';
  category.value = '全部'; topic.value = '全部分类';
  if (resetSort) sort.value = 'recommend';
}
function outsideFilters(event: Event) {
  if (filterDrawer.value && event.target instanceof Node && !filterRoot.value?.contains(event.target)) filterDrawer.value = false;
  if (sortOpen.value && event.target instanceof Node && !sortRoot.value?.contains(event.target)) closeSort(false);
}
onMounted(() => document.addEventListener('pointerdown', outsideFilters));
onBeforeUnmount(() => document.removeEventListener('pointerdown', outsideFilters));
const searchHistory = ref<string[]>([]);
const recommendationOffset = ref(0);
const publicWorks = ref<any[]>([]),
  publicCollections = ref<any[]>([]),
  following = ref<string[]>([]),
  collectingIds = ref<string[]>([]),
  discoveryError = ref(''),
  discoveryLoading = ref(false);
const topTags = ref<string[]>([]);
let tagsEpoch = 0;
async function loadTopTags() {
  const epoch = ++tagsEpoch, client = businessClient(), owner = app.key;
  if (!client || !['feed','discovery'].includes(props.family)) { topTags.value = []; return; }
  try {
    const data = await client.read('/catalog/tags?kind=' + (kind.value === 'story' ? 'story' : 'character'));
    if (epoch === tagsEpoch && owner === app.key && client === businessClient()) {
      topTags.value = (data.items || []).map((row: { tag: string }) => row.tag);

    }
  } catch { /* Preserve the previous tag snapshot on refresh failure. */ }
}
let discoveryEpoch = 0,
  discoveryCursor = '',
  discoveryComplete = false;
const hasMore = ref(true);
const humanThreads = ref<any[]>([]),
  threadsLoading = ref(false),
  threadsError = ref('');
let threadEpoch = 0;
async function loadThreads() {
  const version = ++threadEpoch,
    owner = app.key;
  threadsLoading.value = true;
  threadsError.value = '';
  try {
    const client = businessClient();
    if (!client) return;
    const first = (await client.inbox()).threads;
    const rows = [...first.items];
    let cursor = first.next_cursor;
    while (cursor) {
      if (version !== threadEpoch || owner !== app.key || client !== businessClient()) return;
      const next = await client.read('/social/threads?limit=100&cursor=' + encodeURIComponent(cursor));
      rows.push(...next.items); cursor = next.next_cursor;
    }
    if (version === threadEpoch && owner === app.key && client === businessClient())
      humanThreads.value = rows.sort((a, b) =>
        (b.last_message_at || b.created_at).localeCompare(
          a.last_message_at || a.created_at,
        ),
      );
  } catch (e) {
    if (version === threadEpoch && owner === app.key)
      threadsError.value = (e as Error).message;
  } finally {
    if (version === threadEpoch && owner === app.key)
      threadsLoading.value = false;
  }
}
watch(
  () => [app.key, app.businessMode, props.family, app.route.page],
  () => {
    ++threadEpoch;
    humanThreads.value = [];
    threadsError.value = '';
    threadsLoading.value = false;
    if (
      !app.businessMode ||
      !isV1023Visible('socialChat') ||
      props.family !== 'messages' ||
      app.route.page === 'search'
    )
      return;
    void loadThreads();
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  discoveryEpoch++;
  ++threadEpoch;
});
async function loadDiscovery() {
  if (discoveryLoading.value || discoveryComplete) return;
  const attempt = discoveryEpoch,
    owner = app.key,
    client = businessClient(),
    route = app.route.page;
  // The home feed and discovery tab share the public catalogue. Keeping one
  // request path makes public content available from the primary home tab.
  if (
    !client ||
    (!['feed', 'discovery'].includes(props.family) && route !== 'search')
  )
    return;
  const current = () =>
    attempt === discoveryEpoch &&
    owner === app.key &&
    client === businessClient() &&
    route === app.route.page;
  discoveryLoading.value = true;
  discoveryError.value = '';
  try {
    // Discovery has no collection/follow controls. A disabled peripheral
    // service must not prevent the public catalogue from loading.
    if (!discoveryCursor && props.family === 'feed') {
    const [collections, relations] = await Promise.all([
      productList('/library/collections').catch(() => {
        if (current()) notify('收藏状态暂时无法刷新。');
        return publicCollections.value;
      }),
      productList('/social/relations'),
    ]);
    if (!current()) return;
    publicCollections.value = collections;
    following.value = relations
      .filter((row) => row.kind === 'follow')
      .map((row) => row.target_id);
    }
      if (!current()) return;
      const cursor = discoveryCursor;
      const randomRecommendation = app.route.page === 'homeCore';
      const shuffle = app.route.page === 'discover' && !followingTab.value && sort.value === 'recommend';
      const catalogSort = props.family === 'feed' ? 'published' : shuffle ? 'random' : sort.value === 'recommend' ? 'recommend' : 'new';
      const params = new URLSearchParams({ limit: '20', kind: kind.value === 'story' ? 'story' : 'character', sort: catalogSort });
      if (catalogSort === 'random') params.set('seed', discoverySeed);
      if (props.family !== 'feed') params.set('view', 'card');
      if (followingTab.value) params.set('following','1');
      else {
      if (query.value.trim()) params.set('q', query.value.trim());
      if (category.value !== '全部') params.set('tag', category.value);
      if (topic.value !== '全部分类') params.set('category', topic.value);
      if (props.family === 'discovery') for (const group of filterGroups) {
        if (group.key === 'recommended') for (const value of filters.value.recommended.split('|').filter(Boolean)) params.append('tags', value);
        else if (filters.value[group.key]) params.set(group.key, filters.value[group.key]);
      }
      }
      if (cursor) params.set('cursor', cursor);
      const page = await client.read(
        '/catalog/works?' + params,
      );
      if (!current()) return;
      if (followingTab.value && !cursor) followingSummary.value = page.following_summary;
      const rows = new Map(publicWorks.value.map((row) => [row.id, row]));
      const items = [...page.items];
      if (randomRecommendation) for (let i = items.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [items[i], items[j]] = [items[j], items[i]];
      }
      // Keep existing objects alive: pending likes hold these same references.
      // Overlapping cursor pages must not reset optimistic counts or reorder
      // seen cards. Server-owned flags still need to be refreshed: an
      // operator can change featured state while this page remains open.
      for (const r of items) {
        const currentRow = rows.get(r.id);
        if (currentRow) {
          currentRow.featured = !!r.featured;
          currentRow.featuredUntil = r.featured_until || undefined;
          currentRow.publicationRevision = r.revision;
          currentRow.updatedAt = r.updated_at || currentRow.updatedAt;
          currentRow.publishedAt = r.published_at || r.updated_at || currentRow.publishedAt;
          continue;
        }
        rows.set(r.id, {
          ...r.content,
          authorId: r.author_id,
          authorName: r.author_name || '创作者',
          likeCount: r.like_count,
          ownLikeCount: r.own_like_count || 0,
          // `heat` is authoritative server output. Do not reconstruct it in
          // the browser from possibly stale legacy counters.
          heat: Number.isFinite(Number(r.heat)) ? Number(r.heat) : undefined,
          featured: !!r.featured,
          featuredUntil: r.featured_until || undefined,
          heatSeed: r.heat_seed,
          readCount: r.read_count,
          publishedAt: r.published_at || r.updated_at || '',
          publicationRevision: r.revision,
          liked: !!r.liked,
          id: r.id,
          name: r.name,
          kind: r.kind === 'character' ? 'role' : 'story',
          updatedAt: r.updated_at || '',
          tags: r.content.tags || [],
          introduction: r.content.introduction || '',
          cover: r.content.cover || '',
          opening: r.content.opening || '',
        });
      }
      const nextCursor = page.next_cursor || '';
      if (nextCursor && nextCursor === cursor)
        throw new Error('作品列表暂时无法继续加载，请重试。');
      publicWorks.value = [...rows.values()];
      for (const entry of publicWorks.value) observePublicationLikes(entry, current);
      discoveryCursor = nextCursor;
      discoveryComplete = !nextCursor;
      hasMore.value = !discoveryComplete;
  } catch (e) {
    if (current()) discoveryError.value = (e as Error).message;
  } finally {
    if (current()) discoveryLoading.value = false;
  }
}
let discoverySeed = '';
function resetDiscovery() {
    // One seed for the whole result set, including retries and subsequent pages.
    discoverySeed = String(crypto.getRandomValues(new Uint32Array(1))[0]);
    followingSummary.value = undefined;
    discoveryEpoch++;
    publicWorks.value = [];
    publicCollections.value = [];
    following.value = [];
    collectingIds.value = [];
    discoveryError.value = '';
    discoveryLoading.value = false;
    discoveryCursor = '';
    discoveryComplete = false;
    hasMore.value = true;
    void loadDiscovery();
}
// Keep explicit refresh available after removing the discovery toolbar button.
// Claim only a downward, single-finger gesture that starts at the page top.
let refreshTouch: { id: number; x: number; y: number; distance: number } | undefined;
function beginRefresh(event: TouchEvent) {
  refreshTouch = undefined;
  if (event.touches.length !== 1 || window.scrollY > 0 || discoveryLoading.value ||
      !(event.target instanceof Element) || event.target.closest('button,input,textarea,a,[role="slider"]')) return;
  const touch = event.touches[0];
  refreshTouch = { id: touch.identifier, x: touch.clientX, y: touch.clientY, distance: 0 };
}
function moveRefresh(event: TouchEvent) {
  if (!refreshTouch) return;
  const touch = event.touches[0];
  if (event.touches.length !== 1 || touch.identifier !== refreshTouch.id) { refreshTouch = undefined; return; }
  const distance = touch.clientY - refreshTouch.y;
  if (distance < 0 || Math.abs(touch.clientX - refreshTouch.x) > Math.max(8, distance)) { refreshTouch = undefined; return; }
  refreshTouch.distance = distance;
  if (distance > 8 && event.cancelable) event.preventDefault();
}
function finishRefresh() {
  const refresh = refreshTouch && refreshTouch.distance >= 72;
  refreshTouch = undefined;
  if (!refresh || discoveryLoading.value) return;
  resetDiscovery();
  void loadTopTags();
}
onMounted(() => void nextTick().then(restorePageScroll));
const uiAccountId = computed(() => {
  void app.key;
  return String(businessClient()?.account?.account_id || '');
});
const filters = computed(() => {
  const scope = (uiAccountId.value || 'guest') + ':' + app.route.page;
  if (!browsing[scope]) {
    const defaults = {
      query: '',
      category: '全部',
      type: 'role',
      sort: app.route.page === 'discover' ? 'recommend' : 'recent',
      topic: '全部分类',
      orientation: '', preference: '', gameplay: '', world: '', recommended: '',
    };
    const saved = readSessionUi<Record<string, unknown>>(
      uiAccountId.value,
      'filters:' + app.route.page,
      {},
    );
    browsing[scope] = {
      ...defaults,
      ...Object.fromEntries(
        Object.keys(defaults)
          .filter((key) => typeof saved[key] === 'string')
          .map((key) => [key, String(saved[key]).slice(0, 300)]),
      ),
    };
  }
  return browsing[scope];
});
watch(
  filters,
  (value) =>
    writeSessionUi(uiAccountId.value, 'filters:' + app.route.page, value),
  { deep: true, flush: 'sync' },
);
const query = computed({
    get: () => filters.value.query,
    set: (v) => (filters.value.query = v),
  }),
  category = computed({
    get: () => filters.value.category,
    set: (v) => (filters.value.category = v),
  }),
  type = computed({
    get: () => filters.value.type,
    set: (v) => (filters.value.type = v),
  }),
  sort = computed({
    get: (): string => filters.value.sort === 'recent' ? 'recent' : 'recommend',
    set: (v) => (filters.value.sort = v),
  }),
  topic = computed({
    get: () => filters.value.topic || '全部分类',
    set: (v) => (filters.value.topic = v),
  });
const kind = computed(() =>
  followingTab.value ? 'role' : app.route.page === 'novelSquare' ? 'story' : type.value,
);
watch(() => [app.key, app.businessMode, props.family, app.route.page, followingTab.value], () => {
  closeSort(false); filterDrawer.value = false;
  if (props.family === 'discovery' || app.route.page === 'discover') {
    // Discovery no longer shows recent searches. Remove records left by older
    // builds so they cannot reappear after a refresh or account switch.
    clearSessionUi(uiAccountId.value, 'search-history');
    searchHistory.value = [];
  } else {
    searchHistory.value = readSessionUi<{ items: string[] }>(uiAccountId.value, 'search-history', { items: [] }).items;
  }
  resetDiscovery();
  topTags.value = []; void loadTopTags();
}, { immediate: true });
watch(kind, () => { resetDiscovery(); void loadTopTags(); });
onBeforeUnmount(() => { tagsEpoch++; });
let searchTimer: ReturnType<typeof setTimeout> | undefined;
watch(() => [query.value, category.value, topic.value, sort.value, ...filterGroups.map(group => filters.value[group.key])], (values, previous) => {
  // Invalidate outstanding pages immediately, even during the debounce window.
  discoveryEpoch++;
  clearTimeout(searchTimer);
  if (values[0] !== previous[0]) searchTimer = setTimeout(() => { rememberSearch(); resetDiscovery(); }, 300);
  else resetDiscovery();
});
onBeforeUnmount(() => clearTimeout(searchTimer));
function rememberSearch() {
  if (props.family === 'discovery' || app.route.page === 'discover') return;
  const value = query.value.trim();
  if (!value) return;
  searchHistory.value = [value, ...searchHistory.value.filter(item => item !== value)].slice(0, 10);
  writeSessionUi(uiAccountId.value, 'search-history', { items: searchHistory.value });
}
const contents = computed(() => [
  ...app.data.roles.map((r) => ({ ...r, kind: 'role' as const })),
  ...app.data.stories.map((s) => ({ ...s, kind: 'story' as const })),
]);
const feed = computed(() =>
  [...(app.businessMode ? publicWorks.value : [])]
    .filter(
      (row) =>
        app.route.page !== 'follow' || following.value.includes(row.authorId),
    ),
);
const discoverContents = computed(() =>
  app.businessMode ? publicWorks.value : contents.value,
);
const tags = computed(() => [
  '全部',
  ...new Set(
    discoverContents.value
      .filter((x) => x.kind === kind.value)
      .flatMap((x) => x.tags),
  ),
]);
const topics = computed(() => [
  '全部分类',
  ...new Set(
    discoverContents.value
      .filter((x) => x.kind === kind.value)
      .flatMap((x) => x.categories || []),
  ),
]);
const recommendedTags = computed(() => {
  const values = [
    ...new Set(discoverContents.value.flatMap((row) => row.tags || [])),
  ];
  if (!values.length) return [];
  return Array.from(
    { length: Math.min(6, values.length) },
    (_, index) => values[(recommendationOffset.value + index) % values.length],
  );
});
function shuffleRecommendations() {
  recommendationOffset.value += 1 + Math.floor(Math.random() * 5);
}
function randomEncounter() {
  const candidates = filtered.value;
  if (!candidates.length) return;
  const entry = candidates[Math.floor(Math.random() * candidates.length)];
  navigate({
    page: entry.kind === 'role' ? 'cardDetail' : 'novelDetail',
    id: entry.id,
    tab: publicEntry(entry.id) ? 'public' : undefined,
  });
}
const filtered = computed(() => app.businessMode ? publicWorks.value.filter(c => c.kind === kind.value) :
  ([] as any[])
    .filter(
      (c) =>
        c.kind === kind.value &&
        (!query.value.trim() ||
          (c.name + c.introduction + c.tags.join(' '))
            .toLowerCase()
            .includes(query.value.trim().toLowerCase())) &&
        (category.value === '全部' || c.tags.includes(category.value)) &&
        (topic.value === '全部分类' ||
          (c.categories || []).includes(topic.value)),
    )
    .sort(
      (a, b) =>
        (sort.value === 'popular'
          ? (b.likeCount || 0) - (a.likeCount || 0)
          : sort.value === 'name'
            ? a.name.localeCompare(b.name, 'zh')
            : b.updatedAt.localeCompare(a.updatedAt)) ||
        a.id.localeCompare(b.id),
    ),
);
const pinnedSessions = ref<Record<string, number>>({});
const sessionRemarks = useSessionRemarks(() => uiAccountId.value || (app.authenticated ? app.key.split('.')[0]! : ''));
function renameInboxSession(id: string, value: string) {
  sessionError.value = '';
  try {
    sessionRemarks.set(id, value);
    sessionMenu.value = '';
  } catch (e) { sessionError.value = (e as Error).message; }
}
const sessionMenu = ref(''), deletingSession = ref(''), sessionError = ref('');
const noticeUnread = computed(() => ({
  likesCollect: messageUnread.like > 0 || messageUnread.collection > 0 || messageUnread.discussion > 0,
  sysMessages: messageUnread.system > 0,
}));
let stopNoticeEvents: (() => void) | undefined;
watch(() => [app.key, uiAccountId.value, app.businessMode, props.family, app.route.page], () => {
  stopNoticeEvents?.();
  stopNoticeEvents = undefined;
  sessionMenu.value = ''; deletingSession.value = ''; sessionError.value = '';
  pinnedSessions.value = {};
  if (uiAccountId.value) {
    try {
      const saved = JSON.parse(localStorage.getItem('xinyuzhou:inbox-pins:' + uiAccountId.value) || '{}');
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        for (const [id, time] of Object.entries(saved)) if (typeof time === 'number' && Number.isFinite(time)) pinnedSessions.value[id] = time;
      }
    } catch { /* Invalid cache does not affect cloud conversations. */ }
  }
  if (app.route.page === 'messages' && props.family === 'messages' && app.businessMode) {
    stopNoticeEvents = watchMessageHome();
  }
}, { immediate: true });
onBeforeUnmount(() => { stopNoticeEvents?.(); });
function pinSession(id: string) {
  if (!uiAccountId.value) { sessionError.value = '请先登录，再置顶会话。'; return; }
  const next = { ...pinnedSessions.value };
  if (next[id]) delete next[id]; else next[id] = Date.now();
  try {
    localStorage.setItem('xinyuzhou:inbox-pins:' + uiAccountId.value, JSON.stringify(next));
    pinnedSessions.value = next;
    sessionMenu.value = '';
  } catch { sessionError.value = '本机存储不可用，无法保存置顶，请重试。'; }
}
async function deleteInboxSession(id: string) {
  if (deletingSession.value) return;
  const session = app.data.sessions.find(row => row.id === id), owner = app.key, client = businessClient();
  if (!session) return;
  sessionError.value = '';
  if (session.pending || session.pendingRequestId || ['running', 'uncertain'].includes(session.status || '')) {
    sessionError.value = '会话仍有未确认的生成请求，请先进入会话确认结果。'; return;
  }
  deletingSession.value = id;
  try {
    if (client) {
      const convId = client.conversations.get(id)?.id || session.conversationId;
      if (!convId) throw new Error('会话尚未完成同步，请刷新后重试。');
      let latest;
      try { latest = await client.read('/conversations/' + encodeURIComponent(convId)); }
      catch (error) {
        // A lost delete response may be followed by a definitive absence. Keep
        // the local row until either DELETE succeeds or GET confirms that absence.
        if (Number((error as { status?: number }).status) !== 404) throw error;
      }
      if (owner !== app.key || client !== businessClient()) return;
      if (latest) await client.write('/conversations/' + encodeURIComponent(convId), 'DELETE', { revision: latest.revision });
      if (owner !== app.key || client !== businessClient()) return;
      client.conversations.delete(id);
      for (const [mid, memory] of client.memories) if (memory.conversation_id === convId) client.memories.delete(mid);
      app.data.sessions = app.data.sessions.filter(row => row.id !== id);
      delete app.drafts[id];
      void persist().catch(report);
    } else {
      await removeSession(id);
    }
    if (owner !== app.key) return;
    if (pinnedSessions.value[id]) pinSession(id);
    sessionMenu.value = '';
  } catch (error) {
    if (owner === app.key) sessionError.value = (error as Error).message || '删除失败，请重试。';
  } finally { if (owner === app.key) deletingSession.value = ''; }
}
const sessions = computed(() =>
  [...app.data.sessions]
    .filter((s) => (sessionRemarks.title(s) + s.title + (s.messages.at(-1)?.text || '')).includes(query.value))
    .sort((a, b) => (pinnedSessions.value[b.id] || 0) - (pinnedSessions.value[a.id] || 0) || b.updatedAt.localeCompare(a.updatedAt)),
);
const { visible: visibleSessions, edge: sessionListEdge, more: moreSessions, extend: extendSessions } =
  useListWindow(sessions, () => app.key + ':messages:' + query.value);
function ongoing(id: string) {
  const entry = publicWorks.value.find((item) => item.id === id);
  const target = entry ? publicCopy(id, entry.kind) || id : id;
  return app.data.sessions
    .filter((s) => s.contentId === target)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}
function publicEntry(id: string) {
  return app.businessMode && publicWorks.value.some((item) => item.id === id);
}
function publicCopy(id: string, kind: 'role' | 'story') {
  const client = businessClient();
  const expected = kind === 'role' ? 'character' : 'story';
  const row = client
    ? [...client.works.values()].reverse().find(
        (item: any) =>
          item.source_publication_id === id && item.kind === expected,
      )
    : undefined;
  return row?.client_ref || row?.id || '';
}
function collectedEntry(id: string, kind: 'role' | 'story') {
  if (publicEntry(id))
    return publicCollections.value.some((item) => item.publication_id === id);
  const copy = publicEntry(id) ? publicCopy(id, kind) : '';
  return app.data.collections.some(
    (item) =>
      item.kind === kind &&
      (item.contentId === id || (!!copy && item.contentId === copy)),
  );
}
async function open(id: string, k: 'role' | 'story', full = true) {
  const owner = app.key, attempt = discoveryEpoch;
  delete cardErrors.value[id];
  delete unavailableCards.value[id];
  try {
    // Discovery cards are publications. Copy them into the current account before
    // creating a session so private messages and memories stay isolated.
    if (publicEntry(id)) {
      const session = await startPublicationSession(id, k);
      if (owner !== app.key) return;
      if (full && session) navigate({ page: session.kind === 'role' ? 'chatRoom' : 'reader', id: session.id });
      return session;
    }
    return await openSession(id, k, full);
  } catch (e) {
    if (owner !== app.key || attempt !== discoveryEpoch) return;
    unavailableCards.value[id] = isConversationUnavailable(e);
    cardErrors.value[id] = unavailableCards.value[id] ? '这个角色暂时无法对话。' : operationError(e);
  }
}
const feedRoot = ref<HTMLElement>();
const discoveryRoot = ref<HTMLElement>();
const visiblePublications = new Set<string>();
const readingTimers = new Map<string, ReturnType<typeof setTimeout>>();
const readAt = new Map<string, number>();
let cardObserver: IntersectionObserver | undefined;
async function recordReading(id: string) {
  const entry = publicWorks.value.find(row => row.id === id), owner = app.key;
  if (!entry || !app.businessMode || document.visibilityState !== 'visible') return;
  const key = owner + ':' + id;
  if (Date.now() - (readAt.get(key) || 0) < 30 * 60 * 1000) return;
  try {
    const result = await productRequest('/library/history', 'POST', { publication_id: id });
    if (owner !== app.key) return;
    readAt.set(key, Date.now());
    entry.readCount = result.read_count ?? entry.readCount;
  } catch { /* A failed read receipt is retried on the next visible entry. */ }
}
function observeCards() {
  cardObserver?.disconnect(); visiblePublications.clear();
  for (const timer of readingTimers.values()) clearTimeout(timer);
  readingTimers.clear();
  cardObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const node = entry.target as HTMLElement;
      const id = node.dataset.feedId || node.dataset.publicationId || '';
      if (!id) continue;
      if (entry.isIntersecting && entry.intersectionRatio >= .55) {
        visiblePublications.add(id);
        if (!readingTimers.has(id)) readingTimers.set(id, setTimeout(() => { readingTimers.delete(id); void recordReading(id); }, 1000));
      } else { visiblePublications.delete(id); clearTimeout(readingTimers.get(id)); readingTimers.delete(id); }
    }
  }, { threshold: [.55] });
  (feedRoot.value || discoveryRoot.value)?.querySelectorAll('[data-feed-id], [data-publication-id]').forEach(node => cardObserver!.observe(node));
}
let checkingVisibility = false, lastHeatRefresh = Date.now();
function applyPublication(entry: any, latest: any) {
  // Likes keep this object while a write is in flight. A catalogue refresh
  // must not overwrite its optimistic state with an older statistics read.
  const stats = Object.fromEntries(['likeCount', 'ownLikeCount', 'heat', 'heatSeed', 'readCount', 'liked'].map(key => [key, entry[key]]));
  const authorName = latest.author_name || entry.authorName || '创作者';
  for (const key of Object.keys(entry)) delete entry[key];
  Object.assign(entry, latest.content, stats, {
    id: latest.id, name: latest.name, kind: latest.kind === 'character' ? 'role' : 'story',
    authorId: latest.author_id, authorName,
    publicationRevision: latest.revision, updatedAt: latest.updated_at || '',
    publishedAt: latest.published_at || latest.updated_at || '',
    tags: latest.content.tags || [], introduction: latest.content.introduction || '',
    cover: latest.content.cover || '', opening: latest.content.opening || '',
    featured: !!latest.featured,
    featuredUntil: latest.featured_until || undefined,
  });
}
async function checkVisiblePublications() {
  const client = businessClient();
  if (!client || !app.businessMode || document.visibilityState !== 'visible' || checkingVisibility) return;
  const ids = [...visiblePublications];
  if (!ids.length) return;
  checkingVisibility = true;
  const owner = app.key, attempt = discoveryEpoch, stats = Date.now() - lastHeatRefresh >= 3 * 60 * 1000;
  const current = () => owner === app.key && attempt === discoveryEpoch;
  try {
    const batches = [];
    for (let start = 0; start < ids.length; start += 100) {
      const query = new URLSearchParams({ stats: stats ? '1' : '0' });
      for (const id of ids.slice(start, start + 100)) query.append('ids', id);
      batches.push(client.read('/catalog/works/status?' + query));
    }
    const pages = await Promise.all(batches);
    if (!current()) return;
    const rows = new Map<string, any>(pages.flatMap(page => page.items.map((row: any) => [row.id, row])));
    const unavailable = new Set(ids.filter(id => !rows.has(id)));
    if (unavailable.size) publicWorks.value = publicWorks.value.filter(row => !unavailable.has(row.id));
    for (const id of unavailable) visiblePublications.delete(id);
    if (stats) lastHeatRefresh = Date.now();
    await Promise.allSettled([...rows.values()].map(async status => {
      const entry = publicWorks.value.find(row => row.id === status.id);
      if (!entry) return;
      if (stats && typeof status.heat === 'number' && Number.isFinite(status.heat)) entry.heat = status.heat;
      // Featured state is operator-owned runtime metadata. It can change
      // without a publication revision, so refresh it before the revision
      // short-circuit below.
      entry.featured = !!status.featured;
      entry.featuredUntil = status.featured_until || undefined;
      if (entry.publicationRevision === status.revision && entry.updatedAt === status.updated_at) return;
      try {
        // The retired preview feed needs the author opening/template. Ordinary
        // discovery cards only need the small metadata returned by this batch.
        const latest = props.family === 'feed'
          ? await client.read('/discovery/works/' + encodeURIComponent(status.id)) : status;
        if (current()) applyPublication(entry, latest);
      } catch (error) {
        if (current() && Number((error as { status?: number }).status) === 404)
          publicWorks.value = publicWorks.value.filter(row => row.id !== status.id);
      }
    }));
  } catch { /* Keep the visible cards on transient failure; the next check retries. */ }
  finally { checkingVisibility = false; }
}
let visibilityTimer: ReturnType<typeof setInterval>;
onMounted(() => { visibilityTimer = setInterval(checkVisiblePublications, 30000); document.addEventListener('visibilitychange', checkVisiblePublications); window.addEventListener('focus', checkVisiblePublications); });
onBeforeUnmount(() => { discoveryEpoch++; clearInterval(visibilityTimer); cardObserver?.disconnect(); for (const timer of readingTimers.values()) clearTimeout(timer); document.removeEventListener('visibilitychange', checkVisiblePublications); window.removeEventListener('focus', checkVisiblePublications); });
watch(() => [feedRoot.value, discoveryRoot.value, publicWorks.value.map(row => row.id).join('|')], () => void nextTick(observeCards), { flush: 'post' });
const activeFeedId = ref('');
const firstDrafts = ref<Record<string, string>>({});
const startingIds = ref<string[]>([]);
const cardErrors = ref<Record<string, string>>({});
const unavailableCards = ref<Record<string, boolean>>({});
const panels = new Map<string, { openInspiration: () => Promise<void> }>();
function setPanel(id: string, panel: any) {
  if (panel) panels.set(id, panel);
  else panels.delete(id);
}
watch(uiAccountId, (id) => {
  firstDrafts.value = readSessionUi(id, 'feed-drafts', {});
  startingIds.value = [];
  cardErrors.value = {};
  unavailableCards.value = {};
}, { immediate: true });
watch(firstDrafts, (drafts) => writeSessionUi(uiAccountId.value, 'feed-drafts', drafts), { deep: true });
const queueLike = publicationLikes();
async function likeEntry(entry: any, cancel = false) {
  if (!app.authenticated) { app.authOpen = true; return; }
  if (!publicEntry(entry.id)) return;
  const owner = app.key, attempt = discoveryEpoch;
  delete cardErrors.value[entry.id];
  await queueLike(entry, cancel, () => owner === app.key && attempt === discoveryEpoch, message => { cardErrors.value[entry.id] = message; });
}
async function startInline(entry: any, inspiration = false) {
  if (!app.authenticated) { app.authOpen = true; return; }
  if (app.busy || startingIds.value.length) return;
  const text = firstDrafts.value[entry.id]?.trim() || '';
  if (!inspiration && !text) return;
  const owner = app.key, attempt = discoveryEpoch;
  startingIds.value.push(entry.id);
  try {
    const session = await open(entry.id, entry.kind, false);
    if (!session || owner !== app.key || attempt !== discoveryEpoch) return;
    // Opening a preview never starts a task. Only this explicit action does.
    if (inspiration) {
      if (text) app.drafts[session.id] = text;
      await nextTick();
      await panels.get(entry.id)?.openInspiration();
    } else {
      // Keep a recoverable draft if another execution acquired the SK while
      // the publication copy/session was being created.
      app.drafts[session.id] = text;
      if (app.busy) return;
      await sendMessage(session, text, undefined, { onReady() {
        app.drafts[session.id] = '';
        delete firstDrafts.value[entry.id];
      }});
    }
  } catch (e) {
    if (owner === app.key && attempt === discoveryEpoch) cardErrors.value[entry.id] = (e as Error).message;
  } finally {
    if (owner === app.key && attempt === discoveryEpoch) startingIds.value = startingIds.value.filter(id => id !== entry.id);
  }
}
function firstEnter(event: KeyboardEvent, entry: any) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void startInline(entry);
  }
}
let scrollFrame = 0;
function updateFeedFocus() {
  const root = feedRoot.value;
  if (!root) return;
  const rect = root.getBoundingClientRect(), center = rect.top + rect.height / 2;
  let closest = '', distance = Infinity;
  for (const card of root.querySelectorAll<HTMLElement>('[data-feed-id]')) {
    const r = card.getBoundingClientRect();
    const delta = Math.abs(r.top + r.height / 2 - center);
    const fraction = Math.min(1, delta / Math.max(rect.height, 1));
    card.style.setProperty('--feed-scale', String(1 - fraction * 0.035));
    card.style.setProperty('--feed-opacity', String(1 - fraction * 0.28));
    if (delta < distance) { distance = delta; closest = card.dataset.feedId || ''; }
    if (Math.min(r.bottom, rect.bottom) - Math.max(r.top, rect.top) > r.height * 0.55) card.dataset.seen = 'true';
  }
  activeFeedId.value = closest;
  // Snap scrolling can keep the small LoadMore sentinel outside the viewport.
  // Prefetch at the last two cards so swiping never hits a false dead end.
  const index = feed.value.findIndex(entry => entry.id === closest);
  if (index >= 0 && index >= feed.value.length - 2 && hasMore.value && !discoveryError.value)
    void loadDiscovery();
}
function feedScroll() {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => { scrollFrame = 0; updateFeedFocus(); });
}
function returnToTop() {
  feedRoot.value?.scrollTo({ top: 0, behavior: app.data.preferences.reducedMotion ? 'instant' : 'smooth' });
}
function updateViewport() {
  // The shell owns viewport sizing across route changes. Sample feed geometry
  // after that shared resize has been applied.
  feedScroll();
}
watch(() => [feedRoot.value, feed.value.map(row => row.id).join('|')], () => nextTick(updateFeedFocus), { flush: 'post' });
onMounted(() => {
  if (typeof window === 'undefined') return;
  updateViewport();
  window.addEventListener('resize', updateViewport);
  window.visualViewport?.addEventListener('resize', updateViewport);
});
onBeforeUnmount(() => {
  if (typeof window === 'undefined') return;
  cancelAnimationFrame(scrollFrame);
  window.removeEventListener('resize', updateViewport);
  window.visualViewport?.removeEventListener('resize', updateViewport);
});
const messageLinks = [
  ['support', '芯宇宙ai助手', 'sparkles'],
  ['likesCollect', '互动消息', 'heart'],
  ['sysMessages', '系统消息', 'shield'],
].filter(([page]) => isV1023Visible(page));
</script>
<template>
  <section v-if="family === 'feed'" class="home-layout">
    <div class="feed-column">
      <ExploreTabs search />
      <div
        v-if="
          app.route.page === 'follow' &&
          !discoveryLoading &&
          !discoveryError &&
          !feed.length
        "
        class="empty-state glass"
      >
        <Icon name="users" :size="34" />
        <h2>期待下一次相遇</h2>
        <p>关注创作者后，他们的公开作品会出现在这里。</p>
        <button class="button primary" @click="navigate('discover')">
          去发现
        </button>
      </div>
      <div v-else ref="feedRoot" class="preview-feed" data-scroll-root @scroll.passive="feedScroll">
        <div
          v-if="app.businessMode && discoveryLoading"
          class="empty-state glass"
          role="status"
          aria-live="polite"
        >
          <Icon name="orbit" :size="34" class="gentle-spin" />
          <h2>正在寻找公开故事</h2>
          <p>稍等片刻，新的角色和世界马上就会出现。</p>
        </div>
        <div
          v-else-if="app.businessMode && discoveryError"
          class="empty-state glass"
        >
          <Icon name="compass" :size="34" />
          <h2>公开内容暂时无法加载</h2>
          <p>{{ discoveryError }}</p>
          <button class="button primary" @click="loadDiscovery">
            重试加载
          </button>
        </div>
        <div
          v-else-if="app.businessMode && !feed.length"
          class="empty-state glass"
        >
          <Icon name="feather" :size="34" />
          <h2>还没有公开作品</h2>
          <p>先创建一个角色或故事，发布后它会出现在这里。</p>
          <button class="button primary" @click="navigate('createSelect')">
            开始创作<Icon name="plus" :size="16" />
          </button>
        </div>
        <article
          v-for="entry in feed"
          :key="entry.id"
          class="feed-card"
          :data-feed-id="entry.id"
        >
          <div class="feed-art">
            <Artwork
              :src="entry.cover"
              :image-id="entry.imageId"
              :name="entry.name"
            />
            <div class="feed-art-shade"></div>
          </div>
          <header class="feed-card-heading">
            <button
              class="feed-identity"
              @click="
                navigate({
                  page: entry.kind === 'role' ? 'cardDetail' : 'novelDetail',
                  id: entry.id,
                  tab: publicEntry(entry.id) ? 'public' : undefined,
                })
              "
            >
              <span class="feed-avatar"><Artwork :src="entry.cover" :image-id="entry.imageId" :name="entry.name" /></span
              ><span
                ><strong>{{ entry.name }}</strong
                ><small
                  >{{ entry.tags.slice(0, 2).join(' · ') || (entry.kind === 'role' ? '角色对话' : '互动故事') }}</small
                ></span
              ></button
            ><DevelopmentButton
              class="feed-collect"
              :aria-label="'收藏' + entry.name"
            >
              {{ collectedEntry(entry.id, entry.kind) ? '已收藏' : '收藏' }}
            </DevelopmentButton>
            <button class="feed-fullscreen icon-button" :aria-label="'全屏打开' + entry.name" @click="open(entry.id, entry.kind)">
              <Icon name="external" :size="19" />
            </button>
          </header>
          <p class="feed-ai-label">内容由 AI 生成</p>
          <div class="feed-card-body">
            <FeedConversation v-if="ongoing(entry.id)" :ref="panel => setPanel(entry.id, panel)" :session-id="ongoing(entry.id)!.id" :visible="activeFeedId === entry.id">
              <template #composer-leading>
                <PublicationLikeButton class="feed-like" :count="entry.likeCount || 0" :liked="entry.liked" :name="entry.name" :disabled="app.authenticated && !publicEntry(entry.id)" @like="cancel => likeEntry(entry, cancel)" />
              </template>
            </FeedConversation>
            <template v-else>
              <div class="feed-opening-history">
                <RolePresentationFrame v-if="entry.presentation?.showcase" :presentation="entry.presentation" :cover-asset-id="entry.imageId" :avatar-asset-id="entry.artwork?.avatar?.imageId || entry.imageId" :variables="entry.variables" :character="entry.characterName || entry.name" :before="false" :after="false" title="开场展示" />
                <div class="feed-opening-message" v-if="entry.opening">
                  <Prose :text="entry.opening" :semantic="entry.presentation?.version === 2" />
                </div>
                <p v-else class="feed-empty-opening">{{ entry.introduction || '从你的一句话开始。' }}</p>
              </div>
              <form v-validate class="feed-first-composer" @submit.prevent="startInline(entry)">
                <PublicationLikeButton class="feed-like" :count="entry.likeCount || 0" :liked="entry.liked" :name="entry.name" :disabled="app.authenticated && !publicEntry(entry.id)" @like="cancel => likeEntry(entry, cancel)" />
                <textarea v-model="firstDrafts[entry.id]" aria-label="消息输入" placeholder="说点什么…" rows="1" maxlength="12000" :disabled="startingIds.includes(entry.id)" @keydown="firstEnter($event, entry)" />
                <button type="button" class="feed-inspire icon-button" aria-label="灵感回复" :disabled="app.busy || startingIds.includes(entry.id)" @click="startInline(entry, true)">
                  <Icon :name="startingIds.includes(entry.id) ? 'loading' : 'sparkles'" :class="{ spin: startingIds.includes(entry.id) }" :size="19" />
                </button>
                <button v-if="firstDrafts[entry.id]?.trim()" class="send-action" aria-label="发送消息" :disabled="app.busy || startingIds.includes(entry.id)"><Icon name="send" :size="18" /></button>
              </form>
            </template>
            <div v-if="cardErrors[entry.id]" class="feed-action-error status-banner" role="alert"><p>{{ cardErrors[entry.id] }}</p><button v-if="unavailableCards[entry.id]" class="button" @click="navigate('discover')">看看其他</button></div>
          </div>
        </article>
        <LoadMore v-if="app.businessMode && (!discoveryLoading || feed.length)" :more="hasMore" :loading="discoveryLoading" :error="discoveryError" @load="loadDiscovery" />
        <div v-if="feed.length && !hasMore && !discoveryLoading && !discoveryError" class="feed-ending">
          <Icon name="sparkles" :size="20" aria-hidden="true" />
          <p>每个世界，都有属于你的下一页。</p>
          <button class="button" @click="returnToTop">回到顶部 ↑</button>
          <button class="quiet" @click="navigate('myCreation')">
            写下自己的角色<Icon name="plus" :size="15" />
          </button>
        </div>
      </div>
    </div>
  </section>
  <section v-else-if="family === 'messages'" class="standard-page stack message-inbox">
    <header class="page-heading">
      <div>
        <span class="eyebrow page-ornament" lang="en" aria-hidden="true">WORDS BETWEEN US</span>
        <h1>{{ app.route.page === 'search' ? '寻找一段故事' : '消息' }}</h1>
      </div>
      <span id="messages-search-trigger" class="search-trigger-slot" />
      <button
        v-if="isV1023Visible('msgAdd')"
        class="icon-button"
        aria-label="添加好友或群聊"
        @click="navigate('msgAdd')"
      >
        <Icon name="plus" />
      </button>
    </header>
    <CollapsibleSearch :key="app.key + app.route.page" v-model="query" target="messages-search-trigger" label="搜索内容" trigger-label="搜索消息" :initial-open="app.route.page === 'search'" :placeholder="app.route.page === 'search' ? '搜索角色、故事与会话' : '搜索最近的会话'" />
    <div v-if="app.route.page === 'search'" class="search-content-results">
      <div v-if="!query && searchHistory.length" class="search-history" aria-label="最近搜索">
        <button v-for="item in searchHistory" :key="item" class="result-pill" @click="query = item">{{ item }}</button>
      </div>
      <div v-if="recommendedTags.length" class="toolbar">
        <button
          v-for="tag in recommendedTags"
          :key="tag"
          class="result-pill"
          @click="query = tag"
        >
          {{ tag }}</button
        ><button class="quiet" @click="shuffleRecommendations">
          换一批标签
        </button>
      </div>
      <button
        v-for="entry in (app.businessMode ? publicWorks : contents).filter(
          (c) => (c.name + c.tags.join(' ')).includes(query),
        )"
        :key="entry.id"
        class="result-pill"
        @click="
          navigate({
            page: entry.kind === 'role' ? 'cardDetail' : 'novelDetail',
            id: entry.id,
            tab: publicEntry(entry.id) ? 'public' : undefined,
          })
        "
      >
        <Icon :name="entry.kind === 'role' ? 'user' : 'book'" :size="16" />{{
          entry.name
        }}<Icon name="right" :size="14" />
      </button>
    </div>
    <div v-else class="notification-shortcuts">
      <button
        v-for="[page, label, icon] in messageLinks"
        :key="page"
        class="message-entry glass"
        :aria-label="label"
        :class="{ 'message-entry--hero': page === 'support' }"
        @click="navigate(page)"
      >
        <span class="shortcut-symbol"><Icon :name="icon" :size="22" /><i v-if="noticeUnread[page as keyof typeof noticeUnread]" class="shortcut-dot" aria-label="有未读通知" /></span
        ><span class="message-entry-copy"><span class="message-entry-label">{{ label }}</span><small v-if="page === 'support'">问功能、查问题，也可以提交反馈</small></span><span class="message-entry-arrow"><Icon :name="page === 'support' ? 'external' : 'right'" :size="17" /></span>
      </button>
    </div>
    <div class="section-label message-section-heading"><span>角色与故事</span><small>{{ sessions.length }} 个会话</small></div>
    <div v-if="!sessions.length" class="empty-state glass">
      <Icon name="message" :size="32" />
      <h2>{{ query ? '没有找到相关会话' : '还没有留下对话' }}</h2>
      <p>向一个角色说声你好，或走进一段故事。</p>
      <button class="button primary" @click="navigate('homeCore')">
        去遇见
      </button>
    </div>
    <div class="session-list">
      <MessageSessionRow
        v-for="s in visibleSessions"
        :key="(uiAccountId || 'guest') + ':' + s.id"
        :session="s"
        :pinned="!!pinnedSessions[s.id]"
        :menu-open="sessionMenu === s.id"
        :display-title="sessionRemarks.title(s)"
        :remark="sessionRemarks.remark(s.id)"
        @rename="value => renameInboxSession(s.id, value)"
        :busy="deletingSession === s.id"
        :error="sessionMenu === s.id ? sessionError : ''"
        @menu="sessionMenu = $event ? s.id : ''; sessionError = ''"
        @pin="pinSession(s.id)"
        @remove="deleteInboxSession(s.id)"
        @select="navigate({ page: s.kind === 'role' ? 'chatRoom' : 'reader', id: s.id, entry: 'latest' }); s.unread = false"
      />
      <div v-if="moreSessions" ref="sessionListEdge"><button class="quiet" @click="extendSessions">加载更多会话</button></div>
    </div>
    <section
      v-if="app.businessMode && app.route.page !== 'search' && isV1023Visible('socialChat')"
      class="stack"
    >
      <div class="section-label">好友与群聊</div>
      <p
        v-if="threadsLoading && !humanThreads.length"
        class="muted"
        role="status"
      >
        正在加载真人会话…
      </p>
      <p v-if="threadsError" class="studio-alert status-banner" role="alert">
        {{ threadsError }}
        <button class="quiet" @click="loadThreads">重新加载</button>
      </p>
      <div class="session-list">
        <button
          v-for="thread in humanThreads.filter((row) =>
            (row.display_name || row.title || '').includes(query),
          )"
          :key="thread.id"
          class="session-row glass"
          @click="navigate({ page: 'socialChat', id: thread.id })"
        >
          <span class="session-cover"
            ><Icon
              :name="thread.kind === 'group' ? 'users' : 'user'"
              :size="24" /></span
          ><span class="session-copy"
            ><strong>{{
              thread.display_name ||
              thread.title ||
              (thread.kind === 'group' ? '群聊' : '好友私信')
            }}</strong
            ><small>{{
              thread.last_message ||
              (thread.kind === 'group' ? '多人实时交流' : '继续和朋友聊聊')
            }}</small></span
          ><span class="session-aside"
            ><span v-if="thread.unread_count" class="badge"
              >{{ thread.unread_count }} 条未读</span
            ><Icon v-else name="right" :size="16"
          /></span>
        </button>
      </div>
      <div
        v-if="!threadsLoading && !threadsError && !humanThreads.length"
        class="glass panel"
      >
        <p class="muted">还没有真人会话。添加好友后，可以开始私信或群聊。</p>
        <button class="button quiet" @click="navigate('msgAdd')">
          添加好友或群聊
        </button>
      </div>
    </section>
  </section>
  <section v-else class="standard-page stack discovery-page" @touchstart.passive="beginRefresh" @touchmove="moveRefresh" @touchend="finishRefresh" @touchcancel="refreshTouch = undefined">
    <header class="page-heading">
      <div>
        <span class="eyebrow page-ornament" lang="en" aria-hidden="true">WORLDS AWAIT</span>
      <nav class="discovery-sections" aria-label="发现与关注">
        <h1 v-if="!followingTab" aria-current="page">发现</h1>
        <button v-else type="button" @click="navigate('discover')">发现</button>
        <h1 v-if="followingTab" aria-current="page">关注</h1>
        <button v-else type="button" @click="navigate({ page: 'discover', tab: 'following' })">关注</button>
      </nav></div>
      <span v-if="!followingTab" id="discovery-search-trigger" class="search-trigger-slot" />
    </header>
    <div v-if="!followingTab" class="discovery-toolbar">
      <nav v-if="isV1023Visible('novelSquare')" class="segmented" aria-label="发现内容类型">
        <button
          :class="{ selected: kind === 'role' }"
          @click="
            type = 'role';
            category = '全部';
            app.route.page = 'discover';
          "
        >
          角色卡</button
        ><button
          :class="{ selected: kind === 'story' }"
          @click="
            type = 'story';
            category = '全部';
          "
        >
          互动小说
        </button>
      </nav>
      <CollapsibleSearch :key="app.key + app.route.page" v-model="query" target="discovery-search-trigger" label="搜索角色名、简介或标签" trigger-label="搜索发现" placeholder="搜索角色名、简介或标签" />
    </div>
    <div v-if="!followingTab" ref="filterRoot" class="discovery-filters">
      <div class="discovery-filter-bar">
        <div ref="sortRoot" class="discovery-sort" @focusout="sortFocusOut">
          <button ref="sortTrigger" type="button" class="discovery-sort-trigger" aria-label="排列方式" aria-haspopup="menu" :aria-expanded="sortOpen" aria-controls="discovery-sort-menu" @click="toggleSort" @keydown.down.prevent="toggleSort">{{ sort === 'recent' ? '最新' : '推荐' }}</button>
          <div v-if="sortOpen" id="discovery-sort-menu" ref="sortMenu" class="discovery-sort-menu glass" role="menu" aria-label="排列方式" @keydown="sortKeys">
            <button v-for="option in [{ value: 'recommend', label: '推荐' }, { value: 'recent', label: '最新' }]" :key="option.value" type="button" role="menuitemradio" :aria-checked="sort === option.value" @click="chooseSort(option.value)"><span>{{ option.label }}</span><Icon v-if="sort === option.value" name="check" :size="18" /></button>
          </div>
        </div>
        <div class="discovery-filter-scroll" aria-label="快捷筛选条件，其余选项在筛选面板">
          <button type="button" :aria-pressed="allFilters" @click="clearFilters()">全部</button>
          <button v-for="tag in topTags" :key="tag" type="button" :aria-pressed="category === tag" @click="category = category === tag ? '全部' : tag">{{ tag }}</button>
        </div>
        <button type="button" class="discovery-filter-toggle" :aria-expanded="filterDrawer" aria-controls="discovery-filter-panel" @click="filterDrawer = !filterDrawer">{{ filterDrawer ? '收起' : '筛选' }}</button>
      </div>
      <div class="discovery-panel-reveal" :class="{ expanded: filterDrawer }" :inert="!filterDrawer" @keydown.esc.stop="filterDrawer = false">
        <section id="discovery-filter-panel" class="discovery-filter-panel glass" aria-label="筛选作品">
          <div class="discovery-filter-groups">
            <div v-for="group in filterGroups" :key="group.key" class="discovery-filter-group" role="group" :aria-label="group.name">
              <strong>{{ group.name }}</strong>
              <div><button v-for="option in group.options" :key="option" type="button" class="discovery-filter-option" :aria-pressed="selectedFilter(group.key, option)" @click="selectFilter(group.key, option)">{{ option }}</button></div>
            </div>
          </div>
          <footer><button type="button" class="button quiet" @click="clearFilters(true)">重置</button><button type="button" class="button primary" @click="filterDrawer = false; resetDiscovery()">确认</button></footer>
        </section>
      </div>
    </div>
    <p v-if="discoveryError" role="alert" class="studio-alert status-banner">
      {{ discoveryError }}
    </p>
    <button
      v-if="discoveryError"
      class="button quiet"
      :disabled="discoveryLoading"
      @click="loadDiscovery"
    >
      重试加载
    </button>
    <p v-if="discoveryLoading" role="status" aria-live="polite" class="muted">
      正在加载作品…
    </p>
    <div
      v-if="!filtered.length && !discoveryLoading && !discoveryError"
      class="empty-state glass"
    >
      <Icon name="feather" :size="34" />
      <template v-if="followingTab">
        <h2>{{ followingSummary?.author_count ? '关注的作者还没有可见角色卡' : '还没有关注作者' }}</h2>
        <button class="button primary" @click="navigate('discover')">去发现</button>
      </template>
      <template v-else>
      <h2>
        {{
          query
            ? '换一种寻找的方式'
            : app.businessMode
              ? '暂时还没有公开作品'
              : '还没有属于你的角色'
        }}
      </h2>
      <p>写下一个名字，让想象有个归处。</p>
      <button class="button primary" @click="navigate('createSelect')">
        创建角色<Icon name="plus" :size="16" />
      </button>
      </template>
    </div>
    <div ref="discoveryRoot" class="discovery-grid">
      <template v-for="entry in filtered" :key="entry.id">
        <RoleCardView
          v-if="entry.kind === 'role'"
          :data-publication-id="entry.id"
          :role="entry"
          variant="discover"
          status=""
          :source-label="entry.authorName"
          :heat="entry.heat"
          :featured="entry.featured"
          :like-count="entry.likeCount"
          :liked="entry.liked"
          :aria-busy="startingIds.includes(entry.id)"
          @open="navigate({ page: 'cardDetail', id: entry.id, tab: app.businessMode ? 'public' : undefined })"
          @like="cancel => likeEntry(entry, cancel)"
        />
        <button
          v-else
          class="discovery-card glass"
          :class="{ 'discovery-card--featured': entry.featured }"
          @click="
            navigate({
              page: 'novelDetail',
              id: entry.id,
              tab: app.businessMode ? 'public' : undefined,
            })
          "
        >
          <div class="discovery-cover">
            <Artwork defer
              :src="entry.cover"
              :image-id="entry.imageId"
              :name="entry.name"
            /><span class="cover-kind">互动小说</span>
          </div>
          <div class="discovery-body">
            <h2 :class="{ 'discovery-card__title--featured': entry.featured }">{{ entry.name }}<span v-if="entry.featured" class="discovery-card__featured-mark" aria-label="加精作品" title="加精作品">精</span></h2>
            <p>{{ entry.introduction }}</p>
            <div class="tag-row">
              <span v-for="tag in entry.tags.slice(0, 3)" :key="tag">{{ tag }}</span
              ><Icon name="arrow" :size="16" />
            </div>
          </div>
        </button>
        <div v-if="cardErrors[entry.id]" class="studio-alert status-banner" role="alert"><p>{{ cardErrors[entry.id] }}</p><button v-if="unavailableCards[entry.id]" class="button" @click="navigate('discover')">看看其他</button></div>
      </template>
    </div>
    <LoadMore v-if="app.businessMode && publicWorks.length && !discoveryError" :more="hasMore" :loading="discoveryLoading" @load="loadDiscovery" />
  </section>
</template>
<style scoped>
.discovery-filter-scroll { flex-wrap: nowrap; overflow-x: auto; height: auto; max-height: none; }
.discovery-sort { position: relative; flex: none; z-index: 25; }
.discovery-sort-trigger { position: relative; isolation: isolate; min-height: 44px; padding: 0 .76em; border: 0; background: transparent; font-size: var(--text-12); font-weight: 500; white-space: nowrap; }
.discovery-sort-trigger::before { content: ''; position: absolute; inset: calc((100% - 2em) / 2) 0; z-index: -1; border: 1px solid var(--border); border-radius: 11px; background: var(--surface); }
.discovery-sort-menu { position: absolute; top: calc(100% + .5em); left: 0; min-width: 10em; padding: .5em; border-radius: 23px; z-index: 1; }
.discovery-sort-menu > button { display: flex; justify-content: space-between; gap: 1em; min-height: 3.4em; width: 100%; padding: .6em .76em; border-radius: 14px; font-size: var(--text-13); font-weight: 500; }
.discovery-sort-menu > button[aria-checked='true'] { color: var(--ink); background: color-mix(in srgb, var(--soft) 45%, transparent); }
.discovery-sort-menu > button:hover { background: var(--soft); }
.discovery-page .discovery-toolbar { display: contents; }
.discovery-filters { min-width: 0; }
.discovery-filter-bar { display: flex; align-items: center; gap: 1.5%; min-width: 0; }
.discovery-filter-scroll { position: relative; display: flex; flex: 1; flex-wrap: wrap; column-gap: 3px; align-items: center; height: 44px; overflow: hidden; min-width: 0; }
.discovery-filter-scroll::-webkit-scrollbar { display: none; }
.discovery-filter-scroll button, .discovery-filter-toggle { position: relative; isolation: isolate; flex: none; white-space: nowrap; height: 44px; padding: 0 .76em; border: 0; background: transparent; font-size: var(--text-12); font-weight: 500; }
.discovery-filter-scroll button::before, .discovery-filter-toggle::before { content: none; }
.discovery-filters button[aria-pressed='true'] { color: var(--accent); text-decoration: underline; text-underline-offset: 4px; }
.discovery-panel-reveal { display: grid; grid-template-rows: 0fr; visibility: hidden; transition: grid-template-rows var(--dur-fast) var(--ease-emphasis), visibility var(--dur-fast); }
.discovery-panel-reveal.expanded { grid-template-rows: 1fr; visibility: visible; }
.discovery-filter-panel { min-height: 0; overflow: hidden; border-radius: 23px; }
.discovery-filter-groups { max-height: max(100px, calc(22dvh - 52px)); overflow-y: auto; overscroll-behavior: contain; }
.discovery-filter-group { display: grid; grid-template-columns: 4em 1fr; gap: 9px; padding: 4px 9px; font-size: var(--text-12); border-bottom: 1px solid var(--line); }
.discovery-filter-group strong { padding-top: 12px; font-weight: 500; }
.discovery-filter-group > div { display: flex; flex-wrap: wrap; gap: 0 4px; }
.discovery-page .discovery-filter-option { position: relative; min-height: 44px; padding: 0 6px; border: 0; border-radius: var(--r-m); background: transparent; background-image: none; box-shadow: none; font-size: var(--text-12); line-height: 1.3; }
.discovery-page .discovery-filter-option[aria-pressed='true'] { color: var(--accent); font-weight: 600; }
.discovery-page .discovery-filter-option:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.discovery-filter-panel footer { display: flex; justify-content: flex-end; gap: 9px; padding: 9px; }
.discovery-page .discovery-filter-panel footer .button { min-height: 28px; padding: 5px 12px; font-size: var(--text-12); line-height: 1.3; border-radius: var(--r-btn); }
.discovery-filter-panel footer .button::after { inset: -8px 0; }
@media (prefers-reduced-motion: reduce) { .discovery-panel-reveal { transition: none; } }
@media (max-width: 700px) {
  .discovery-page .discovery-filter-scroll button,
  .discovery-page .discovery-filter-toggle,
  .discovery-page .discovery-sort-trigger { font-size: max(12px, calc(var(--text-12) - 1px)); }
  .discovery-page .discovery-sort-trigger { min-height: 40px; }
  .discovery-page .discovery-sort-trigger::before { inset-block: calc((100% - 1.75em) / 2); }
}
.discovery-page > .page-heading .discovery-sections { grid-area: 2 / 1; justify-self: start; }
.discovery-sections { display: flex; align-items: baseline; gap: 12px; margin: 0; padding: 0; border: 0; background: none; box-shadow: none; }
.discovery-page.discovery-page.stack .page-heading .discovery-sections > :is(h1, button) {
  position: relative; display: block; margin: 0; padding: 0 0 7px; border: 0; border-radius: 0;
  background: none; box-shadow: none; color: var(--muted); font: 400 var(--text-22)/1.3 var(--sans);
  min-height: 0; letter-spacing: .01em;
}
.discovery-page.discovery-page.stack .page-heading .discovery-sections > h1 { color: var(--ink); font-weight: 500; }
.discovery-sections > h1::after { content: ''; position: absolute; inset-inline: 1px; bottom: 0; height: 2px; border-radius: 2px; background: var(--accent); }
.following-summary { font-size:var(--text-13); line-height:1.6; }
</style>
