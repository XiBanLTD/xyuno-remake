<script lang="ts">
// One audible author frame across showcase/reply/preview instances. Only a
// pause command crosses the opaque frame boundary, never credentials or HTML.
const audioFrames = new Set<() => void>();
</script>
<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue';
import { conversationAppearanceKey } from '../services/conversation-appearance';
import { xyunoContextKey } from '../services/xyuno-context';
import { frameAudioScript } from '../services/conversation-frame-audio';
import { renderPresentation, presentationAssetIds } from '../../shared/role-presentation.mjs';
import { proseAssetIds } from '../../shared/semantic-prose.mjs';
import { app, resolvePortrait } from '../store';
import { defaultArtworkImage } from '../services/default-artwork';
import quickRoleFlipLayout from '../defaults/quick-role/flip-layout.css?raw';
import { resolveAssetUrls, invalidateAssetUrl } from '../services/presentation-assets';
import type { RoleCard, RolePresentation } from '../types';
import messageStyles from '../styles/conversation-messages.css?raw';
import interactionStyles from '../styles/message-interaction.css?raw';
import { mountMessageInteraction, messageInteractionScript, dialogueTexts } from '../services/message-interaction';
import { revealReply, replyRevealScript } from '../services/reply-reveal';
import { mountPresentationPages, presentationPagesScript } from '../services/presentation-pages';

const props = withDefaults(defineProps<{
  presentation?: RolePresentation;
  workId?: string;
  variables?: RoleCard['variables'];
  values?: Record<string, unknown>;
  character?: string;
  text?: string;
  opening?: boolean;
  showcase?: boolean;
  before?: boolean;
  after?: boolean;
  pureChat?: RoleCard['pureChat'];
  styles?: boolean;
  dark?: boolean;
  title?: string;
  assetOwner?: string;
  coverAssetId?: string;
  avatarAssetId?: string;
  playerAvatarId?: string;
  resolveAsset?: (id: string) => Promise<string>;
  unavailableLabel?: string;
  messageRole?: 'user' | 'assistant';
  innerOs?: boolean;
  innerOsText?: string;
  innerOsOpen?: boolean;
  speech?: boolean;
  speechIndex?: number;
  speechState?: string;
  interactive?: boolean;
  reveal?: boolean;
}>(), {
  character: '', text: '', showcase: true, before: true, after: true,
  styles: true, dark: undefined, title: '角色展示',
});
const emit = defineEmits<{ resized: []; reading: []; activate: []; 'toggle-os': []; speak: [index: number] }>();
let interaction: ReturnType<typeof mountMessageInteraction> | undefined;
const frame = ref<HTMLIFrameElement>();
const conversationAppearance = inject(conversationAppearanceKey, undefined);
const xyunoContext = inject(xyunoContextKey, undefined);
const initiallyMuted = conversationAppearance?.value.muted === true;
const height = ref(128);
const isolated = computed(() => props.presentation?.runtime === 'isolated');
const plainShowcase = computed(() => !props.presentation?.css?.trim() &&
  ![props.presentation?.showcase, props.presentation?.before, props.presentation?.after].some(value => /<[a-z!/]/i.test(value || '')));
