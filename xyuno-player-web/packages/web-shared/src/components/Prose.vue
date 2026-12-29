<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { parseFragment, serialize } from 'parse5';
import { renderProse, proseAssetIds, SEMANTIC_PROSE_CSS } from '../../../contracts/runtime/semantic-prose.mjs';
import { encodeChatImages, splitChatImages } from '../../../contracts/runtime/chat-images.mjs';
import { app, resolvePortrait } from '../store';
import { resolveAssetUrls, invalidateAssetUrl } from '../services/presentation-assets';
import { revealReply } from '../services/reply-reveal';
import { patchReply, readableReply } from '../services/live-reply-frame';
import { mountMessageInteraction } from '../services/message-interaction';
import '../styles/message-interaction.css';
import { artworkStyle } from '../../../contracts/runtime/artwork-crop.mjs';
import type { ArtworkCrop } from '../../../contracts/types';
const props = defineProps<{ text: string; opening?: boolean; avatar?: { imageId?: string; crop?: ArtworkCrop }; pureChat?: boolean; forceAvatar?: boolean; live?: boolean; measureReply?: boolean; semantic?: boolean; chatImages?: boolean; reveal?: boolean; innerOs?: boolean; innerOsText?: string; innerOsOpen?: boolean; speaker?: string; multiCharacter?: boolean; speech?: boolean | 'all'; speechIndex?: number; speechState?: string }>();
const emit = defineEmits<{ readable: []; 'toggle-os': []; speak: [index: number] }>();
const streamed = props.live === true;
let interaction: ReturnType<typeof mountMessageInteraction> | undefined;
const urls = ref<Record<string, string>>({});
const resolving = ref(false);
const root = ref<HTMLElement>();
const retried = new WeakSet<HTMLImageElement>();
const motion = window.matchMedia('(prefers-reduced-motion: reduce)'), reduced = ref(motion.matches);
const motionChanged = () => { reduced.value = motion.matches; };
motion.addEventListener('change', motionChanged);
let version = 0, reported = false;
const playerContent = computed(() => props.chatImages ? splitChatImages(props.text) : undefined);
// An open dialogue tag is a valid stream prefix. Give only its display copy
// closing tags so the strict saved-message parser can render the first words.
const displayText = computed(() => streamed && props.live && props.semantic && props.text.includes('<')
  ? serialize(parseFragment(props.text.replace(/<\/?$/, '')))
  : playerContent.value?.text ?? props.text);
const assetIds = computed(() => props.semantic ? [...proseAssetIds(props.text), ...(props.avatar?.imageId ? [props.avatar.imageId] : [])] : playerContent.value?.imageIds || []);
watch([() => assetIds.value.join('\0'), () => app.key], async ([, owner], [, previousOwner]) => {
  const ownVersion = ++version;
  const ids = assetIds.value;
  urls.value = owner === previousOwner ? Object.fromEntries(Object.entries(urls.value).filter(([id]) => ids.includes(id))) : {};
  resolving.value = ids.some(id => !urls.value[id]);
  if (!ids.length) return;
  const result = await resolveAssetUrls(ids, owner, resolvePortrait);
  if (ownVersion === version) {
    urls.value = result.urls;
    resolving.value = false;
  }
}, { immediate: true });
async function imageError(event: Event) {
  const target = event.target as HTMLImageElement;
  const id = target?.getAttribute?.('data-asset-id');
  if (target?.tagName !== 'IMG' || !id || retried.has(target)) return;
  retried.add(target);
  const owner = app.key, attempt = version;
  invalidateAssetUrl(id, owner, target.src);
  const result = await resolveAssetUrls([id], owner, resolvePortrait);
  if (attempt !== version || app.key !== owner || !root.value?.contains(target) || !result.urls[id]) return;
  if (new URL(result.urls[id]).origin === new URL(target.src).origin) {
    urls.value = { ...urls.value, [id]: result.urls[id] };
    target.src = result.urls[id];
  }
}
let revealed = false, finishReveal: (() => void) | undefined;
onBeforeUnmount(() => { version++; finishReveal?.(); interaction?.dispose(); motion.removeEventListener('change', motionChanged); });
onMounted(() => {
  if (document.getElementById('xyuno-prose-styles')) return;
  const style = document.createElement('style');
  style.id = 'xyuno-prose-styles';
  // Host defaults are a lower cascade layer. Authored iframe documents use
  // their existing renderer and are not affected by this platform stylesheet.
  style.textContent = `@layer xin-message-legacy { ${SEMANTIC_PROSE_CSS} }`;
  document.head.append(style);
});
// renderProse serializes a closed component grammar. Neither model HTML nor
// user attributes are inserted directly into this generated markup.
const markup = computed(() => renderProse(displayText.value, { semantic: props.semantic, opening: props.opening, assetUrls: urls.value,
  forceAvatar: props.forceAvatar === true, pureChat: props.pureChat === true && !props.opening,
  character: props.speaker, multiCharacter: props.multiCharacter,
  ...(props.avatar && props.semantic ? { protagonist: { name: props.speaker || '', assetId: props.avatar.imageId, url: urls.value[props.avatar.imageId || ''] } } : {}) }) +
  (playerContent.value?.imageIds.length ? renderProse(encodeChatImages('', playerContent.value.imageIds), { semantic: true, assetUrls: urls.value }) : '') +
  (props.live ? '<span class="xyuno-writing-dot" aria-label="正在生成"></span>' : ''));
