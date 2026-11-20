<script setup lang="ts">
import BackButton from './components/BackButton.vue';
import {
  computed,
  nextTick,
  ref,
  onMounted,
  onBeforeUnmount,
  watch,
} from 'vue';
import {
  app,
  navigate,
  replaceRoute,
  back,
  bootstrap,
  report,
  retrySave,
  exportLocalRecovery,
  restorePageScroll,
} from './store';
import { routeFamily, navigation } from './routes';
import { defineRouteView } from './services/route-view';
import { manageOverlayFocus } from './services/overlay-focus';
import { DEVELOPMENT_NOTICE } from './services/development-notice';
import { routeAvailable as available, v1023Capability } from './v1023';
import Icon from './components/Icon.vue';
import AuthDialog from './components/AuthDialog.vue';
import AuthView from './views/AuthView.vue';
import AuthSplash from './components/AuthSplash.vue';
import GuestWelcome from './components/GuestWelcome.vue';
import { localTestEntry, localTestSession, leaveLocalTest } from './services/local-test-session';
import ImageCropDialog from './components/ImageCropDialog.vue';
import ExploreView from './views/ExploreView.vue';
import ConversationView from './views/ConversationView.vue';
import './media';
import { startAccountActivity, startGuestActivity } from './services/account-activity';
import { productPages } from './services/product';
import { decorations, refreshDecorations, decorationStyles } from './services/decorations';
watch(()=>[app.key,app.businessMode],()=>{decorations.value=[];if(app.businessMode)void refreshDecorations().catch(()=>{});},{immediate:true});
const ProductHub = defineRouteView('ProductHub', () => import('./views/ProductHub.vue'));
const StudioView = defineRouteView('StudioView', () => import('./views/StudioView.vue'));
const ContentView = defineRouteView(
  'ContentView',
  () => import('./views/ContentView.vue'),
);
const CollectionView = defineRouteView(
  'CollectionView',
  () => import('./views/CollectionView.vue'),
);
const PersonalView = defineRouteView(
  'PersonalView',
  () => import('./views/PersonalView.vue'),
);
const PreferencesView = defineRouteView(
  'PreferencesView',
  () => import('./views/PreferencesView.vue'),
);
const CommunityView = defineRouteView(
  'CommunityView',
  () => import('./views/CommunityView.vue'),
);
if (localTestEntry) replaceRoute({ page: 'discover' });
const family = computed(() => routeFamily(app.route.page));
const adminRoute = computed(() => family.value === 'administration');
const adminDestination = computed(() => {
  if (app.route.page === 'productAdmin')
    return import.meta.env.VITE_BUSINESS_ADMIN_URL || (import.meta.env.DEV ? 'http://127.0.0.1:5173/' : '');
  const base = import.meta.env.VITE_SERVICE_ADMIN_URL || (import.meta.env.DEV ? 'http://127.0.0.1:5175/' : '');
  return base && base.replace(/\/$/, '') + (app.route.page === 'providerAdmin' ? '/providers' : '/capabilities');
});
const authRoute = computed(() => family.value === 'authentication');
let stopActivity: (() => void) | undefined;
watch(() => [app.key, app.authenticated, app.businessMode, adminRoute.value, authRoute.value], () => {
  stopActivity?.(); stopActivity=undefined;
  if (app.key && app.authenticated && app.businessMode && !adminRoute.value && !authRoute.value)
    stopActivity=startAccountActivity(app.key);
}, { immediate:true });
onBeforeUnmount(() => { stopActivity?.(); stopGuestActivity?.(); });

const startupDismissed = ref(false);
const splashTransition = ref(false);
const returnAuthFocus = ref(false);
const guestRoute = computed(() => !app.authenticated && !localTestSession.active && !adminRoute.value &&
  ['feed', 'discovery', 'messages', 'studio', 'collection', 'personal', 'conversation', 'content'].includes(family.value));
