<script setup lang="ts">
import { computed, onBeforeUnmount, provide, ref, watch } from 'vue';
import type { Message, RoleCard } from '../../../contracts/types';
import { app, businessClient } from '../store';
import { splitOpeningLayout } from '../../../contracts/runtime/status-bar-rules.mjs';
import { presentationInitialValues } from '../../../contracts/runtime/role-presentation.mjs';
import { isMultiCharacterCard } from '../../../contracts/runtime/character-contract.mjs';
import ConversationHeader from './ConversationHeader.vue';
import StatusFieldPreview from './StatusFieldPreview.vue';
import ConversationAppearanceControl from './ConversationAppearanceControl.vue';
import { useConversationAppearance, conversationAppearanceKey } from '../services/conversation-appearance';
import ConversationMessages from './ConversationMessages.vue';
import ConversationNavigation from './ConversationNavigation.vue';
import ConversationMusicPlayer from './ConversationMusicPlayer.vue';
import ConversationIsland from './ConversationIsland.vue';
import ConversationSessionWidget from './ConversationSessionWidget.vue';
import { useConversationPlayer } from '../services/conversation-player';
import { useFloatingComposer } from '../services/floating-composer';
import ConversationAuthorNote from './ConversationAuthorNote.vue';
import Icon from './Icon.vue';
import ConversationComposerBar from './ConversationComposerBar.vue';
import ConversationBackground from './ConversationBackground.vue';
import { xyunoContextKey } from '../services/xyuno-context';
import { attachAuthorStyle } from '../services/author-style';
import '../styles/xyuno-author.css';
import '../styles/conversation-composer.css';
import '../styles/conversation-surface.css';
const props = withDefaults(defineProps<{
  role: RoleCard;
  variables?: RoleCard['variables'];
  // The editor preview is an isolated card sandbox. Keep this opt-in so
  // embedded/feed previews retain their conservative external-resource policy.
  allowExternalResources?: boolean;
}>(), {
  allowExternalResources: false,
});
const skinId = 'preview-' + Math.random().toString(36).slice(2);
const workId = computed(() => props.role.id || skinId);
const widgetScope = computed(() => (businessClient()?.account?.account_id || 'local') + ':preview:' + workId.value);
provide(xyunoContextKey, computed(() => ({
  workId: workId.value,
  formal: false,
  externalResources: props.allowExternalResources === true,
})));
const frame = ref<HTMLIFrameElement>(),
  target = ref<HTMLElement>();
const osOpen = ref(new Set<string>());
const history = ref<HTMLElement>();
const { floatingDock, dockClearance } = useFloatingComposer();
const backgroundTone = ref<'light' | 'dark'>('dark');
const { appearance, update: updateAppearance, style: appearanceStyle } = useConversationAppearance(() => [app.key, '', 'preview:' + props.role.id]);
provide(conversationAppearanceKey, appearance);
const snapshot = computed(() => ({
  ...splitOpeningLayout(props.role),
  hasOpeningText: !!props.role.opening?.trim(),
  multiCharacter: isMultiCharacterCard(props.role),
  variables: props.variables ?? props.role.variables,
}));
const { role: messageRole, island, player: playerSource, widgets, navigation, deferShowcase, settled } =
  useConversationPlayer(() => snapshot.value, () => true, () => widgetScope.value);