function avatarLoaded(event: Event) {
  const image = event.target as HTMLImageElement;
  if (image.tagName === 'IMG' && image.dataset.mainAvatar) frameAvatar(image);
}
const avatarSnapshots = new WeakMap<HTMLImageElement, { src: string; canvas: HTMLCanvasElement }>();
function frameAvatar(image: HTMLImageElement) {
  if (!image.naturalWidth) return;
  const style = artworkStyle(image.naturalWidth, image.naturalHeight, 1, props.avatar?.crop);
  Object.assign(image.style, style);
  if (!reduced.value && !app.data.preferences.reducedMotion) {
    avatarSnapshots.get(image)?.canvas.remove();
    avatarSnapshots.delete(image);
    image.style.visibility = '';
    return;
  }
  let snapshot = avatarSnapshots.get(image);
  if (!snapshot || snapshot.src !== image.src) {
    snapshot?.canvas.remove();
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 256 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = image.naturalWidth * scale; canvas.height = image.naturalHeight * scale;
    canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
    snapshot = { src: image.src, canvas };
    avatarSnapshots.set(image, snapshot);
  }
  const { canvas } = snapshot;
  Object.assign(canvas.style, style);
  if (image.nextSibling !== canvas) image.after(canvas);
  image.style.visibility = 'hidden';
}
watch(() => [reduced.value, app.data.preferences.reducedMotion, props.avatar?.crop], () => {
  root.value?.querySelectorAll<HTMLImageElement>('img[data-main-avatar]').forEach(frameAvatar);
}, { deep: true, flush: 'post' });
watch([root, markup], () => {
  if (streamed && root.value) {
    interaction?.dispose();
    interaction = undefined;
    patchReply(root.value, markup.value);
    if (props.live && (!reported || props.measureReply) && readableReply(root.value)) {
      reported=true;
      emit('readable');
    }
    root.value.querySelectorAll<HTMLImageElement>('img[data-main-avatar]').forEach(frameAvatar);
    return;
  }
  finishReveal?.();
  if (root.value && props.reveal && !revealed) {
    revealed = true;
    finishReveal = revealReply(root.value, app.data.preferences.reducedMotion);
  }
}, { flush: 'post' });
watch(() => app.data.preferences.reducedMotion, reduced => { if (reduced) finishReveal?.(); });
watch([root, markup, () => props.innerOs, () => props.speaker, () => props.speech, () => props.multiCharacter], () => {
  if (streamed && props.live) return;
  interaction?.dispose();
  if (root.value) interaction = mountMessageInteraction(root.value, { os: !!props.innerOs, open: !!props.innerOsOpen, speaker: props.speaker || '', text: props.innerOsText, speech: props.speech }, () => emit('toggle-os'), undefined, index => emit('speak', index));
  interaction?.speech(props.speechIndex, props.speechState);
}, { flush: 'post' });
watch(() => [props.innerOsOpen, props.innerOsText], () => interaction?.update(!!props.innerOsOpen, { text: props.innerOsText }), { flush: 'post' });
watch(() => [props.speechIndex, props.speechState], () => interaction?.speech(props.speechIndex, props.speechState));
</script>
<template>
  <div ref="root" class="xyuno-prose xyuno-para" :data-presentation-ready="resolving ? 'false' : undefined" :data-xyuno-multi-character="multiCharacter || undefined" :class="{ 'xyuno-live': live, 'xyuno-semantic': semantic }" @load.capture="avatarLoaded" @error.capture="imageError" v-html="streamed ? undefined : markup"></div>
</template>
<style>
@layer xin-message-legacy {
  .xyuno-prose .xyuno-with-avatar { position: relative; margin-left: 44px; }
  .xyuno-prose .xyuno-default-avatar { position: absolute; left: -44px; top: 0; width: 36px; height: 36px; border-radius: 50%; overflow: hidden; display: grid; place-items: center; background: var(--surface); color: var(--ink); font-size: var(--text-15); }
  .xyuno-default-avatar img { width: 100%; height: 100%; object-fit: cover; }
}
/* Reserve the avatar column after the shared bubble's margin shorthand.
   The avatar is outside the bubble but must remain inside the message row. */
.conversation-entries .xyuno-prose .xyuno-message.xyuno-with-avatar { margin-left: 44px; max-width: calc(100% - 44px); }
</style>
