<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import * as store from '../store';
import { resolveAssetUrls, invalidateAssetUrl } from '../services/presentation-assets';
import { imageTone } from '../image-tone';
const props = defineProps<{ imageId?: string; fullWindow?: boolean }>();
const emit = defineEmits<{ tone: [value: 'light' | 'dark'] }>();
function loaded(event: Event) { emit('tone', imageTone(event.currentTarget as HTMLImageElement) || 'dark'); }
const url = ref('');
let epoch = 0, retried = false;
async function resolve() {
  const revision = ++epoch, id = props.imageId, owner = store.app.key;
  if (!id) { url.value = ''; return; }
  const result = await resolveAssetUrls([id], owner, store.resolvePortrait);
  if (revision === epoch) url.value = result.urls[id] || '';
}
watch(() => [props.imageId, store.app.key], () => { url.value = ''; retried = false; void resolve(); }, { immediate: true });
function renew() {
  if (!props.imageId || retried) { url.value = ''; return; }
  retried = true; invalidateAssetUrl(props.imageId, store.app.key, url.value); void resolve();
}
onBeforeUnmount(() => { epoch++; });
</script>
<template><div v-if="url" class="conversation-background-clip" :class="{ 'full-window': fullWindow }" aria-hidden="true"><img class="conversation-background" :class="{ 'full-window': fullWindow }" :src="url" alt="" @load="loaded" @error="renew" /></div></template>
<style scoped>
.conversation-background-clip { position: absolute; inset: 0; z-index: -1; overflow: hidden; pointer-events: none; border-radius: inherit; }
.conversation-background-clip.full-window { z-index: -2; }
.conversation-background { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: center; opacity: .18; pointer-events: none; border-radius: inherit; }
.conversation-background.full-window { opacity: 1; filter: brightness(var(--scene-brightness, 1)) blur(var(--scene-blur, 0px)); transform: scale(var(--scene-scale, 1)); }
</style>
