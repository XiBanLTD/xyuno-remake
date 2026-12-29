<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { CircleHelp, LoaderCircle } from '@lucide/vue';
import type { RoleCard, ArtworkCrop } from '../../../contracts/types';
import * as store from '../store';
import RoleCardView from './RoleCard.vue';
import Artwork from './Artwork.vue';
import HelpHint from './HelpHint.vue';
import AvatarCropDialog from './AvatarCropDialog.vue';
import { validateCover } from '../services/authoring-artwork';
const props = defineProps<{ role: RoleCard; busy: boolean }>();
const emit = defineEmits<{ busy: [value: boolean]; changed: [] }>();
const uploadError = ref(''), uploading = ref(false), uploadHelpOpen = ref(false);
const cropSource = shallowRef<Blob>(), cropMode = ref<'cover' | 'avatar'>('cover');
const cropInitial = ref<ArtworkCrop>(), cropOrigin = ref<'cover' | 'manual'>('cover'), cropAssetId = ref('');
const coverInput = ref<HTMLInputElement>(), uploadHelpTrigger = ref<HTMLElement>();
const preview = ref<HTMLElement>();
const previewRole = computed(() => props.role);
const avatar = computed(() => props.role.artwork?.avatar);
let epoch = 0, alive = true;
watch(() => [store.app.key, props.role.id], () => { epoch++; cropSource.value = undefined; uploadError.value = ''; uploading.value = false; emit('busy', false); });
function select(event: Event, mode: 'cover' | 'avatar') {
  const input = event.target as HTMLInputElement, file = input.files?.[0]; input.value = '';
  if (!file || props.busy) return;
  uploadError.value = '';
  try { validateCover(file); } catch (error) { uploadError.value = (error as Error).message; return; }
  cropSource.value = file; cropMode.value = mode; cropInitial.value = undefined;
  cropAssetId.value = ''; cropOrigin.value = 'manual';
}
async function confirm(source: Blob, crop: ArtworkCrop, uploaded?: File) {
  if (uploading.value || !cropSource.value) return;
  const version = epoch, owner = store.app.key, role = props.role, mode = cropMode.value;
  const current = () => alive && version === epoch && owner === store.app.key && props.role === role;
  uploading.value = true; emit('busy', true); uploadError.value = '';
  try {
    const result = mode === 'avatar' && !uploaded && cropAssetId.value
      ? { id: cropAssetId.value, url: '' }
      : await store.uploadPortrait(new File([source], 'artwork', { type: source.type }));
    if (!current()) return;
    if (mode === 'cover') {
      role.cover = result.url; role.imageId = result.id;
      role.artwork = { ...role.artwork, cover: crop };
      cropSource.value = source; cropMode.value = 'avatar'; cropInitial.value = undefined;
      cropAssetId.value = result.id; cropOrigin.value = 'cover';
    } else {
      role.artwork = { ...role.artwork, avatar: { imageId: result.id, crop, origin: uploaded ? 'manual' : cropOrigin.value } };
      cropSource.value = undefined;
    }
    emit('changed');
  } catch (error) { if (current()) uploadError.value = (error as Error).message; }
  finally { if (current()) { uploading.value = false; emit('busy', false); } }
}
function focusPreview() { preview.value?.scrollIntoView({ block: 'center' }); preview.value?.focus(); }
defineExpose({ focusPreview });
onBeforeUnmount(() => { alive = false; epoch++; emit('busy', false); });
</script>

