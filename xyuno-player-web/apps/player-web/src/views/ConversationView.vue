<script setup lang="ts">
import { computed, onBeforeUnmount, provide, ref, shallowRef, watch } from 'vue';
import { app, sessionFor, back, navigate, returnToMessageList, businessClient, reloadedConversation } from '../../../../packages/web-shared/src/store';
import { muteConversationAudio } from '../media';
import Icon from '../../../../packages/web-shared/src/components/Icon.vue';
import ConversationAppearanceControl from '../../../../packages/web-shared/src/components/ConversationAppearanceControl.vue';
import { useConversationAppearance, conversationAppearanceKey } from '../../../../packages/web-shared/src/services/conversation-appearance';
import type { ImageSample } from '../../../../packages/web-shared/src/image-tone';
import { initialBrightness, pendingPalette } from '../../../../packages/web-shared/src/services/conversation-brightness';
import ConversationHeader from '../../../../packages/web-shared/src/components/ConversationHeader.vue';
import ConversationPanel from '../components/ConversationPanel.vue';
import ConversationLoadingSkeleton from '../components/ConversationLoadingSkeleton.vue';
import { useConversationEntry } from '../services/conversation-entry';
import ConversationBackground from '../../../../packages/web-shared/src/components/ConversationBackground.vue';
import { xyunoContextKey } from '../../../../packages/web-shared/src/services/xyuno-context';
import { attachAuthorStyle } from '../../../../packages/web-shared/src/services/author-style';
import '../../../../packages/web-shared/src/styles/xyuno-author.css';
import ConversationSettingsDrawer from '../components/ConversationSettingsDrawer.vue';
import '../../../../packages/web-shared/src/styles/conversation-surface.css';
import { useSessionRemarks } from '../services/session-remarks';
import { openingPublication } from '../services/publication-session';
import { conversationDetailTarget } from '../services/conversation-detail-target';
const opening = computed(() => openingPublication.value?.owner === app.key && openingPublication.value?.routeId === app.route.id ? openingPublication.value : undefined);
const sessionRemarks = useSessionRemarks(() => String(businessClient()?.account?.account_id || (app.authenticated ? app.key.split('.')[0] : '')));
const session = computed(() => sessionFor());
const surface = ref<HTMLElement>();
const panel = ref<InstanceType<typeof ConversationPanel>>();
const entryKey = computed(() => !opening.value && session.value
  ? JSON.stringify([app.key, session.value.id]) : undefined);
const { loading } = useConversationEntry(
  () => entryKey.value, surface, () => !panel.value || panel.value.entryPending,
);
const detailTarget = computed(() => {
  const current = session.value;
  if (!current) return undefined;
  return conversationDetailTarget(current, app.data.roles, businessClient()?.works.values() || []);
});
const { appearance, initializeBrightness, update: updateAppearance, style: appearanceStyle } = useConversationAppearance(() => [app.key, String(businessClient()?.account?.account_id || ''), session.value?.id || '']);
provide(conversationAppearanceKey, appearance);
const backgroundTone = ref<'light' | 'dark'>('dark');
const workId = computed(() => session.value?.contentId || session.value?.id || '');
provide(xyunoContextKey, computed(() => ({ workId: workId.value, formal: true, externalResources: true })));
const displayRole = computed(() => panel.value?.roleDisplay ?? session.value?.roleSnapshot);
watch(() => [workId.value, displayRole.value?.presentation?.css, app.key] as const, ([id, css], _, cleanup) => {
  if (id) cleanup(attachAuthorStyle(document, id, css || ''));
}, { immediate: true });
const authorBackgroundId = computed(() => displayRole.value?.backgroundImageId ||
  (!app.businessMode ? app.data.roles.find(role => role.id === session.value?.contentId)?.backgroundImageId : undefined));
