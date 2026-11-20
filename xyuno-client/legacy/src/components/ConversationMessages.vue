<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Session, Message, Mask } from '../types';
import { dialogueTexts } from '../services/message-interaction';
import Artwork from './Artwork.vue';
import PlayerAvatar from './PlayerAvatar.vue';
import Prose from './Prose.vue';
import RolePresentationFrame from './RolePresentationFrame.vue';
import { limitInnerOs, parseInnerOs } from '../../shared/inner-os.mjs';
import { hasPresentation } from '../../shared/role-presentation.mjs';
import { normalizePureChat } from '../../shared/pure-chat.mjs';
import '../styles/conversation-host.css';
const props = withDefaults(
  defineProps<{
    messages: Message[];
    gapBeforeId?: string;
    role?: Session['roleSnapshot'];
    pureChat?: Session['chatOptions'];
    title: string;
    userName: string;
    player?: Mask;
    busy?: boolean;
    readonly?: boolean;
    selectedId?: string;
    innerOsOpen?: Set<string>;
    innerOsPending?: Set<string>;
    speech?: boolean;
    speechMessageId?: string;
    speechIndex?: number;
    speechState?: string;
  }>(),
  { innerOsOpen: () => new Set<string>(), innerOsPending: () => new Set<string>() },
);
const emit = defineEmits<{
  menu: [message: Message];
  resized: [];
  reading: [];
  'toggle-os': [id: string];
  speak: [message: Message, index: number];
}>();
function activate(event: Event, message: Message) {
  if (props.readonly || props.busy || (event.target as Element)?.closest('button,a,input,textarea,select,summary,audio,video,[role="toolbar"],.xyuno-os-panel') || window.getSelection()?.toString()) return;
  emit('menu', message);
}
const roleDisplay = computed(() => props.role);
// Older conversation snapshots may contain only { enabled: true }. Normalize
// at the rendering boundary so the enabled mode still starts with all slots on.
const pureChatMode = computed(() => normalizePureChat(props.pureChat));
const pureChatPresentation = computed(() => {
  if (!pureChatMode.value.enabled) return roleDisplay.value?.presentation;
  const presentation = roleDisplay.value?.presentation;
  if (!presentation) return undefined;
  // Pure chat is a reversible reply layout. Keep the authored state-bar
  // sources, runtime metadata and stylesheet so existing before/after cards
  // do not turn into unstyled raw HTML. The opening showcase is rendered by
  // its own frame below; generated replies never receive that showcase.
  return { ...presentation, before: presentation.before || '', after: presentation.after || '', showcase: '' };
});
const decoratedReplies = computed(() => pureChatMode.value.enabled || hasPresentation(roleDisplay.value?.presentation));
const arriving = ref(new Set<string>());
// Initial history and prepended older messages never replay entrance effects.
watch(() => props.messages.map(({ id, role, requestId }) => ({ id, role, requestId })), (messages, previous) => {
  const ids = messages.map(message => message.id);
  // A persisted turn replaces the optimistic user's temporary ID as well.
  const anchor = previous?.slice().reverse().find(message => ids.includes(message.id));
  const tail = anchor ? ids.indexOf(anchor.id) : -1;
  arriving.value = new Set([...arriving.value].filter(id => ids.includes(id)));
  if (!previous?.length || props.readonly) return;
  for (const [index, message] of messages.entries()) {
    const completesPending = message.requestId && previous.some(old => old.role === 'user' && old.requestId === message.requestId);
    if (message.role === 'assistant' && !previous.some(old => old.id === message.id) && ((tail >= 0 && index > tail) || completesPending))
      arriving.value.add(message.id);
  }
});
const displayText = (text: string, role = 'assistant') =>
  role === 'assistant'
    ? parseInnerOs(text, !!roleDisplay.value && roleDisplay.value.innerOs !== false).text
    : text;
