<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { app, resolvePortrait } from '../store';
import { coverKey, invalidateCover, loadCover } from '../services/role-cover';
import Icon from './Icon.vue';
const props = defineProps<{ imageId?: string; name?: string; preview?: string }>();
const source = ref('');
let epoch = 0, retried = false;
let cacheKey = '';
async function load() {
  const attempt = ++epoch, owner = app.key;
  source.value = props.preview || '';
  if (!props.imageId || props.preview) return;
  const id = props.imageId;
  cacheKey = coverKey(owner, id, '');
  try {
    const { url } = await loadCover(cacheKey, () => resolvePortrait(id));
    if (attempt === epoch && owner === app.key) source.value = url;
  } catch { /* Keep the default avatar when a private asset is unavailable. */ }
}
watch(() => [app.key, props.imageId, props.preview], () => { retried = false; void load(); }, { immediate: true });
function failed() { invalidateCover(cacheKey, source.value); source.value = ''; if (!retried) { retried = true; void load(); } }
onBeforeUnmount(() => epoch++);
</script>
<template><span class="player-avatar" role="img" :aria-label="(name || '玩家') + '的头像'"><img v-if="source" :src="source" alt="" @error="failed" /><Icon v-else name="user" :size="20" /></span></template>
<style scoped>
.player-avatar { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 100%; height: 100%; overflow: hidden; border-radius: 999px; background: var(--surface); color: var(--muted); }
.player-avatar img { width: 100%; height: 100%; object-fit: cover; }
</style>