let stopGuestActivity: (() => void) | undefined;
watch(() => [app.authenticated, app.businessMode, guestRoute.value, adminRoute.value, authRoute.value], () => {
  stopGuestActivity?.(); stopGuestActivity = undefined;
  if (!app.authenticated && app.businessMode && guestRoute.value)
    stopGuestActivity = startGuestActivity();
}, { immediate: true });
watch(() => app.route.page, (page, previous) => {
  if (previous === 'splash') splashTransition.value = true;
  if (['login', 'register', 'forgot'].includes(previous) && routeFamily(page) !== 'authentication') returnAuthFocus.value = true;
});
function finishRouteEntry() {
  restorePageScroll(); splashTransition.value = false;
  if (returnAuthFocus.value) {
    returnAuthFocus.value = false;
    (document.querySelector<HTMLElement>('.guest-page button') || document.getElementById('main-content'))?.focus({ preventScroll: true });
  }
}
function skipToContent(event: MouseEvent) {
  event.preventDefault();
  document.getElementById('main-content')?.focus();
}
const routeAvailable = (page: string) => available(page, app.capabilities);
const homeFeed = computed(() => family.value === 'feed');
const mobileNavigationVisible = computed(() =>
  ['homeCore', 'follow', 'discover', 'novelSquare', 'messages', 'myCreation', 'shelf', 'profile'].includes(app.route.page),
);
const mobileNavigation = ref<HTMLElement>();
const navigationClearance = ref(0);
let navigationObserver: ResizeObserver | undefined;
function measureNavigation() {
  const element = mobileNavigation.value;
  navigationClearance.value = element && getComputedStyle(element).display !== 'none'
    ? Math.max(0, window.innerHeight - element.getBoundingClientRect().top) : 0;
}
watch(mobileNavigation, async element => {
  navigationObserver?.disconnect();
  if (element) { navigationObserver = new ResizeObserver(measureNavigation); navigationObserver.observe(element); }
  await nextTick(); measureNavigation();
});
const currentTab = computed(() => {
  const f = family.value;
  if (f === 'feed') return 'discover';
  if (f === 'collection') return 'shelf';
  if (
    f === 'messages' || f === 'conversation' ||
    [
      'moments',
      'likesCollect',
      'newFollows',
      'commentsAt',
      'msgAdd',
      'sysMessages',
    ].includes(app.route.page)
  )
    return 'messages';
  if (f === 'studio') return 'myCreation';
  if (f === 'discovery' || f === 'content') return 'discover';
  return 'profile';
});
function keyboard(e: KeyboardEvent) {
  if (e.key === 'Escape' && !app.busy) {
    app.authOpen = false;
    app.sheet = '';
  }
  if (e.key === 'Tab') {
    if (document.querySelector('dialog[open]')) return;
    const dialog = document.querySelector<HTMLElement>('[role=dialog]');
    if (!dialog) return;
    const nodes = [
      ...dialog.querySelectorAll<HTMLElement>(
        'button:not(:disabled),input:not(:disabled),textarea:not(:disabled),[tabindex="0"]',
      ),
    ].filter((n) => n.offsetParent !== null);
    const first = nodes[0],
      last = nodes.at(-1);
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first?.focus();
    }
  }
}
let releaseOverlayFocus: (() => void) | undefined;
onMounted(() => {
  releaseOverlayFocus = manageOverlayFocus(document);
  void bootstrap().catch(report);
  window.addEventListener('keydown', keyboard);
  window.addEventListener('resize', measureNavigation);
});
onBeforeUnmount(() => { navigationObserver?.disconnect(); window.removeEventListener('resize', measureNavigation); window.removeEventListener('keydown', keyboard); releaseOverlayFocus?.(); });
</script>
<template>
  <div
    class="universe-shell"
    :style="[decorationStyles(), { '--navigation-clearance': navigationClearance + 'px' }]"
    :class="{
      'reading-shell': family === 'conversation',
      'home-feed-shell': homeFeed,
      'admin-shell': adminRoute,
      'auth-shell': authRoute,
    }"
  >
    <a class="skip-link" href="#main-content" @click="skipToContent">跳到内容</a>
    <aside v-if="!adminRoute && !authRoute" class="navigation-rail">
      <button
        class="brand-symbol"
        aria-label="芯宇宙首页"
        @click="navigate('homeCore')"
      >
        <Icon name="orbit" :size="32" />
      </button>
      <nav aria-label="主导航">
        <button
          v-for="item in navigation"
          :key="item.page"
          :class="{
            active: currentTab === item.page,
            creation: item.page === 'myCreation',
          }"
          :aria-current="currentTab === item.page ? 'page' : undefined"
          @click="navigate(item.page)"
        >
          <Icon :name="item.icon" :size="23" /><span>{{ item.label }}</span>
        </button>
      </nav>
      <div class="rail-bottom">
        <button
          class="icon-button"
          aria-label="外观设置"
          @click="navigate('themeStyle')"
        >
          <Icon name="palette" /></button
        ><button
          class="icon-button"
          aria-label="设置"
          @click="navigate('settings')"
        >
          <Icon name="settings" />
        </button>
      </div>
    </aside>
    <div class="main-shell">
      <header v-if="!homeFeed && !adminRoute && !authRoute" class="global-header">
        <button class="wordmark" @click="navigate('homeCore')">
          <span>芯宇宙</span><small>EVERY CHOICE ECHOES</small>
        </button>
        <div class="global-actions">
          <span
            v-if="app.saveState"
            class="save-status"
            :class="{ error: app.saveError || app.workSaveIssues.length }"
            ><i></i>{{ app.saveState }}</span
          ><button
            class="icon-button mobile-theme"
            aria-label="外观设置"
            @click="navigate('themeStyle')"
          >
            <Icon name="palette" :size="19" /></button
          ><button
            class="connection-button glass"
            @click="
              app.authenticated ? navigate('settings') : (app.authOpen = true)
            "
          >
            <span v-if="app.authenticated" class="connection-dot"></span
            ><Icon v-else name="user" :size="16" />{{
              app.connecting
                ? '连接中'
                : app.authenticated
                  ? app.data.profile.name
                  : '登录'
            }}<Icon name="right" :size="14" />
          </button>
        </div>
      </header>
      <div v-if="app.saveError" class="save-warning status-banner" role="alert">
        <span>{{ app.saveError }}</span
        ><button class="quiet" :disabled="app.saveRetrying" @click="retrySave">{{ app.saveRetrying ? '正在重试…' : '重试保存' }}</button>
      </div>
      <div v-for="issue in app.workSaveIssues" :key="issue.workId" class="save-warning status-banner" role="status">
        <span>作品「{{ issue.name }}」的修改未生效：{{ issue.message }} 不影响其他内容保存。</span>
        <button class="quiet" @click="navigate({ page: issue.kind === 'character' ? 'createProStory' : 'storyCreate', tab: issue.kind === 'character' ? 'opening' : undefined, id: issue.workId })">修正作品</button>
      </div>
      <div v-if="app.cacheError" class="save-warning status-banner" role="status">
        <span>{{ app.cacheError }}</span>
        <button class="quiet" @click="exportLocalRecovery">导出本机副本</button>
      </div>
      <main
        id="main-content"
        tabindex="-1"
        class="page-outlet"
        :class="{ wide: homeFeed || family === 'conversation', 'home-feed-main': homeFeed }"
      >
        <div v-if="localTestSession.active && !authRoute && !adminRoute" class="auth-test-banner status-banner" role="status">
          <span>{{ localTestSession.error || (app.authenticated ? '测试账号已连接' : app.ready ? '本地预览' : '正在连接测试账号…') }}</span>
          <button class="auth-link" @click="leaveLocalTest(); navigate('login')">退出测试</button>
        </div>
        <Transition :name="authRoute || splashTransition ? 'auth-route' : 'page'" mode="out-in" @after-enter="finishRouteEntry"
          ><div
            :key="['feed', 'studio', 'authentication'].includes(family) ? family : app.route.page"
            class="page-frame"
            :class="{ 'home-feed-frame': homeFeed }"
          >
            <AuthView v-if="authRoute" />
            <section v-else-if="adminRoute" class="empty-state glass">
              <h1>{{ app.route.page === 'productAdmin' ? '业务运营管理' : '服务管理' }}</h1>
              <a v-if="adminDestination" class="button" :href="adminDestination" referrerpolicy="no-referrer">进入管理端</a>
              <p v-else>未配置管理端地址。</p>
              <button class="button" @click="navigate('discover')">返回发现</button>
            </section>
            <section v-else-if="!routeAvailable(app.route.page)" class="empty-state glass" data-testid="unavailable-route">
              <div class="toolbar">
                <BackButton v-if="!adminRoute" @click="back()" />
                <button v-if="!adminRoute" class="icon-button" aria-label="外观设置" @click="navigate('themeStyle')">◐</button>
              </div>
              <h1>{{ v1023Capability(app.route.page).label }}</h1>
              <p>暂未开放</p>
              <button v-if="!adminRoute" class="button" @click="navigate('homeCore')">返回首页</button>
              <button v-else-if="app.route.page !== 'productAdmin'" class="button" @click="navigate('productAdmin')">返回运营后台</button>
            </section>
            <GuestWelcome v-else-if="guestRoute" />
            <ProductHub v-else-if="productPages.has(app.route.page)" />
            <ExploreView
              v-else-if="['feed', 'messages', 'discovery'].includes(family)"
              :family="family"
            /><ConversationView
              v-else-if="family === 'conversation'"
            /><StudioView v-else-if="family === 'studio'" /><ContentView
              v-else-if="family === 'content'"
            /><CollectionView
              v-else-if="family === 'collection'"
            /><PersonalView v-else-if="family === 'personal'" /><PreferencesView
              v-else-if="family === 'preferences'"
            /><CommunityView v-else-if="family === 'community'" />
            <section v-else class="welcome-screen glass">
              <Icon name="orbit" :size="64" /><span class="eyebrow"
                >EVERY CHOICE ECHOES</span
              >
              <h1>芯宇宙</h1>
              <p>让想象里的世界，有一个归处。</p>
              <button class="button primary" @click="app.authOpen = true">
                登录芯宇宙<Icon name="arrow" /></button
              ><button class="quiet" @click="navigate('homeCore')">
                先看看这里的故事
              </button>
            </section>
          </div></Transition
        >
      </main>
    </div>
    <nav
      v-if="mobileNavigationVisible"
      ref="mobileNavigation"
      class="mobile-navigation glass"
      aria-label="移动导航"
    >
      <button
        v-for="item in navigation"
        :key="item.page"
        :class="{
          active: currentTab === item.page,
          creation: item.page === 'myCreation',
        }"
        :aria-current="currentTab === item.page ? 'page' : undefined"
        @click="navigate(item.page)"
      >
        <span class="mobile-icon"><Icon :name="item.icon" :size="item.page === 'myCreation' ? 27 : 22" /></span
        ><span>{{ item.label }}</span
        ><i
          v-if="
            item.page === 'messages' && app.data.sessions.some((s) => s.unread)
          "
          class="nav-dot"
        ></i>
      </button>
    </nav>
    <AuthDialog v-if="!adminRoute" /><Transition name="toast"
      ><div v-if="app.toast" class="toast-message" :class="{ 'development-notice': app.toast === DEVELOPMENT_NOTICE }" role="status" aria-live="polite" aria-atomic="true">
        {{ app.toast }}
      </div></Transition
    >
    <AuthSplash v-if="!app.ready && !startupDismissed && !adminRoute && !authRoute" loading @skip="startupDismissed = true" />
  </div>
  <ImageCropDialog />
</template>
<style scoped src="./styles/navigation.css"></style>
