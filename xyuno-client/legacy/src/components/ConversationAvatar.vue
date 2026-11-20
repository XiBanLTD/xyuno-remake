<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import * as store from '../store';
import Artwork from './Artwork.vue';
import { readArtworkPreferences } from '../services/authoring-artwork';
import type { RoleArtwork } from '../types';
const props = defineProps<{ roleId?: string; imageId?: string; cover?: string; name: string; artwork?: RoleArtwork }>();
const localAvatar = ref('');
let epoch = 0;
function clear() { if (localAvatar.value) URL.revokeObjectURL(localAvatar.value); localAvatar.value = ''; }
watch(() => [store.app.key, props.roleId, props.imageId, props.artwork], async () => {
  const current = ++epoch;
  clear();
  const account = typeof store.businessClient === 'function' ? store.businessClient()?.account?.account_id : '';
  if (!account || !props.roleId || props.artwork !== undefined) return;
  try {
    const preference = await readArtworkPreferences(`${account}:${props.roleId}`);
    if (current !== epoch || !preference?.avatar || (preference.origin === 'cover' && preference.coverId !== props.imageId)) return;
    localAvatar.value = URL.createObjectURL(preference.avatar);
  } catch { /* Missing local preferences fall back to a centered cover crop. */ }
}, { immediate: true, deep: true });
onBeforeUnmount(() => { epoch++; clear(); });
</script>
<template><span class="conversation-avatar"><Artwork v-if="artwork?.avatar" :image-id="artwork.avatar.imageId" :crop="artwork.avatar.crop" :aspect="1" :name="name" /><Artwork v-else-if="localAvatar" :src="localAvatar" :aspect="1" :name="name" /><Artwork v-else :src="cover" :image-id="imageId" :aspect="1" :name="name" /></span></template>
<style scoped>
.conversation-avatar { display: block; width: 100%; height: 100%; border-radius: 999px; overflow: hidden; }
.conversation-avatar > img, .conversation-avatar :deep(.artwork), .conversation-avatar :deep(.artwork img) { display: block; width: 100%; height: 100%; object-fit: cover; object-position: center; }
/* A compact avatar cannot contain the cover placeholder's 60px layout and
   caption: the clipped caption leaves text fragments at the circular edge. */
.conversation-avatar :deep(.artwork-fallback) { min-height: 0; gap: 0; }
.conversation-avatar :deep(.artwork-fallback > small) { display: none; }
</style>
