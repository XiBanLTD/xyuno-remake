<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue';
import { app, sessionFor, back, navigate, returnToMessageList, businessClient } from '../store';
import { muteConversationAudio } from '../media';
import Icon from '../components/Icon.vue';
import ConversationAppearanceControl from '../components/ConversationAppearanceControl.vue';
import { useConversationAppearance, conversationAppearanceKey } from '../services/conversation-appearance';
import ConversationHeader from '../components/ConversationHeader.vue';
import ConversationPanel from '../components/ConversationPanel.vue';
import ConversationBackground from '../components/ConversationBackground.vue';
import { xyunoContextKey } from '../services/xyuno-context';
import { attachAuthorStyle } from '../services/author-style';
import '../styles/xyuno-author.css';
import ConversationSettingsDrawer from '../components/ConversationSettingsDrawer.vue';
import '../styles/conversation-surface.css';
import { useSessionRemarks } from '../services/session-remarks';
import { openingPublication } from '../services/publication-session';
import { conversationDetailTarget } from '../services/conversation-detail-target';
const opening = computed(() => openingPublication.value?.owner === app.key && openingPublication.value?.routeId === app.route.id ? openingPublication.value : undefined);
const sessionRemarks = useSessionRemarks(() => String(businessClient()?.account?.account_id || (app.authenticated ? app.key.split('.')[0] : '')));
const session = computed(() => sessionFor());
const detailTarget = computed(() => {
  const current = session.value;
  if (!current) return undefined;
  return conversationDetailTarget(current, app.data.roles, businessClient()?.works.values() || []);
});
const { appearance, update: updateAppearance, style: appearanceStyle } = useConversationAppearance(() => [app.key, String(businessClient()?.account?.account_id || ''), session.value?.id || '']);
provide(conversationAppearanceKey, appearance);
const viewportHeight = ref('100dvh');
const backgroundTone = ref<'light' | 'dark'>('dark');
function resizeViewport() {
  const viewport = window.visualViewport;
  viewportHeight.value = viewport && viewport.scale === 1 ? `${viewport.height}px` : '100dvh';
  const keyboard = window.matchMedia('(max-width: 760px)').matches && !!viewport &&
    viewport.scale === 1 && window.innerHeight - viewport.height > 100;
  document.documentElement.dataset.keyboardOpen = String(keyboard);
}
onMounted(() => { resizeViewport(); window.visualViewport?.addEventListener('resize', resizeViewport); window.addEventListener('resize', resizeViewport); });
onBeforeUnmount(() => { window.visualViewport?.removeEventListener('resize', resizeViewport); window.removeEventListener('resize', resizeViewport); delete document.documentElement.dataset.keyboardOpen; });
const workId = computed(() => session.value?.contentId || session.value?.id || '');
provide(xyunoContextKey, computed(() => ({ workId: workId.value, formal: true, externalResources: true })));
watch(() => [workId.value, session.value?.roleSnapshot?.presentation?.css, app.key] as const, ([id, css], _, cleanup) => {
  if (id) cleanup(attachAuthorStyle(document, id, css || ''));
}, { immediate: true });
const authorBackgroundId = computed(() => session.value?.roleSnapshot?.backgroundImageId ||
  (!app.businessMode ? app.data.roles.find(role => role.id === session.value?.contentId)?.backgroundImageId : undefined));