// Preview messages belong to this editor component only.
const messages = computed<Message[]>(() => {
  const rows: Message[] = [];
  if (props.role.opening.trim()) rows.push({
    id: 'preview-opening', role: 'assistant', text: snapshot.value.opening, at: '',
    stateSnapshot: { variables: presentationInitialValues(snapshot.value.variables) },
  });
  rows.push({ id: 'preview-user', role: 'user', text: '（这里可以输入你的回复）', at: '' });
  return rows;
});
function toggleOs(id: string) {
  const next = new Set(osOpen.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  osOpen.value = next;
}
function theme() {
  const root = frame.value?.contentDocument?.documentElement;
  if (!root) return;
  root.dataset.theme = app.data.preferences.mode;
  // Copy the actual product tokens, including custom hue, font size and glass.
  const computedStyle = getComputedStyle(document.documentElement);
  for (const name of computedStyle)
    if (name.startsWith('--'))
      root.style.setProperty(name, computedStyle.getPropertyValue(name));
}
let observer: MutationObserver | undefined,
  styleObserver: MutationObserver | undefined;
function loaded() {
  const doc = frame.value?.contentDocument;
  if (!doc) return;
  // A trusted viewport contains Vue components, never user srcdoc directly.
  // Nested author frames supply their own opaque allow-scripts sandbox.
  // mobile media queries evaluate against its width, not the desktop editor.
  const copies = new Map<Element, Element>();
  const copyStyles = () => {
    for (const node of document.querySelectorAll(
      'style, link[rel="stylesheet"]',
    )) {
      if ((node as HTMLElement).dataset.xyunoWork) continue;
      if (copies.has(node)) continue;
      const clone = node.cloneNode(true) as HTMLElement;
      if (clone instanceof HTMLLinkElement)
        clone.href = (node as HTMLLinkElement).href;
      doc.head.append(clone);
      copies.set(node, clone);
    }
  };
  copyStyles();
  styleObserver?.disconnect();
  styleObserver = new MutationObserver(copyStyles);
  styleObserver.observe(document.head, { childList: true });
  target.value = doc.getElementById('conversation-preview-root')!;
  theme();
  observer?.disconnect();
  observer = new MutationObserver(theme);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style', 'data-theme'],
  });
}
watch(() => app.data.preferences, theme, { deep: true, flush: 'post' });
watch(() => [target.value, workId.value, props.role.presentation?.css] as const, ([element, id, css], _, cleanup) => {
  if (element) cleanup(attachAuthorStyle(element.ownerDocument, id, css || ''));
}, { flush: 'post' });
watch(
  () => [props.role.id, app.key],
  () => {
    osOpen.value = new Set();
  },
);
onBeforeUnmount(() => {
  observer?.disconnect();
  styleObserver?.disconnect();
});
// Run the sender in this trusted viewport's realm. Vue callbacks still run in
// the outer app after Teleport; sending there would fail the author's strict
// event.source === parent check. No author code runs in this viewport.
// Teleported elements retain the outer realm's prototype; check ownership,
// not instanceof against the viewport's HTMLIFrameElement constructor.
const source = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<script>window.__xyunoPostToFrame = (frame, message) => {
  if (frame?.tagName === 'IFRAME' && frame.ownerDocument === document && frame.isConnected)
    frame.contentWindow?.postMessage(message, '*');
};<\/script></head><body><div id="conversation-preview-root"></div></body></html>`;
</script>
<template>
  <div class="conversation-preview">
    <StatusFieldPreview :role="role" :variables="snapshot.variables" />
    <iframe
      ref="frame"
      title="会话沙盒预览"
      allow="clipboard-write; clipboard-read 'none'"
      :srcdoc="source"
      @load="loaded"
    />
    <Teleport v-if="target" :to="target">
      <section data-xyuno-slot="skin" data-xyuno-style-owner :data-xyuno-work="workId" :data-theme="app.data.preferences.mode" :data-tone="role.backgroundImageId ? (appearance.brightness <= 58 ? 'dark' : backgroundTone) : app.data.preferences.mode" class="preview-reading reading-layout conversation-surface" :style="appearanceStyle" :data-scene-mode="app.data.preferences.mode" data-scene-source="work" :class="{ 'has-scene-background': !!role.backgroundImageId }">
        <div class="conversation-gradient-background" aria-hidden="true" />
        <ConversationBackground :image-id="role.backgroundImageId" full-window @tone="backgroundTone = $event" />
        <div class="conversation-edge-blend" aria-hidden="true" />
        <ConversationHeader
          :title="role.name || '未命名角色'"
          :cover="role.cover"
          :image-id="role.imageId"
          :role-id="role.id" :artwork="role.artwork"
          status="预览"
          readonly
        ><template #appearance><ConversationAppearanceControl :model-value="appearance" :has-image="!!role.backgroundImageId" :image-id="role.backgroundImageId" @update:model-value="updateAppearance" /></template></ConversationHeader>
        <div class="reading-conversation">
          <section
            class="conversation-panel composer-panel"
            :class="{ 'has-story-background': !!role.backgroundImageId }"
          >
            <template v-if="allowExternalResources">
              <ConversationIsland v-if="island" :key="widgetScope" :presentation="island" />
              <ConversationSessionWidget v-for="widget in widgets" :key="workId + ':' + widget.kind"
                :scope="widgetScope" :widget="widget" @settled="settled(widget.kind)" />
            </template>
            <ConversationMusicPlayer v-if="playerSource" :key="workId + ':legacy'" :source="playerSource" :css="snapshot.presentation?.css" :clearance="dockClearance" />
            <ConversationNavigation v-if="navigation" :key="workId" :history="history" :messages="messages" />
            <div ref="history" class="conversation-history" :style="{ paddingBottom: dockClearance + 'px' }" role="log" aria-label="对话记录">
              <div class="conversation-entries" data-xyuno-slot="list">
                <div class="conversation-ai-disclosure"><Icon name="sparkles" :size="13" /><span>该内容由 AI 生成</span></div>
                <ConversationAuthorNote :text="snapshot.authorNote" />
                <ConversationMessages
                  :defer-showcase="allowExternalResources && deferShowcase"
                  :collapsible-showcase="allowExternalResources && widgets.length > 0"
                  :messages="messages"
                  :role="messageRole"
                  :title="role.name || '未命名角色'"
                  :user-name="role.player?.name || app.data.profile?.name || '你'"
                  :inner-os-open="osOpen"
                  readonly
                  @toggle-os="toggleOs"
                />
                <p v-if="!role.opening.trim()" class="muted">
                  还没有开场白，请在「开场白」中填写后预览。
                </p>
              </div>
            </div>
            <div ref="floatingDock" class="conversation-dock" data-xyuno-slot="composer">
              <ConversationComposerBar
                model-value=""
                quick-input
                readonly
              />
            </div>
          </section>
        </div>
      </section>
    </Teleport>
  </div>
</template>
<style scoped>
.conversation-preview {
  width: 100%;
  min-width: 0;
}
iframe {
  display: block;
  width: 100%;
  height: 80dvh;
  border: 1px solid var(--line);
  border-radius: 23px;
  background: var(--paper);
}
.preview-reading.reading-layout {
  height: 100dvh;
  min-height: 0;
  padding: 0;
}
.preview-reading .reading-conversation {
  flex: 1;
  min-height: 0;
}
.preview-reading :deep(button:disabled),
.preview-reading :deep(textarea:disabled) {
  opacity: 1;
  cursor: default;
}
</style>
