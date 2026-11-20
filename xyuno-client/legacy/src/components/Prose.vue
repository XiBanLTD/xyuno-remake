<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { renderProse, proseAssetIds, SEMANTIC_PROSE_CSS } from '../../shared/semantic-prose.mjs';
import { app, resolvePortrait } from '../store';
import { resolveAssetUrls, invalidateAssetUrl } from '../services/presentation-assets';
import { revealReply } from '../services/reply-reveal';
import { mountMessageInteraction } from '../services/message-interaction';
import '../styles/message-interaction.css';
import { artworkStyle } from '../../shared/artwork-crop.mjs';
import type { ArtworkCrop } from '../types';
const props = defineProps<{ text: string; opening?: boolean; avatar?: { imageId?: string; crop?: ArtworkCrop }; forceAvatar?: boolean; live?: boolean; semantic?: boolean; reveal?: boolean; innerOs?: boolean; innerOsText?: string; innerOsOpen?: boolean; speaker?: string; speech?: boolean; speechIndex?: number; speechState?: string }>();
const emit = defineEmits<{ 'toggle-os': []; speak: [index: number] }>();
let interaction: ReturnType<typeof mountMessageInteraction> | undefined;
const urls = ref<Record<string, string>>({});
const root = ref<HTMLElement>();
const retried = new WeakSet<HTMLImageElement>();
const motion = window.matchMedia('(prefers-reduced-motion: reduce)'), reduced = ref(motion.matches);
const motionChanged = () => { reduced.value = motion.matches; };
motion.addEventListener('change', motionChanged);
let version = 0;
watch(() => [props.text, props.semantic, props.avatar?.imageId, app.key] as const, async () => {
  const ownVersion = ++version;
  urls.value = {};
  if (!props.semantic) return;
  const result = await resolveAssetUrls([...proseAssetIds(props.text), ...(props.avatar?.imageId ? [props.avatar.imageId] : [])], app.key, resolvePortrait);
  if (ownVersion === version) urls.value = result.urls;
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
  if (new URL(result.urls[id]).origin === new URL(target.src).origin) target.src = result.urls[id];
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
const markup = computed(() => renderProse(props.text, { semantic: props.semantic, opening: props.opening, assetUrls: urls.value,
  forceAvatar: props.forceAvatar === true,
  ...(props.avatar && props.semantic ? { protagonist: { name: props.speaker || '', assetId: props.avatar.imageId, url: urls.value[props.avatar.imageId || ''] } } : {}) }) +
  (props.live ? '<span class="xyuno-writing-dot" aria-label="正在生成"></span>' : ''));
function avatarLoaded(event: Event) {
  const image = event.target as HTMLImageElement;
  if (image.tagName === 'IMG' && image.dataset.mainAvatar) frameAvatar(image);
}
function frameAvatar(image: HTMLImageElement) {
  if (!image.naturalWidth) return;
  const style = artworkStyle(image.naturalWidth, image.naturalHeight, 1, props.avatar?.crop);
  Object.assign(image.style, style);
  image.parentElement?.querySelector('canvas')?.remove();
  image.style.visibility = '';
  if (!reduced.value && !app.data.preferences.reducedMotion) return;
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 256 / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = image.naturalWidth * scale; canvas.height = image.naturalHeight * scale;
  canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
  Object.assign(canvas.style, style);
  image.after(canvas); image.style.visibility = 'hidden';
}
watch(() => [reduced.value, app.data.preferences.reducedMotion, props.avatar?.crop], () => {
  root.value?.querySelectorAll<HTMLImageElement>('img[data-main-avatar]').forEach(frameAvatar);
}, { deep: true, flush: 'post' });
watch([root, markup], () => {
  finishReveal?.();
  if (root.value && props.reveal && !revealed) {
    revealed = true;
    finishReveal = revealReply(root.value, app.data.preferences.reducedMotion);
  }
}, { flush: 'post' });
watch(() => app.data.preferences.reducedMotion, reduced => { if (reduced) finishReveal?.(); });
watch([root, markup, () => props.innerOs, () => props.speaker, () => props.speech], () => {
  interaction?.dispose();
  if (root.value) interaction = mountMessageInteraction(root.value, { os: !!props.innerOs, open: !!props.innerOsOpen, speaker: props.speaker || '', text: props.innerOsText, speech: props.speech }, () => emit('toggle-os'), undefined, index => emit('speak', index));
  interaction?.speech(props.speechIndex, props.speechState);
}, { flush: 'post' });
watch(() => [props.innerOsOpen, props.innerOsText], () => interaction?.update(!!props.innerOsOpen, { text: props.innerOsText }), { flush: 'post' });
watch(() => [props.speechIndex, props.speechState], () => interaction?.speech(props.speechIndex, props.speechState));
</script>
<template>
  <div ref="root" class="xyuno-prose" :class="{ 'xyuno-live': live, 'xyuno-semantic': semantic }" @load.capture="avatarLoaded" @error.capture="imageError" v-html="markup"></div>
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
