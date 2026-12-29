<script setup lang="ts">
import { computed, onBeforeUnmount, provide, ref, watch } from 'vue';
import { app, businessClient, sessionFor } from '../../../../packages/web-shared/src/store';
import { useConversationAppearance, conversationAppearanceKey } from '../../../../packages/web-shared/src/services/conversation-appearance';
import ConversationPanel from './ConversationPanel.vue';
import { xyunoContextKey } from '../../../../packages/web-shared/src/services/xyuno-context';
import '../../../../packages/web-shared/src/styles/xyuno-author.css';
import ConversationBackground from '../../../../packages/web-shared/src/components/ConversationBackground.vue';
import '../../../../packages/web-shared/src/styles/conversation-surface.css';
import { muteConversationAudio } from '../media';
const props = defineProps<{ sessionId: string; visible: boolean }>();
const panel = ref<InstanceType<typeof ConversationPanel>>();
const session = computed(() => sessionFor(props.sessionId));
const backgroundImageId = computed(() => session.value?.roleSnapshot?.backgroundImageId ||
  (!app.businessMode ? app.data.roles.find(role => role.id === session.value?.contentId)?.backgroundImageId : undefined));
const skinId = 'feed-' + Math.random().toString(36).slice(2);
const workId = computed(() => session.value?.contentId || skinId);
provide(xyunoContextKey, computed(() => ({ workId: workId.value, formal: false, externalResources: false })));
const { appearance, style } = useConversationAppearance(() => [app.key, String(businessClient()?.account?.account_id || ''), props.sessionId]);
provide(conversationAppearanceKey, appearance);
watch(() => [props.visible, props.sessionId, appearance.value.muted], () => {
  if (props.visible) muteConversationAudio(appearance.value.muted ? props.sessionId : '');
}, { immediate: true });
onBeforeUnmount(() => { if (props.visible) muteConversationAudio(''); });
defineExpose({ openInspiration: () => panel.value?.openInspiration() });
</script>
<template>
  <div data-xyuno-slot="skin" :data-xyuno-work="workId" :data-theme="app.data.preferences.mode" class="feed-conversation conversation-surface" :class="{ 'has-scene-background': !!backgroundImageId && appearance.showImage }" :style="style" :data-scene-mode="app.data.preferences.mode">
    <div class="conversation-gradient-background" aria-hidden="true" />
    <ConversationBackground :image-id="appearance.showImage ? backgroundImageId : undefined" full-window />
    <ConversationPanel ref="panel" :session-id="sessionId" :visible="visible" embedded background-in-parent><template #composer-leading><slot name="composer-leading" /></template></ConversationPanel>
  </div>
</template>
<style scoped>
.feed-conversation { height: 100%; min-height: 0; position: relative; isolation: isolate; border-radius: inherit; display: flex; flex-direction: column; }
.feed-conversation > :deep(.conversation-panel) { flex: 1; min-height: 0; }
</style>
