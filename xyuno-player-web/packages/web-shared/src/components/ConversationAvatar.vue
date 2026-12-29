<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import * as store from '../store';
import Artwork from './Artwork.vue';
import { readArtworkPreferences } from '../services/authoring-artwork';
import { avatarImage } from '../services/avatar-images';
import type { RoleArtwork } from '../../../contracts/types';
const props = defineProps<{ roleId?: string; imageId?: string; cover?: string; name: string; artwork?: RoleArtwork }>();
const localAvatar = ref('');
const source = ref('');
const pending = ref(false);
const placeholder = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
let epoch = 0;
function clear() { if (localAvatar.value) URL.revokeObjectURL(localAvatar.value); localAvatar.value = ''; }
watch(() => [store.app.key, props.roleId, props.imageId, props.artwork, props.cover], async (next, old) => {
  const current = ++epoch;
  if (next[0] !== old?.[0] || next[1] !== old?.[1]) { clear(); source.value = ''; }
  clearTimeout(timer);
  placeholder.value = false;
  pending.value = true;
  timer = setTimeout(() => { placeholder.value = true; }, 200);
  const account = typeof store.businessClient === 'function' ? store.businessClient()?.account?.account_id : '';
  let blobUrl = '';
  try {
    if (account && props.roleId && props.artwork === undefined) {
      const preference = await readArtworkPreferences(`${account}:${props.roleId}`).catch(() => undefined);
      if (current !== epoch) return;
      if (preference?.avatar && (preference.origin !== 'cover' || preference.coverId === props.imageId)) {
        blobUrl = URL.createObjectURL(preference.avatar);
        const image = new Image();
        image.src = blobUrl;
        await image.decode();
      }
    }
    const id = props.artwork?.avatar?.imageId || props.imageId;
    const result = blobUrl || (id ? avatarImage(id) : props.cover || '');
    const url = typeof result === 'string' ? result : await result;
    if (current !== epoch) return;
    clear();
    localAvatar.value = blobUrl;
    source.value = url || props.cover || '';
  } catch {
    if (current === epoch) source.value ||= props.cover || '';
  } finally {
    if (blobUrl && blobUrl !== localAvatar.value) URL.revokeObjectURL(blobUrl);
    if (current === epoch) { clearTimeout(timer); pending.value = false; }
  }
}, { immediate: true, deep: true });
onBeforeUnmount(() => { epoch++; clearTimeout(timer); clear(); });
</script>
<template>
  <span class="conversation-avatar" :class="{ 'avatar-placeholder': !source && pending && placeholder }">
    <Artwork v-if="source || !pending" :src="source" :crop="artwork?.avatar?.crop" :aspect="1" :name="name" />
  </span>
</template>
<style scoped>
.conversation-avatar { display: block; width: 100%; height: 100%; border-radius: 999px; overflow: hidden; }
.avatar-placeholder { background: var(--line); }
.conversation-avatar > img, .conversation-avatar :deep(.artwork), .conversation-avatar :deep(.artwork img) { display: block; width: 100%; height: 100%; object-fit: cover; object-position: center; }
/* A compact avatar cannot contain the cover placeholder's 60px layout and
   caption: the clipped caption leaves text fragments at the circular edge. */
.conversation-avatar :deep(.artwork-fallback) { min-height: 0; gap: 0; }
.conversation-avatar :deep(.artwork-fallback > small) { display: none; }
</style>
