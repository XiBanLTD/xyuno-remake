<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import * as store from '../store';
import type { RoleCard } from '../../../contracts/types';
import { validateCover } from '../services/authoring-artwork';
const props = defineProps<{ role: RoleCard; busy: boolean }>();
const emit = defineEmits<{ uploading: [value: boolean] }>();
const input = ref<HTMLInputElement>();
const url = ref(''), error = ref(''), dimensions = ref(''), uploading = ref(false), retry = ref<File>();
let epoch = 0, alive = true;
const owner = computed(() => store.app.key);
watch(() => [owner.value, props.role.id, props.role.backgroundImageId], async () => {
  const revision = ++epoch;
  url.value = ''; error.value = ''; dimensions.value = ''; retry.value = undefined;
  uploading.value = false; emit('uploading', false);
  if (!props.role.backgroundImageId) return;
  try { const resolved = await store.resolvePortrait(props.role.backgroundImageId); if (alive && revision === epoch) url.value = resolved; }
  catch { if (alive && revision === epoch) error.value = '背景图片加载失败，请重试。'; }
}, { immediate: true });
async function upload(file: File) {
  if (props.busy || uploading.value) return;
  error.value = '';
  try { validateCover(file); } catch (e) { error.value = (e as Error).message; return; }
  retry.value = file; uploading.value = true; emit('uploading', true);
  const revision = epoch, role = props.role;
  try {
    const result = await store.uploadPortrait(file);
    if (!alive || revision !== epoch) return;
    role.backgroundImageId = result.id;
    url.value = result.url; retry.value = undefined;
  } catch (e) { if (alive && revision === epoch) error.value = (e as Error).message; }
  finally { if (alive && revision === epoch) { uploading.value = false; emit('uploading', false); } }
}
function choose(event: Event) {
  const input = event.target as HTMLInputElement, file = input.files?.[0]; input.value = '';
  if (file) void upload(file);
}
onBeforeUnmount(() => { alive = false; epoch++; emit('uploading', false); });
</script>
<template>
  <div class="story-background" :aria-busy="uploading">
    <span class="field-label">背景图片</span>
    <div class="background-row">
      <img v-if="url" :src="url" alt="会话背景预览" @load="dimensions = ($event.target as HTMLImageElement).naturalWidth + ' × ' + ($event.target as HTMLImageElement).naturalHeight" />
      <span v-if="dimensions" class="advanced-help">{{ dimensions }}</span>
      <button type="button" class="button background-upload" :disabled="busy || uploading" @click="input?.click()">{{ role.backgroundImageId ? '更换' : '上传图片' }}</button><input ref="input" hidden type="file" accept="image/jpeg,image/png,image/webp,image/gif" aria-label="上传背景图片" :disabled="busy || uploading" @change="choose" />
      <button v-if="role.backgroundImageId" type="button" class="button background-delete" :disabled="busy || uploading" @click="role.backgroundImageId = ''">删除</button>
    </div>
    <small class="advanced-help">1 张，最大 5 MB；上传后铺满聊天会话背景。</small>
    <p v-if="uploading" role="status">正在上传…</p>
    <p v-if="error" class="advanced-error" role="alert">{{ error }}</p>
    <button v-if="error && retry" class="button" type="button" :disabled="busy || uploading" @click="upload(retry)">重试上传</button>
  </div>
</template>
<style scoped>
.story-background { display: grid; gap: 2cqi; }
.field-label { font-size: var(--text-13); font-weight: 500; }
.background-row { display: flex; flex-wrap: nowrap; align-items: center; gap: 8px; }
.story-background .background-row .button { height: 36px; min-height: 36px; border-radius: 14px; display: inline-flex; align-items: center; justify-content: center; padding: 0 11px; font-size: var(--text-13); font-weight: 500; white-space: nowrap; flex: none; }
.story-background .background-row .background-delete { color: var(--danger-text); }
.background-row .advanced-help { min-width: 0; }
.background-row img { width: 18%; aspect-ratio: 1; object-fit: cover; border-radius: 13px; }
</style>
