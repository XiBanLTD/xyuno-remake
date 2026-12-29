<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import * as store from '../store';
import { resolveAssetUrls, invalidateAssetUrl } from '../services/presentation-assets';
import { sampleImage, type ImageSample } from '../image-tone';
const props = defineProps<{ imageId?: string; fullWindow?: boolean; sample?: boolean }>();
const emit = defineEmits<{ tone: [value: 'light' | 'dark']; sampled: [value: ImageSample | null] }>();
const plain = ref(false);
function loaded(event: Event) {
  const image = event.currentTarget as HTMLImageElement;
  if (image.getAttribute('src') !== url.value) return;
  const sample = sampleImage(image);
  emit('tone', sample?.tone || 'dark');
  if (props.sample) emit('sampled', sample);
}
const url = ref('');
const resolving = ref(false);
let epoch = 0, retried = false;
async function resolve() {
  const revision = ++epoch, id = props.imageId, owner = store.app.key;
  resolving.value = !!id;
  if (!id) { url.value = ''; return; }
  const result = await resolveAssetUrls([id], owner, store.resolvePortrait);
  if (revision === epoch) {
    url.value = result.urls[id] || '';
    resolving.value = false;
  }
}
watch(() => [props.imageId, store.app.key], () => { url.value = ''; plain.value = false; retried = false; void resolve(); }, { immediate: true });
function renew() {
  if (props.sample && !plain.value && url.value && new URL(url.value, location.href).origin !== location.origin) {
    plain.value = true;
    return;
  }
  if (!props.imageId || retried) { url.value = ''; return; }
  retried = true; invalidateAssetUrl(props.imageId, store.app.key, url.value); void resolve();
}
onBeforeUnmount(() => { epoch++; });
</script>
<template><div v-if="url || resolving" class="conversation-background-clip" :data-presentation-ready="resolving ? 'false' : undefined" :class="{ 'full-window': fullWindow }" aria-hidden="true"><img v-if="url" :key="url + plain" :crossorigin="sample && !plain ? 'anonymous' : undefined" class="conversation-background" :class="{ 'full-window': fullWindow }" :src="url" alt="" @load="loaded" @error="renew" /></div></template>
<style scoped>
.conversation-background-clip { position: absolute; inset: 0; z-index: -1; overflow: hidden; pointer-events: none; border-radius: inherit; }
.conversation-background-clip.full-window { z-index: -2; }
.conversation-background { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: center; opacity: .18; pointer-events: none; border-radius: inherit; }
.conversation-background.full-window { opacity: 1; filter: brightness(var(--scene-brightness, 1)) blur(var(--scene-blur, 0px)); transform: scale(var(--scene-scale, 1)); }
</style>
