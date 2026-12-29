<script setup lang="ts">
import { tracingReply } from '../services/reply-timing';
import { computed, inject, ref, watch, type ComputedRef } from 'vue';
import { ChevronDown, ChevronRight } from '@lucide/vue';
import type { Session, Message, Mask } from '../../../contracts/types';
import { dialogueTexts } from '../services/message-interaction';
import PlayerAvatar from './PlayerAvatar.vue';
import Prose from './Prose.vue';
import RolePresentationFrame from './RolePresentationFrame.vue';
import { parseInnerOs } from '../../../contracts/runtime/inner-os.mjs';
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import { app, bufferedFreeMessageId, livePanel } from '../store';
import { hasPresentation, presentationInitialValues } from '../../../contracts/runtime/role-presentation.mjs';
import { normalizePureChat, normalizePureChatReply } from '../../../contracts/runtime/pure-chat.mjs';
import { avatarFrame } from '../../../contracts/runtime/display-compat.mjs';
import { presentationImageUrl } from '../../../contracts/runtime/presentation-runtime.mjs';
import { xyunoContextKey } from '../services/xyuno-context';
import '../styles/conversation-host.css';
const props = withDefaults(
  defineProps<{
    messages: Message[];
    sessionId?: string;
    visible?: boolean;
    liveId?: string;
    gapBeforeId?: string;
    deferShowcase?: boolean;
    collapsibleShowcase?: boolean;
    role?: Session['roleSnapshot'];
    pureChat?: Session['chatOptions'];
    innerOsEnabled?: boolean;
    title: string;
    userName: string;
    player?: Mask;
    busy?: boolean;
    readonly?: boolean;
    selectedId?: string;
    editingId?: string;
    innerOsOpen?: Set<string>;
    innerOsPending?: Set<string>;
    speech?: boolean | 'all';
    speechMessageId?: string;
    speechIndex?: number;
    speechState?: string;
  }>(),
  { innerOsOpen: () => new Set<string>(), innerOsPending: () => new Set<string>(), innerOsEnabled: true },
);
const emit = defineEmits<{
  readable: [message:Message, sessionId?:string];
  menu: [message: Message];
  resized: [reason?: 'after-toggle' | 'layout', messageId?: string];
  reading: [];
  'toggle-os': [id: string];
  speak: [message: Message, index: number];
}>();
function resolveMessageValues(message: Message, playerName: string, preview?: { fraction: number }) {
  const snapshot = message.stateSnapshot;
  let variables = snapshot?.variables;
  if (preview && variables) {
    const index = props.messages.findIndex(m => m.id === message.id);
    const previous = props.messages.slice(0, index).reverse().find(m => m.role === 'assistant');
    const entries = Object.entries(variables);
    variables = { ...presentationInitialValues(props.role?.variables), ...previous?.stateSnapshot?.variables,
      ...Object.fromEntries(entries.slice(0, Math.ceil(entries.length * preview.fraction))) };
  }
  const values: Record<string, unknown> = { user: playerName, ...variables };
  // Older message snapshots stored overflow chapters separately from the bound list.
  const archive = snapshot?.cardMemoryArchive as {key?: string; chapters?: unknown[]} | undefined;
  if (archive?.key && Array.isArray(archive.chapters) && Array.isArray(values[archive.key]))
    values[archive.key] = [...archive.chapters, ...(values[archive.key] as unknown[])];
  return values;
}
function activate(event: Event, message: Message) {
  if (props.readonly || props.busy || (event.target as Element)?.closest('button,a,input,textarea,select,summary,audio,video,[role="toolbar"],.xyuno-os-panel') || window.getSelection()?.toString()) return;
  emit('menu', message);
}
const roleDisplay = computed(() => props.role);
const showcaseOpen = ref(true);
watch(() => props.role?.presentation?.showcase, () => { showcaseOpen.value = true; });
const xyunoContext = inject(xyunoContextKey, undefined);
const showcaseContainer = ref<HTMLElement>();
const reserved = ref(0);
const showcaseReady = ref(false);
function reservationKey() {
  return props.sessionId ? 'session:'+props.sessionId+':'+(xyunoContext?.value.workId || '')+':'+window.innerWidth : '';
}
watch(() => [props.sessionId,xyunoContext?.value.workId], () => {
  showcaseReady.value = false;
  try { reserved.value=Number(sessionStorage.getItem(reservationKey())) || 0; } catch {reserved.value=0;}
}, {immediate:true});
function measureShowcase() {
  requestAnimationFrame(()=>{
    const frame=showcaseContainer.value?.querySelector<HTMLIFrameElement>('iframe[data-presentation-ready="true"]');
    if (!frame) return;
    showcaseReady.value = true;
    const height=frame.offsetHeight;
    if (height>=32 && height<=12000) {
      try {const key=reservationKey(); if(key) sessionStorage.setItem(key,String(height));} catch { /* optional cache */ }
    }
  });
  emit('resized');
}
const playerFrame = computed(() => {
  const frame = avatarFrame(roleDisplay.value?.presentation?.css, 'user');
  const src = frame && presentationImageUrl(frame.src, xyunoContext?.value.externalResources === true);
  if (!frame || !src) return null;
  // No author markup/CSS or script in the host. Only the validated decorative
  // image loads in this non-interactive opaque frame, never page credentials.
  const escaped = src.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');
  return { style: { top:frame.top+'px', left:frame.left+'px', width:frame.size+'px', height:frame.size+'px' },
    doc: `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https:; style-src 'unsafe-inline'; base-uri 'none'"><style>body{margin:0}img{display:block;width:100vw;height:100vh;object-fit:contain}</style><img alt="" referrerpolicy="no-referrer" src="${escaped}">` };
});
const decoratedReplies = computed(() => hasPresentation(roleDisplay.value?.presentation));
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
    if (message.role === 'assistant' && message.id !== props.liveId && message.id !== bufferedFreeMessageId.value &&
        !previous.some(old => old.id === message.id || (message.requestId && old.requestId === message.requestId && old.role === 'assistant')) && ((tail >= 0 && index > tail) || completesPending))
      arriving.value.add(message.id);
  }
});
function resolveDisplayText(message: Message) {
  const text = message.role === 'assistant'
    ? parseInnerOs(message.text, props.innerOsEnabled !== false && !!roleDisplay.value && roleDisplay.value.innerOs !== false).text
    : message.text;
  if (message.role !== 'assistant') return text;
  const mode = normalizePureChat(message.stateSnapshot?.dialogueMode);
  return mode.enabled ? normalizePureChatReply(text, mode) : text;
}
const freePreview = ref<{ id: string; text: string; fraction: number }>();
const freeCharactersPerSecond = 50;
// Keep complete markup and reveal only at text boundaries. Both the preview
// and the saved message then go through the same card renderer.
function visibleOffsets(source: string) {
  const positions: number[] = [];
  const nodes: DefaultTreeAdapterTypes.ChildNode[] = [...parseFragment(source, { sourceCodeLocationInfo: true }).childNodes].reverse();
  while (nodes.length) {
    const node = nodes.pop()!;
    if (node.nodeName === '#text' && node.sourceCodeLocation) {
      const { startOffset, endOffset } = node.sourceCodeLocation;
      const segment = source.slice(startOffset, endOffset);
      for (const token of segment.matchAll(/&(?:#\d+|#x[\da-f]+|[a-z][\da-z]*);|[\s\S]/giu))
        positions.push(startOffset + token.index! + token[0].length);
    } else if ('childNodes' in node && !['style','script','aside','os','state'].includes(node.nodeName)) {
      nodes.push(...[...node.childNodes].reverse());
    }
  }
  return positions;
}
watch([() => props.messages.at(-1)?.id, () => props.visible, () => app.key], (_, previous, cleanup) => {
  const message = props.messages.at(-1);
  if (props.visible !== true || props.readonly || !message || message.role !== 'assistant' ||
      message.id !== bufferedFreeMessageId.value || previous?.[0] === message.id ||
      document.hidden || app.data.preferences.reducedMotion || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const source = displayText(message).split(/<state\b/i, 1)[0];
  const offsets = visibleOffsets(source);
  if (offsets.length < 2) return;
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout>;
  const draw = () => {
    const count = 1 + Math.floor((performance.now() - started) * freeCharactersPerSecond / 1000);
    if (count >= offsets.length || document.hidden) { freePreview.value = undefined; return; }
    freePreview.value = {id:message.id, text:source.slice(0, offsets[count - 1]), fraction:count / offsets.length};
    timer = setTimeout(draw, 50);
  };
  draw();
  cleanup(() => { clearTimeout(timer); freePreview.value = undefined; });
});
function isLive(message: Message) {
  return message.id === props.liveId || message.id === freePreview.value?.id;
}
function renderedText(message: Message) {
  return freePreview.value?.id === message.id ? freePreview.value.text : displayText(message);
}
// Older assistant snapshots kept the turn's persona only on the paired user message.
const turnPersonas = computed(() => new Map(props.messages.filter(m => m.role === 'user' && m.requestId)
  .map(m => [m.requestId, m.stateSnapshot?.persona])));
function playerFor(message: Message) {
  const snapshot = (message.stateSnapshot?.persona || (message.role === 'assistant' && turnPersonas.value.get(message.requestId))) as { name?: string; avatar_asset_id?: string } | undefined;
  return snapshot ? { name: snapshot.name || props.userName, imageId: snapshot.avatar_asset_id || undefined }
    : { name: props.player?.name || props.userName, imageId: props.player?.avatarImageId };
}
const firstMessage = computed(() => props.messages[0]);
function isOpeningMessage(message: Message) {
  return message.role === 'assistant' &&
    (message.seq === 1 || (!message.seq && !message.requestId && message === firstMessage.value));
}
// Keep reactive dependencies per message. Replacing a snapshot or changing
// the bound values still invalidates its own presentation.
const presentationInputs = new WeakMap<Message, {
  values: ComputedRef<ReturnType<typeof resolveMessageValues>>;
  mode: ComputedRef<ReturnType<typeof normalizePureChat>>;
  text: ComputedRef<string>;
  innerOs: ComputedRef<string>;
  showInnerOs: ComputedRef<boolean>;
}>();
function inputsFor(message: Message) {
  let inputs = presentationInputs.get(message);
  if (!inputs) {
    const playerName = computed(() => playerFor(message).name);
    const preview = computed(() => freePreview.value?.id === message.id ? freePreview.value : undefined);
    const text = computed(() => resolveDisplayText(message));
    const innerOs = computed(() => innerOsFor(message));
    const mode = computed(() => normalizePureChat(message.stateSnapshot?.dialogueMode));
    inputs = {
      values: computed(() => resolveMessageValues(message, playerName.value, preview.value)),
      mode,
      text,
      innerOs,
      showInnerOs: computed(() => !!innerOs.value &&
        dialogueTexts(text.value, roleDisplay.value?.characterName || roleDisplay.value?.name,
          true, false, mode.value.enabled, roleDisplay.value?.multiCharacter).length > 0),
    };
    presentationInputs.set(message, inputs);
  }
  return inputs;
}
function pureChatFor(message: Message) {
  return inputsFor(message).mode.value;
}
function innerOsFor(message: Message) {
  if (message.role !== 'assistant' || isOpeningMessage(message)) return '';
  if (!roleDisplay.value || roleDisplay.value.innerOs === false || props.innerOsEnabled === false) return '';
  return message.innerOs ||
    (typeof message.stateSnapshot?.inner_os === 'string'
      ? message.stateSnapshot.inner_os
      : parseInnerOs(message.text, true).innerOs);
}
function displayText(message: Message) {
  return inputsFor(message).text.value;
}
</script>
<template>
  <div
    v-if="roleDisplay?.presentation?.showcase"
    class="message role-showcase-card"
    ref="showcaseContainer"
  >
    <button v-if="collapsibleShowcase" type="button" class="showcase-toggle"
      :class="{ 'awaiting-layout': deferShowcase || !showcaseReady }" :disabled="deferShowcase || !showcaseReady"
      :aria-expanded="showcaseOpen" :aria-label="showcaseOpen ? '收起开场卡' : '展开开场卡'"
      :title="showcaseOpen ? '收起开场卡' : '展开开场卡'" @click="showcaseOpen = !showcaseOpen">
      <component :is="showcaseOpen ? ChevronDown : ChevronRight" :size="18" aria-hidden="true" />开场卡
    </button>
    <div v-if="!collapsibleShowcase || showcaseOpen" class="showcase-slot"
      :style="{height:showcaseReady?'auto':reserved ? reserved+'px' : 'min(72dvh,720px)'}">
    <div v-if="deferShowcase" aria-busy="true" data-presentation-ready="false"></div>
    <RolePresentationFrame
      v-else
      :presentation="roleDisplay.presentation"
      :cover-asset-id="roleDisplay.imageId"
      :avatar-asset-id="roleDisplay.artwork?.avatar?.imageId || roleDisplay.imageId"
      :player-avatar-id="player?.avatarImageId"
      :variables="roleDisplay.variables"
      :character="roleDisplay.characterName || roleDisplay.name"
      :before="false"
      :after="false"
      title="角色固定展示"
      @settled="measureShowcase"
      @resized="measureShowcase"
      @reading="emit('reading')"
    />
    </div>
  </div>
  <RolePresentationFrame
    v-if="roleDisplay?.presentation?.bodyCode && roleDisplay.hasOpeningText === false"
    :presentation="roleDisplay.presentation" :variables="roleDisplay.variables"
    :character="roleDisplay.characterName || roleDisplay.name"
    :showcase="false" :before="false" :after="false" opening message-role="assistant"
    title="开场正文展示" @resized="emit('resized')" @reading="emit('reading')"
  />
  <template v-for="m in messages" :key="m.requestId && m.role === 'assistant' ? 'reply:' + m.requestId : m.id">
  <slot v-if="m.id === gapBeforeId" name="history-gap" />
  <article
    class="message"
    :class="[m.role, { 'editing-player': editingId === m.id, pending: m.id === liveId }]"
    :data-free-playout="freePreview?.id === m.id ? '' : undefined"
    :data-xyuno-role="m.role"
    :data-message-id="m.id"
    :tabindex="readonly || m.id === liveId ? undefined : 0"
    :aria-label="readonly ? undefined : '对话消息，按回车显示操作'"
    @click="activate($event, m)"
    @keydown.enter.self.prevent="!readonly && !busy && emit('menu', m)"
    @keydown.space.self.prevent="!readonly && !busy && emit('menu', m)"
  >
    <span v-if="m.role === 'user'" class="message-player-avatar"><PlayerAvatar :name="playerFor(m).name" :image-id="playerFor(m).imageId" /><iframe v-if="playerFrame" class="player-frame-decoration" title="头像框装饰" aria-hidden="true" tabindex="-1" sandbox="" loading="lazy" referrerpolicy="no-referrer" :style="playerFrame.style" :srcdoc="playerFrame.doc" /></span>
    <div v-if="m.role === 'user'" class="message-meta">
      <span>{{ playerFor(m).name }}</span>
    </div>
    <slot v-if="editingId === m.id" name="player-editor" />
    <RolePresentationFrame
      v-else-if="roleDisplay && m.role === 'assistant' && (decoratedReplies || roleDisplay.presentation?.runtime === 'isolated' && isOpeningMessage(m) && /<[a-z]/i.test(m.text))"
      :presentation="roleDisplay.presentation"
      :cover-asset-id="roleDisplay.imageId"
      :avatar-asset-id="roleDisplay.artwork?.avatar?.imageId || roleDisplay.imageId"
      :player-avatar-id="playerFor(m).imageId"
      :message-id="m.id"
      :variables="roleDisplay.variables"
      :character="roleDisplay.characterName || roleDisplay.name"
      :multi-character="roleDisplay.multiCharacter"
      :values="inputsFor(m).values.value"
      :agent-panels="m.stateSnapshot?.agentPanelOutput === true ? m.stateSnapshot.agentPanels : undefined"
      :text="renderedText(m)"
      :live="isLive(m)"
      :wait-for-layout="m.id === liveId"
      :measure-reply="m.id === liveId && tracingReply(m.requestId)"
      @readable="m.id === liveId && emit('readable', m, sessionId)"
      :reached-slots="m.id === liveId && livePanel?.requestId === m.requestId ? livePanel?.reached : undefined"
      :free-fraction="freePreview?.id === m.id ? freePreview.fraction : undefined"
      :opening="isOpeningMessage(m)"
      :before="!pureChatFor(m).enabled || pureChatFor(m).beforeStatus"
      :after="!pureChatFor(m).enabled || pureChatFor(m).afterStatus"
      :pure-chat="pureChatFor(m)"
      :reveal="arriving.has(m.id)"
      message-role="assistant"
      :inner-os="inputsFor(m).showInnerOs.value"
      :inner-os-text="inputsFor(m).innerOs.value"
      :inner-os-open="innerOsOpen.has(m.id)"
      :speech="!readonly && speech"
      :speech-index="speechMessageId === m.id ? speechIndex : -1"
      :speech-state="speechMessageId === m.id || speechState === 'loading' ? speechState : ''"
      @speak="emit('speak', m, $event)"
      :interactive="!readonly && !busy"
      :showcase="false"
      title="角色回复与状态"
      @resized="emit('resized', $event, m.id)"
      @reading="emit('reading')"
      @activate="emit('menu', m)"
      @toggle-os="emit('toggle-os', m.id)"
    />
    <Prose
      v-else
      :text="renderedText(m)"
      :live="isLive(m)"
      :measure-reply="m.id === liveId && tracingReply(m.requestId)"
      @readable="m.id === liveId && emit('readable', m, sessionId)"
      :opening="isOpeningMessage(m)"
      :avatar="m.role === 'assistant' && roleDisplay ? { imageId: roleDisplay.artwork?.avatar?.imageId || roleDisplay.imageId, crop: roleDisplay.artwork?.avatar?.crop } : undefined"
      :pure-chat="m.role === 'assistant' && pureChatFor(m).enabled"
      :semantic="m.role !== 'user'"
      :chat-images="m.role === 'user'"
      :multi-character="m.role === 'assistant' && roleDisplay?.multiCharacter"
      :reveal="m.role === 'assistant' && arriving.has(m.id)"
      :inner-os="inputsFor(m).showInnerOs.value"
      :inner-os-text="inputsFor(m).innerOs.value"
      :inner-os-open="innerOsOpen.has(m.id)"
      :speech="!readonly && m.role === 'assistant' && speech"
      :speech-index="speechMessageId === m.id ? speechIndex : -1"
      :speech-state="speechMessageId === m.id || speechState === 'loading' ? speechState : ''"
      @speak="emit('speak', m, $event)"
      :speaker="roleDisplay?.characterName || roleDisplay?.name"
      @toggle-os="emit('toggle-os', m.id)"
    />
    <slot v-if="selectedId === m.id" name="actions" :message="m" />
  </article>
  </template>
</template>

<style scoped>
.showcase-slot {overflow:clip;min-width:0}
.showcase-toggle.awaiting-layout {visibility:hidden}
.showcase-toggle { display: inline-flex; align-items: center; gap: 4px; min-height: 44px; align-self: flex-start; color: var(--muted); border: 0; background: transparent; cursor: pointer; }
.player-frame-decoration { position:absolute; border:0; pointer-events:none; }
/* A narration-only turn has no spoken line to attach to. Keep its thought in
   a compact avatar bubble, never relabel narration as dialogue. */
.message-os-fallback { margin: 8px 0; }
.message-os-bubble { position: relative; display: table; box-sizing: border-box; margin-left: 44px; max-width: min(78%, calc(100% - 44px)); padding: 0; }
.message-os-bubble.is-open { padding: 8px 13px; border: 1px solid var(--line); border-radius: var(--r-btn); background: var(--surface); backdrop-filter: blur(12px); }
.message-os-avatar { position: absolute; left: -44px; top: 0; width: 36px; height: 36px; border-radius: 50%; overflow: hidden; }
.message-os-avatar :deep(.artwork) { width: 100%; height: 100%; }
</style>