const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), n => n.toString(16).padStart(2, '0')).join('');
const nonce = randomToken();
const channel = randomToken();
function postToFrame(data: Record<string, unknown>) {
  const element = frame.value;
  const owner = element?.ownerDocument.defaultView;
  if (!element?.isConnected || !owner) return;
  const message = { ...data, channel };
  if (owner === window) element.contentWindow?.postMessage(message, '*');
  else {
    // Only the trusted preview provides this sender. Never fall back to top or
    // relax source checks inside an opaque author frame.
    (owner as Window & { __xyunoPostToFrame?: (frame: HTMLIFrameElement, message: Record<string, unknown>) => void })
      .__xyunoPostToFrame?.(element, message);
  }
}
const pauseMedia = () => postToFrame({ type: 'pause-media' });
audioFrames.add(pauseMedia);
const workId = computed(() => props.workId || xyunoContext?.value.workId || `preview-${channel}`);
const assetUrls = ref<Record<string, string>>({});
const assetIds = computed(() => [...new Set([
  ...presentationAssetIds(props.presentation),
  ...(props.opening && isolated.value
    ? presentationAssetIds({ version: 2, runtime: 'isolated', showcase: props.text })
    : props.presentation?.version === 2 ? proseAssetIds(props.text) : []),
  props.coverAssetId,
  props.avatarAssetId,
  props.playerAvatarId,
].filter((id): id is string => typeof id === 'string' && !!id))]);
const assetVars = computed(() => ({
  cover: assetUrls.value[props.coverAssetId || ''] || '',
  avatar: assetUrls.value[props.avatarAssetId || ''] || '',
  playerAvatar: assetUrls.value[props.playerAvatarId || ''] || '',
}));
const assetOwner = computed(() => props.assetOwner ?? app.key);
const assetResolver = computed(() => props.resolveAsset ?? resolvePortrait);
let assetEpoch = 0;
const assetsReady = ref(false);
const assetFrameKey = ref(0);
let assetReadyTimer: ReturnType<typeof setTimeout> | undefined;
watch([assetOwner, assetResolver, () => assetIds.value.join(',')], async () => {
  const epoch = ++assetEpoch;
  clearTimeout(assetReadyTimer);
  assetUrls.value = {};
  assetsReady.value = !assetIds.value.length;
  if (assetsReady.value) return;
  // Do not let a lazy frame consume an asset-less document while URLs resolve.
  // A slow or failed resolver must still leave the authored card readable.
  assetReadyTimer = setTimeout(() => {
    if (epoch === assetEpoch) assetsReady.value = true;
  }, 3000);
  try {
    const result = await resolveAssetUrls(assetIds.value, assetOwner.value, assetResolver.value);
    if (epoch !== assetEpoch) return;
    assetUrls.value = result.urls;
    // If the timeout already mounted a fallback, replace that frame once when
    // late URLs arrive; do not rely on a loaded lazy frame reloading srcdoc.
    if (assetsReady.value && Object.keys(result.urls).length) assetFrameKey.value++;
  } catch { /* Render the normal card without unavailable images. */ }
  finally {
    if (epoch === assetEpoch) {
      clearTimeout(assetReadyTimer);
      assetsReady.value = true;
    }
  }
}, { immediate: true });
const effectiveDark = computed(() => props.dark === undefined ? app.data.preferences.mode === 'dark' : props.dark);
const colors = computed(() => {
  const p = app.data.preferences;
  const hue = Number.isFinite(p.hue) ? Math.max(0, Math.min(360, p.hue)) : 335;
  const saturation = Number.isFinite(p.saturation) ? Math.max(0, Math.min(100, p.saturation)) : 50;
  const glass = Number.isFinite(p.glass) ? Math.max(0, Math.min(100, p.glass)) : 75;
  const hsl = (s: number, l: number, a = 1) => `hsl(${hue} ${s}% ${l}% / ${a})`;
  return effectiveDark.value ? {
    ink: hsl(18, 89), muted: hsl(13, 67), accent: hsl(saturation * .8, 73),
    soft: hsl(saturation * .3, 25), surface: hsl(12, 18, .45 + glass * .004), line: hsl(16, 70, .13),
  } : {
    ink: hsl(14, 25), muted: hsl(10, 46), accent: hsl(saturation * .64, 43),
    soft: hsl(saturation * .7, 89), surface: `rgb(255 255 255 / ${.45 + glass * .004})`, line: hsl(18, 55, .14),
  };
});
const rendered = computed(() => renderPresentation({
  workId: workId.value,
  externalResources: xyunoContext?.value.externalResources === true,
  presentation: props.presentation,
  variables: props.variables,
  values: props.values,
  character: props.character,
  text: props.text,
  opening: props.opening,
  showcase: props.showcase,
  before: props.before,
  after: props.after,
  pureChat: props.pureChat,
  avatarAssetId: props.avatarAssetId,
  // Pure chat changes the reply grammar only. Authored CSS remains available
  // to the state bars and opening showcase so existing cards do not lose
  // their visual language when the mode is toggled on or off.
  styles: props.styles,
  theme: effectiveDark.value ? 'dark' : 'light',
  fontSize: app.data.preferences.fontSize,
  colors: colors.value,
  typography: props.presentation?.version === 2 ? 'serif' : 'sans',
  assetUrls: assetUrls.value,
  assets: assetVars.value,
  unavailableLabel: props.unavailableLabel,
  nonce,
  channel,
  messageRole: props.messageRole,
}));
const framePermissions = computed(() => `autoplay ${xyunoContext?.value.formal && props.showcase !== false ? '*' : "'none'"}; camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'`);
let revealed = false;
let finishReveal: (() => void) | undefined;
const frameDocument = computed(() => {
  let document = rendered.value.document;
  // Include saved copies of the platform template. Other author layouts keep
  // their own geometry; no persisted showcase HTML is rewritten.
  if (props.showcase !== false && props.presentation?.showcase?.includes('id="t3flip"') && props.presentation.showcase.includes('id="t3more"'))
    document = document.replace('</head>', () => `<style data-xyuno-quick-flip-layout>${quickRoleFlipLayout}</style></head>`);
  // The platform's default artwork is drawn in the host, so it has no asset
  // ID to resolve. Supply that same trusted image at render time, without
  // changing saved author code or the HTTPS-only author asset boundary.
  const defaults: string[] = [];
  const preferences = { ...app.data.preferences, mode: effectiveDark.value ? 'dark' : 'light' };
  if (!props.coverAssetId) defaults.push(`--xyuno-cover:url("${defaultArtworkImage(preferences)}")`);
  if (!props.avatarAssetId && !props.coverAssetId) defaults.push(`--xyuno-avatar:url("${defaultArtworkImage(preferences)}")`);
  if (defaults.length) document = document.replace('</head>', () => `<style data-xyuno-default-artwork>main[data-card-root]{${defaults.join(';')}}</style></head>`);
  if (props.messageRole) {
    // A replacement string interprets $&, $' and $` in minified JS/CSS.
    // Callback replacements insert source literally, without splicing the page.
    document = document.replace('</head>', () => `<style>${interactionStyles}</style></head>`);
    if (isolated.value) document = document.replace('</head>', () => messageInteractionScript(nonce, channel, { os: true, enabled: false, open: false, speaker: props.character, speech: props.speech }) + '</head>');
  }
  // Apply the same dialogue/narration baseline without changing authored
  // showcase/status code or weakening the iframe sandbox.
  if (props.messageRole)
    document = document.replace('<style data-xyuno-author>', () => `<style>${messageStyles}</style><style data-xyuno-author>`);
  if (isolated.value)
    document = document.replace('</head>', () => frameAudioScript(nonce, channel, initiallyMuted, xyunoContext?.value.formal === true && props.showcase !== false) + '</head>');
  if (isolated.value)
    document = document.replace('</head>', () => presentationPagesScript(nonce, plainShowcase.value) + '</head>');
  if (isolated.value && props.reveal && !revealed) {
    revealed = true;
    document = document.replace('</head>', () => replyRevealScript(nonce, app.data.preferences.reducedMotion) + '</head>');
  }
  return document;
});
function syncMute() {
  if (isolated.value && conversationAppearance) postToFrame({ type: 'conversation-mute', muted: !!conversationAppearance.value.muted });
}
watch(() => conversationAppearance?.value.muted, syncMute);
let pendingNotification = 0;
let cleanupDocument: (() => void) | undefined;
function disconnect() {
  interaction?.dispose(); interaction = undefined;
  finishReveal?.();
  finishReveal = undefined;
  cancelAnimationFrame(pendingNotification);
  cleanupDocument?.();
  cleanupDocument = undefined;
}
watch(() => app.data.preferences.reducedMotion, reduced => { if (reduced) finishReveal?.(); });
function loaded() {
  disconnect();
  syncMute();
  syncSpeech();
  syncOs();
  if (isolated.value) return;
  // Same-origin access is only for host measurement and image renewal. The
  // sandbox and CSP both forbid scripts inside this static document.
  const doc = frame.value?.contentDocument;
  const root = doc?.querySelector<HTMLElement>('[data-card-root]');
  if (!doc || !root) return;
  const disposePages = mountPresentationPages(root, plainShowcase.value);
  if (props.messageRole) interaction = mountMessageInteraction(root, { os: true, enabled: !!props.innerOs, open: !!props.innerOsOpen, speaker: props.character, text: props.innerOsText, speech: props.speech }, () => emit('toggle-os'), props.interactive ? () => emit('activate') : undefined, index => emit('speak', index));
  interaction?.speech(props.speechIndex, props.speechState);
  if (props.reveal && !revealed) {
    revealed = true;
    finishReveal = revealReply(root, app.data.preferences.reducedMotion);
  }
  const owner = assetOwner.value;
  const resolver = assetResolver.value;
  let active = true;
  const retried = new Set<string>();
  const current = () => active && owner === assetOwner.value && resolver === assetResolver.value && frame.value?.contentDocument === doc;
  const measure = () => {
    cancelAnimationFrame(pendingNotification);
    pendingNotification = requestAnimationFrame(() => {
      if (!current()) return;
      const next = Math.min(6000, Math.max(32, Math.ceil(Math.max(root.getBoundingClientRect().height, root.scrollHeight))));
      if (next !== height.value) {
        height.value = next;
        emit('resized');
      }
    });
  };
  const renewImage = async (img: HTMLImageElement) => {
    const assetId = img.getAttribute('data-asset-id') || '';
    if (!current() || !assetIds.value.includes(assetId) || retried.has(assetId)) return;
    retried.add(assetId);
    invalidateAssetUrl(assetId, owner, img.src);
    try {
      const result = await resolveAssetUrls([assetId], owner, resolver);
      if (!current() || !result.urls[assetId] || result.urls[assetId] === img.src) return;
      // Updating the node preserves open details and the reader's position.
      img.src = result.urls[assetId];
    } catch { /* Keep the image's alternative text on a failed renewal. */ }
  };
  const failed = (event: Event) => {
    const target = event.target as HTMLImageElement | null;
    if (target?.tagName === 'IMG') void renewImage(target);
  };
  const observer = new ResizeObserver(measure);
  const reading = () => emit('reading');
  observer.observe(root);
  doc.addEventListener('wheel', reading, { capture: true, passive: true });
  doc.addEventListener('pointerdown', reading, true);
  doc.addEventListener('keydown', reading, true);
  doc.addEventListener('load', measure, true);
  doc.addEventListener('error', failed, true);
  doc.addEventListener('toggle', measure, true);
  void doc.fonts.ready.then(() => { if (current()) measure(); });
  for (const img of doc.querySelectorAll<HTMLImageElement>('img[data-asset-id]')) {
    if (img.complete && !img.naturalWidth) void renewImage(img);
  }
  measure();
  cleanupDocument = () => {
    active = false;
    disposePages();
    observer.disconnect();
    doc.removeEventListener('wheel', reading, true);
    doc.removeEventListener('pointerdown', reading, true);
    doc.removeEventListener('keydown', reading, true);
    doc.removeEventListener('load', measure, true);
    doc.removeEventListener('error', failed, true);
    doc.removeEventListener('toggle', measure, true);
  };
}
const runtimeRetried = new Set<string>();
watch(() => [assetOwner.value, props.presentation], () => runtimeRetried.clear());
async function runtimeMessage(event: MessageEvent) {
  // Check the exact frame window, opaque origin, protocol and instance nonce.
  // No arbitrary action, storage or parent-DOM bridge is exposed.
  if (!isolated.value || event.source !== frame.value?.contentWindow || event.origin !== 'null' || event.data?.channel !== channel) return;
  const data = event.data;
  if (data.type === 'resize' && typeof data.height === 'number' && Number.isFinite(data.height)) {
    const next = Math.max(32, Math.min(6000, Math.ceil(data.height)));
    if (next !== height.value) { height.value = next; emit('resized'); }
  } else if (data.type === 'media-playing') {
    for (const pause of audioFrames) if (pause !== pauseMedia) pause();
  } else if (data.type === 'reading') emit('reading');
  else if (data.type === 'toggle-os' && props.innerOs) emit('toggle-os');
  else if (data.type === 'message-activate' && props.interactive) emit('activate');
  else if (data.type === 'speak-sentence' && props.speech && navigator.userActivation?.isActive && Number.isInteger(data.index) && data.index >= 0 && data.index < dialogueTexts(props.text, props.character, true, true, !!props.pureChat?.enabled).length) emit('speak', data.index);
  else if (data.type === 'asset-error' && typeof data.id === 'string' && assetIds.value.includes(data.id) && !runtimeRetried.has(data.id)) {
    const owner = assetOwner.value, target = frame.value?.contentWindow, epoch = assetEpoch;
    runtimeRetried.add(data.id);
    invalidateAssetUrl(data.id, owner, assetUrls.value[data.id]);
    const result = await resolveAssetUrls([data.id], owner, assetResolver.value);
    if (epoch === assetEpoch && target === frame.value?.contentWindow && result.urls[data.id]) postToFrame({ type: 'asset-url', id: data.id, url: result.urls[data.id] });
  }
}
let messageWindow: Window | null = null;
function syncSpeech() {
  interaction?.speech(props.speechIndex, props.speechState);
  postToFrame({ type: 'speech-state', index: props.speechIndex ?? -1, state: props.speechState || '' });
}
watch(() => [props.speechIndex, props.speechState], syncSpeech);
// OS state must never rebuild srcdoc: author avatars and scripts own that DOM.
function syncOs() {
  const state = { text: props.innerOsText || '', enabled: !!props.innerOs };
  interaction?.update(!!props.innerOsOpen, state);
  postToFrame({ type: 'os-state', open: !!props.innerOsOpen, ...state });
}
watch(() => [props.innerOs, props.innerOsText, props.innerOsOpen], syncOs, { flush: 'post' });
watch(frame, element => {
  messageWindow?.removeEventListener('message', runtimeMessage);
  // Teleported previews live in their own trusted viewport. The child posts to
  // that window, not to the window in which this Vue module was imported.
  messageWindow = element?.ownerDocument.defaultView ?? null;
  messageWindow?.addEventListener('message', runtimeMessage);
}, { flush: 'post' });
onBeforeUnmount(() => { assetEpoch++; clearTimeout(assetReadyTimer); audioFrames.delete(pauseMedia); disconnect(); messageWindow?.removeEventListener('message', runtimeMessage); });
</script>

<template>
  <iframe
    v-if="assetsReady"
    :key="assetFrameKey"
    ref="frame"
    class="role-presentation-frame"
    :title="title"
    :sandbox="isolated ? 'allow-scripts' : 'allow-same-origin'"
    :allow="framePermissions"
    referrerpolicy="no-referrer"
    loading="lazy"
    :srcdoc="frameDocument"
    :style="{ height: height + 'px', colorScheme: effectiveDark ? 'dark' : 'light' }"
    @load="loaded"
  ></iframe>
</template>

<style scoped>
.role-presentation-frame {
  display: block;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  border: 0;
  background: transparent;
  /* Preserve author DOM and script state. Offscreen frames need no painting;
     their explicit measured height keeps the host reading position stable. */
  content-visibility: auto;
}
</style>