<template>
  <div class="artwork-editor" :aria-busy="uploading">
    <div class="artwork-tools">
      <div class="artwork-upload-row">
        <button type="button" class="button artwork-cover-picker" :disabled="busy" @click="coverInput?.click()">{{ role.cover || role.imageId ? '更换封面' : '上传封面' }}</button>
        <div class="artwork-upload-help">
          <span class="artwork-formats">支持 JPG / PNG / GIF / WebP</span>
          <button ref="uploadHelpTrigger" type="button" class="artwork-help-trigger" aria-label="查看图片上传限制" :aria-expanded="uploadHelpOpen" :aria-describedby="uploadHelpOpen ? 'artwork-upload-help-detail' : undefined" aria-controls="artwork-upload-help-detail" @click="uploadHelpOpen = !uploadHelpOpen"><CircleHelp :size="13" aria-hidden="true" /></button>
          <HelpHint v-if="uploadHelpOpen" id="artwork-upload-help-detail" :anchor="uploadHelpTrigger" @close="uploadHelpOpen = false">封面、头像和动图均最大 5 MB；遮罩取景保留原图与动画。动态图最多 60 帧、30 秒，总像素不超过 3200 万。</HelpHint>
        </div>
      </div>
      <input ref="coverInput" class="artwork-file" type="file" accept="image/jpeg,image/png,image/webp,image/gif" aria-label="上传角色封面" :disabled="busy" @change="select($event, 'cover')" />
      <p v-if="uploading" role="status" class="artwork-progress"><LoaderCircle :size="18" aria-hidden="true" />正在上传并处理图片…</p>
      <p v-if="uploadError && !cropSource" class="advanced-error" role="alert">{{ uploadError }}</p>
      <div class="artwork-holo"><span id="artwork-holo-label">动态全息</span><button type="button" class="switch" role="switch" aria-labelledby="artwork-holo-label" :aria-checked="role.artwork?.holo !== false" :disabled="busy" @click="role.artwork = { ...role.artwork, holo: role.artwork?.holo === false }"><span /></button></div>
    </div>
    <div ref="preview" class="artwork-live-preview" tabindex="-1" aria-label="卡面实时预览">
      <RoleCardView v-if="role.cover || role.imageId || avatar?.imageId" :role="previewRole" :holo="role.artwork?.holo !== false" preview variant="shelf">
        <template #portrait><Artwork class="artwork-preview-avatar" :src="avatar ? undefined : role.cover" :image-id="avatar?.imageId || role.imageId" :crop="avatar?.crop" :aspect="1" name="作品头像" /></template>
      </RoleCardView>
      <div v-else class="artwork-preview-empty" style="width:100%;min-width:0;box-sizing:border-box"><span>上传封面后在这里看卡面</span></div>
    </div>
    <AvatarCropDialog v-if="cropSource" :key="cropMode" :source="cropSource" :initial="cropInitial" :mode="cropMode" preserve-source :saving="uploading" :save-error="uploadError" @cancel="cropSource = undefined; uploadError = ''" @confirm="confirm" />
  </div>
</template>

<style scoped>
.artwork-editor { display: grid; grid-template-columns: minmax(0, 1fr); gap: 13px; width: 100%; min-width: 0; }
.artwork-tools { display: grid; gap: 9px; min-width: 0; }
.artwork-upload-row { display: flex; flex-wrap: nowrap; align-items: center; gap: 5px; min-width: 0; }
.artwork-upload-row .artwork-cover-picker { min-height: 36px; height: 36px; padding: 0 13px; font-size: var(--text-13); flex: none; }
:root[data-theme='dark'] .artwork-upload-row .artwork-cover-picker { --secondary-lit: max(0%, calc(var(--sheet-button-lit) - 25%)); }
.artwork-file { display: none; }
.artwork-upload-help { position: relative; display: flex; align-items: center; gap: 3px; min-width: 0; white-space: nowrap; color: var(--muted); font-size: var(--text-12); }
.artwork-formats { min-width: 0; overflow-x: auto; }
.artwork-help-trigger { display: grid; place-items: center; position: relative; min-width: 13px; min-height: 24px; padding: 0; border: 0; background: transparent; color: var(--accent); }
.artwork-help-trigger :deep(svg) { width: 13px; height: 13px; flex: none; }
.artwork-help-trigger::after { content: ''; position: absolute; inset: -10px -5px; }
.artwork-holo { white-space: nowrap; display: flex; align-items: center; justify-content: space-between; gap: 9px; min-height: 44px; font-size: var(--text-13); }
.artwork-holo .switch[aria-checked='true'] { background: var(--accent); border-color: var(--accent); }
.artwork-live-preview { width: 100%; max-width: 280px; min-width: 0; justify-self: center; }
.artwork-live-preview:focus-visible { outline: 1px solid var(--accent); }
.artwork-live-preview :deep(.role-card) { width: 100%; aspect-ratio: 3 / 4; }
.artwork-preview-avatar { display: block; width: 36px; height: 36px; border-radius: 999px; object-fit: cover; margin-bottom: 5px; }
.artwork-preview-empty { display: grid; place-items: center; aspect-ratio: 3 / 4; padding: 13px; border-radius: 23px; border: .5px solid var(--line); color: var(--muted); font-size: var(--text-13); text-align: center; }
.artwork-progress { display: flex; gap: 5px; margin: 0; color: var(--accent); font-size: var(--text-13); }
</style>