function playerFor(message: Message) {
  const snapshot = message.stateSnapshot?.persona as { name?: string; avatar_asset_id?: string } | undefined;
  return snapshot ? { name: snapshot.name || props.userName, imageId: snapshot.avatar_asset_id || undefined }
    : { name: props.player?.name || props.userName, imageId: props.player?.avatarImageId };
}
function isOpeningMessage(message: Message) {
  return message.role === 'assistant' &&
    (message.seq === 1 || (!message.seq && !message.requestId && message === props.messages[0]));
}
function presentationFor(message: Message) {
  return pureChatMode.value.enabled && isOpeningMessage(message)
    ? roleDisplay.value?.presentation
    : pureChatPresentation.value;
}
function pureChatFor(message: Message) {
  // The opening keeps its authored showcase and expanded state-bar geometry,
  // but still uses the pure-chat avatar treatment for its dialogue line.
  return pureChatMode.value;
}
function showBefore(message: Message) {
  const mode = pureChatMode.value;
  if (!mode?.enabled) return true;
  if (!mode.beforeStatus) return false;
  if (isOpeningMessage(message)) return true;
  const current = message.stateSnapshot?.variables || {};
  const index = props.messages.findIndex(item => item.id === message.id);
  const previous = [...props.messages.slice(0, index)].reverse().find(item => item.role === 'assistant');
  const prior = previous?.stateSnapshot?.variables || {};
  const keys = new Set([...Object.keys(current), ...Object.keys(prior)]);
  // Gameplay variables may be strings or booleans as well as numbers. Any
  // changed declared value should make the before-state bar visible.
  return [...keys].some(key => current[key] !== prior[key]);
}
function innerOsFor(message: Message) {
  if (isOpeningMessage(message)) return '';
  if (!roleDisplay.value || roleDisplay.value.innerOs === false) return '';
  return limitInnerOs(
    message.innerOs ||
    (typeof message.stateSnapshot?.inner_os === 'string'
      ? message.stateSnapshot.inner_os
      : parseInnerOs(message.text, true).innerOs)
  );
}
// Keep the existing inline controls for dialogue. Narration-only replies need
// a host control as there is no dialogue node on which to mount one.
const inlineOs = computed(() => new Set(props.messages.filter(m => innerOsFor(m) &&
  dialogueTexts(displayText(m.text), roleDisplay.value?.characterName || roleDisplay.value?.name, true, false).length
).map(m => m.id)));
</script>
<template>
  <div
    v-if="roleDisplay?.presentation?.showcase"
    class="message role-showcase-card"
  >
    <RolePresentationFrame
      :presentation="roleDisplay.presentation"
      :cover-asset-id="roleDisplay.imageId"
      :avatar-asset-id="roleDisplay.artwork?.avatar?.imageId || roleDisplay.imageId"
      :player-avatar-id="player?.avatarImageId"
      :variables="roleDisplay.variables"
      :character="roleDisplay.characterName || roleDisplay.name"
      :before="false"
      :after="false"
      title="角色固定展示"
      @resized="emit('resized')"
      @reading="emit('reading')"
    />
  </div>
  <template v-for="m in messages" :key="m.id">
  <slot v-if="m.id === gapBeforeId" name="history-gap" />
  <article
    class="message"
    :class="m.role"
    :data-xyuno-role="m.role"
    :data-message-id="m.id"
    :tabindex="readonly ? undefined : 0"
    :aria-label="readonly ? undefined : '对话消息，按回车显示操作'"
    @click="activate($event, m)"
    @keydown.enter.self.prevent="!readonly && !busy && emit('menu', m)"
    @keydown.space.self.prevent="!readonly && !busy && emit('menu', m)"
  >
    <span v-if="m.role === 'user'" class="message-player-avatar"><PlayerAvatar :name="playerFor(m).name" :image-id="playerFor(m).imageId" /></span>
    <div class="message-meta">
      <span>{{
        m.role === 'user' ? playerFor(m).name : roleDisplay?.characterName || title
      }}</span
      >
    </div>
    <RolePresentationFrame
      v-if="roleDisplay && m.role === 'assistant' && (decoratedReplies || roleDisplay.presentation?.runtime === 'isolated' && isOpeningMessage(m) && /<[a-z]/i.test(m.text))"
      :presentation="presentationFor(m)"
      :cover-asset-id="roleDisplay.imageId"
      :avatar-asset-id="roleDisplay.artwork?.avatar?.imageId || roleDisplay.imageId"
      :player-avatar-id="playerFor(m).imageId"
      :variables="roleDisplay.variables"
      :character="roleDisplay.characterName || roleDisplay.name"
      :values="m.stateSnapshot?.variables || {}"
      :text="displayText(m.text, m.role)"
      :opening="isOpeningMessage(m)"
      :before="showBefore(m)"
      :after="!pureChatMode.enabled || pureChatMode.afterStatus"
      :pure-chat="pureChatFor(m)"
      :reveal="arriving.has(m.id)"
      message-role="assistant"
      :inner-os="inlineOs.has(m.id)"
      :inner-os-text="innerOsFor(m)"
      :inner-os-open="innerOsOpen.has(m.id)"
      :speech="speech && !readonly"
      :speech-index="speechMessageId === m.id ? speechIndex : -1"
      :speech-state="speechMessageId === m.id || speechState === 'loading' ? speechState : ''"
      @speak="emit('speak', m, $event)"
      :interactive="!readonly && !busy"
      :showcase="false"
      title="角色回复与状态"
      @resized="emit('resized')"
      @reading="emit('reading')"
      @activate="emit('menu', m)"
      @toggle-os="emit('toggle-os', m.id)"
    />
    <Prose
      v-else
      :text="displayText(m.text, m.role)"
      :opening="isOpeningMessage(m)"
      :avatar="m.role === 'assistant' && roleDisplay ? { imageId: roleDisplay.artwork?.avatar?.imageId || roleDisplay.imageId, crop: roleDisplay.artwork?.avatar?.crop } : undefined"
      :force-avatar="m.role === 'assistant' && pureChatMode.enabled"
      :semantic="m.role !== 'user'"
      :reveal="m.role === 'assistant' && arriving.has(m.id)"
      :inner-os="inlineOs.has(m.id)"
      :inner-os-text="m.role === 'assistant' ? innerOsFor(m) : ''"
      :inner-os-open="innerOsOpen.has(m.id)"
      :speech="speech && !readonly && m.role === 'assistant'"
      :speech-index="speechMessageId === m.id ? speechIndex : -1"
      :speech-state="speechMessageId === m.id || speechState === 'loading' ? speechState : ''"
      @speak="emit('speak', m, $event)"
      :speaker="roleDisplay?.characterName || roleDisplay?.name"
      @toggle-os="emit('toggle-os', m.id)"
    />
    <div v-if="!inlineOs.has(m.id) && innerOsFor(m)" class="message-os-fallback xyuno-prose">
      <div class="message-os-bubble" :class="{ 'is-open': innerOsOpen.has(m.id) }">
        <span v-show="innerOsOpen.has(m.id)" class="message-os-avatar" aria-hidden="true"><Artwork :image-id="roleDisplay?.artwork?.avatar?.imageId || roleDisplay?.imageId" :crop="roleDisplay?.artwork?.avatar?.crop" :aspect="1" :name="roleDisplay?.characterName || title" /></span>
        <span class="xyuno-sentence-controls xyuno-os-area"><button type="button" class="xyuno-os-toggle" :aria-expanded="innerOsOpen.has(m.id)" :aria-label="innerOsOpen.has(m.id) ? '收起内心 OS' : '展开内心 OS'" @click.stop="emit('toggle-os', m.id)"><span class="xyuno-os-dot" /></button></span>
        <span v-show="innerOsOpen.has(m.id)" class="xyuno-os-panel" role="note" aria-label="内心 OS">{{ innerOsFor(m) }}</span>
      </div>
    </div>
    <slot v-if="selectedId === m.id" name="actions" :message="m" />
  </article>
  </template>
</template>

<style scoped>
/* A narration-only turn has no spoken line to attach to. Keep its thought in
   a compact avatar bubble, never relabel narration as dialogue. */
.message-os-fallback { margin: 8px 0; }
.message-os-bubble { position: relative; display: table; margin-left: 44px; max-width: calc(100% - 44px); padding: 0; }
.message-os-bubble.is-open { padding: 8px 13px; border: 1px solid var(--line); border-radius: var(--r-btn); background: var(--surface); backdrop-filter: blur(12px); }
.message-os-avatar { position: absolute; left: -44px; top: 0; width: 36px; height: 36px; border-radius: 50%; overflow: hidden; }
.message-os-avatar :deep(.artwork) { width: 100%; height: 100%; }
</style>