const backgroundImageId = computed(() => authorBackgroundId.value || session.value?.appearance?.background_asset_id);
const sample = shallowRef<ImageSample | null>();
watch([entryKey, backgroundImageId], () => {
  sample.value = undefined;
  backgroundTone.value = 'dark';
}, { flush: 'sync' });
watch([sample, loading, surface, () => session.value?.detailLoaded], ([image, pending, root, ready], _, cleanup) => {
  if (pending || !root || ready === false || image === undefined || !backgroundImageId.value) return;
  const apply = () => initializeBrightness(() => image ? initialBrightness(root, image) : 30);
  if (!image || !pendingPalette(root)) return apply();
  // A sandbox can finish after the host. Never block the conversation on it.
  const timer = window.setTimeout(apply, 1200);
  root.addEventListener('reply-palette', apply, { once: true });
  cleanup(() => {
    clearTimeout(timer);
    root.removeEventListener('reply-palette', apply);
  });
}, { flush: 'post' });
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
function openSettings(section = '') { if (session.value?.detailLoaded === false) return; drawerInitial.value = section; settingsOpen.value = true; }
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
  <section v-if="opening && !opening.error" class="reading-layout conversation-surface conversation-opening">
    <ConversationLoadingSkeleton @back="returnToMessages" />
  </section>
  <section v-else-if="opening" class="reading-layout conversation-surface conversation-opening">
    <div class="conversation-gradient-background" aria-hidden="true" />
    <div class="conversation-edge-blend" aria-hidden="true" />
    <ConversationHeader :title="opening.name" :cover="opening.cover" :image-id="opening.imageId" :kind="opening.kind" status="未能开启" @back="returnToMessages" />
    <div class="reading-conversation empty-state">
      <div class="status-banner" role="alert"><p>{{ opening.error }}</p><button @click="navigate('discover')">看看其他</button></div>
    </div>
  </section>
  <div v-else-if="session" :key="entryKey" class="conversation-entry">
    <section ref="surface" id="xyuno-skin" :inert="loading" :aria-hidden="loading || undefined" data-xyuno-slot="skin" data-xyuno-style-owner :data-xyuno-work="workId" :data-theme="app.data.preferences.mode" :data-tone="backgroundImageId ? (appearance.brightness <= 58 ? 'dark' : backgroundTone) : app.data.preferences.mode" class="reading-layout conversation-surface" :style="appearanceStyle" :data-scene-mode="app.data.preferences.mode" data-scene-source="work" :class="{ 'has-scene-background': !!backgroundImageId }">
      <div class="conversation-gradient-background" aria-hidden="true" />
      <ConversationBackground :key="session.id" :image-id="backgroundImageId" full-window sample @sampled="sample = $event" @tone="backgroundTone = $event" />
      <div class="conversation-edge-blend" aria-hidden="true" />
      <ConversationHeader :title="sessionRemarks.title(session)" :story-title="session.roleSnapshot?.storyTitle" :cover="session.cover" :image-id="session.imageId" :role-id="session.contentId" :artwork="session.roleSnapshot?.artwork" :kind="session.kind" :muted="appearance.muted" :status="headerStatus"
        :detail-available="!!detailTarget" :settings-pending="session.detailLoaded === false" @detail="openContentDetail"
        @back="returnToMessages" @audio="toggleMute" @settings="openSettings()">
        <template #appearance><ConversationAppearanceControl v-if="session.detailLoaded !== false" :key="app.key + session.id" :model-value="appearance" :has-image="!!backgroundImageId" :image-id="backgroundImageId" :session-id="session.id" :author-background="!!authorBackgroundId" @update:model-value="updateAppearance" /></template>
      </ConversationHeader>
      <div class="reading-conversation">
        <ConversationPanel ref="panel" @switch-model="openSettings('model')" :session-id="session.id" :entry="app.route.entry || (app.route === reloadedConversation ? 'reload' : 'top')" background-in-parent />
      </div>
      <Transition name="conversation-drawer">
        <ConversationSettingsDrawer v-if="settingsOpen" :key="app.key + session.id" :session-id="session.id" :initial="drawerInitial" @close="settingsOpen = false" />
      </Transition>
    </section>
    <Transition name="entry-skeleton" type="transition">
      <ConversationLoadingSkeleton v-if="loading" @back="returnToMessages" />
    </Transition>
  </div>
  <section v-else class="empty-state glass">
    <Icon name="book" :size="40" /><h1>这段故事还没开始</h1><p>从一个角色或世界，开启新的会话。</p>
    <button class="button primary" @click="navigate('discover')">返回发现</button>
  </section>
</template>
<style scoped>
.conversation-entry { position: relative; isolation: isolate; }
.entry-skeleton-leave-active {transition:opacity 200ms ease-out,transform 200ms ease-out}
.entry-skeleton-leave-to {opacity:0;transform:scale(1.012)}
@media(prefers-reduced-motion:reduce){
  .entry-skeleton-leave-active {transition:opacity 140ms ease-out}
  .entry-skeleton-leave-to {transform:none}
}
.conversation-opening :deep(.reading-tools) { display: none; }
</style>