const backgroundImageId = computed(() => authorBackgroundId.value || session.value?.appearance?.background_asset_id);
const waitActive = computed(() => !!session.value?.pending || !!session.value?.pendingRequestId || (app.busy && app.currentSessionId === session.value?.id));
const headerStatus = computed(() => {
  const s = session.value;
  if (waitActive.value && s?.status === 'uncertain') return '正在恢复回复…';
  if (s?.pendingNotice === '超时') return '正在确认回复…';
  return waitActive.value ? '正在思考…' : '持续记录中';
});
const settingsOpen = ref(false), drawerInitial = ref('');
function returnToMessages() {
  settingsOpen.value = false;
  openingPublication.value = undefined;
  (document.activeElement as HTMLElement | null)?.blur();
  returnToMessageList();
}
function openSettings(section = '') { drawerInitial.value = section; settingsOpen.value = true; }
function openContentDetail() {
  if (!detailTarget.value) return;
  settingsOpen.value = false;
  (document.activeElement as HTMLElement | null)?.blur();
  navigate(detailTarget.value);
}
function toggleMute() {
  updateAppearance({ ...appearance.value, muted: !appearance.value.muted });
}
watch(() => [appearance.value.muted, session.value?.id], () => muteConversationAudio(appearance.value.muted ? session.value?.id || '' : ''), { immediate: true });
onBeforeUnmount(() => muteConversationAudio(''));
watch(() => [session.value?.id, app.key], () => { settingsOpen.value = false; });
watch(() => app.route.page, page => { if (page === 'readerMenu') openSettings(); }, { immediate: true });
</script>
<template>
  <section v-if="opening" class="reading-layout conversation-surface conversation-opening" :style="{ '--conversation-viewport-height': viewportHeight }">
    <div class="conversation-gradient-background" aria-hidden="true" />
    <div class="conversation-edge-blend" aria-hidden="true" />
    <ConversationHeader :title="opening.name" :cover="opening.cover" :image-id="opening.imageId" :kind="opening.kind" :status="opening.error ? '未能开启' : '正在开启会话…'" @back="returnToMessages" />
    <div class="reading-conversation empty-state" :aria-busy="!opening.error">
      <div v-if="opening.error" class="status-banner" role="alert"><p>{{ opening.error }}</p><button @click="navigate('discover')">看看其他</button></div>
      <p v-else role="status">正在开启会话…</p>
    </div>
  </section>
  <section v-else-if="session" id="xyuno-skin" data-xyuno-slot="skin" data-xyuno-style-owner :data-xyuno-work="workId" :data-theme="app.data.preferences.mode" :data-tone="backgroundImageId ? (appearance.brightness <= 58 ? 'dark' : backgroundTone) : app.data.preferences.mode" class="reading-layout conversation-surface" :style="{ ...appearanceStyle, '--conversation-viewport-height': viewportHeight }" :data-scene-mode="app.data.preferences.mode" data-scene-source="work" :class="{ 'has-scene-background': !!backgroundImageId }">
    <div class="conversation-gradient-background" aria-hidden="true" />
    <ConversationBackground :image-id="backgroundImageId" full-window @tone="backgroundTone = $event" />
    <div class="conversation-edge-blend" aria-hidden="true" />
    <ConversationHeader :title="sessionRemarks.title(session)" :cover="session.cover" :image-id="session.imageId" :role-id="session.contentId" :artwork="session.roleSnapshot?.artwork" :kind="session.kind" :muted="appearance.muted" :status="headerStatus"
      :detail-available="!!detailTarget" @detail="openContentDetail"
      @back="returnToMessages" @audio="toggleMute" @settings="openSettings()">
      <template #appearance><ConversationAppearanceControl :key="app.key + session.id" :model-value="appearance" :has-image="!!backgroundImageId" :image-id="backgroundImageId" :session-id="session.id" :author-background="!!authorBackgroundId" @update:model-value="updateAppearance" /></template>
    </ConversationHeader>
    <div class="reading-conversation">
      <ConversationPanel :session-id="session.id" :entry="app.route.entry || 'top'" background-in-parent />
    </div>
    <Transition name="conversation-drawer">
      <ConversationSettingsDrawer v-if="settingsOpen" :key="app.key + session.id" :session-id="session.id" :initial="drawerInitial" @close="settingsOpen = false" />
    </Transition>
  </section>
  <section v-else class="empty-state glass">
    <Icon name="book" :size="40" /><h1>这段故事还没开始</h1><p>从一个角色或世界，开启新的会话。</p>
    <button class="button primary" @click="navigate('discover')">返回发现</button>
  </section>
</template>
<style scoped>
.conversation-opening :deep(.reading-tools) { display: none; }
</style>
