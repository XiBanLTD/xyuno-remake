<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { app, businessClient, sessionFor, uploadPortrait } from '../store';
import { validateCover } from '../services/authoring-artwork';
import Icon from './Icon.vue';
import type { ConversationAppearance } from '../services/conversation-appearance';
import ConversationBackground from './ConversationBackground.vue';
import { useXyunoAnchors } from '../services/xyuno-context';
const anchor = useXyunoAnchors();
const props = defineProps<{ modelValue: ConversationAppearance; hasImage: boolean; imageId?: string; sessionId?: string; authorBackground?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: ConversationAppearance] }>();
const root = ref<HTMLElement>(), trigger = ref<HTMLButtonElement>(), open = ref(false);
const panel = ref<HTMLElement>(), popoverTarget = ref<HTMLElement>();
const uploadInput = ref<HTMLInputElement>(), uploading = ref(false), uploadError = ref('');
const committing = ref(false);
let uploadEpoch = 0;
watch(() => [props.sessionId, app.key], () => { uploadEpoch++; uploading.value = false; committing.value = false; open.value = false; uploadError.value = ''; });
onBeforeUnmount(() => { uploadEpoch++; });
async function background(file: File | null) {
  const session = sessionFor(props.sessionId), client = businessClient(), owner = app.key, epoch = uploadEpoch;
  if (!props.sessionId || props.authorBackground || !session || !client || uploading.value) return;
  uploading.value = true; uploadError.value = '';
  const current = () => epoch === uploadEpoch && owner === app.key && client === businessClient();
  try {
    if (file) { validateCover(file); if (!['image/jpeg','image/png','image/webp'].includes(file.type)) throw new Error('请选择 JPG、PNG 或 WebP 图片。'); }
    const revision = session.appearanceRevision || 0;
    const asset = file ? await uploadPortrait(file) : undefined;
    if (!current()) return;
    committing.value = true;
    const result = await client.write(`/conversations/${client.conversation(session).id}/appearance`, 'PATCH', { revision, background_asset_id: asset?.id || null });
    if (!current()) return;
    session.appearance = result.appearance; session.appearanceRevision = result.appearance_revision;
    Object.assign(client.conversation(session), result);
  } catch (error) { if (current()) uploadError.value = (error as Error).message + ' 原背景已保留。'; }
  finally { if (current()) { uploading.value = false; committing.value = false; } }
}
function selectBackground(event: Event) { const input = event.target as HTMLInputElement, file = input.files?.[0]; input.value = ''; if (file) void background(file); }
function update(patch: Partial<ConversationAppearance>) {
  if (props.hasImage) emit('update:modelValue', { ...props.modelValue, ...patch });
}
function close(focus = false) {
  if (committing.value) return;
  uploadEpoch++; uploading.value = false;
  open.value = false; if (focus) trigger.value?.focus();
}
function outside(event: Event) { if (root.value && !root.value.contains(event.target as Node) && !panel.value?.contains(event.target as Node)) close(); }
function focusout(event: FocusEvent) { if (event.relatedTarget && !root.value?.contains(event.relatedTarget as Node) && !panel.value?.contains(event.relatedTarget as Node)) close(); }
function keydown(event: KeyboardEvent) { if (event.key === 'Escape' && open.value) { event.stopPropagation(); close(true); } }
// Works in the preview's owner document as well as the live page.
let doc: Document | undefined;
onMounted(() => { doc = root.value?.ownerDocument; popoverTarget.value = root.value?.closest<HTMLElement>('.conversation-surface') || undefined; doc?.addEventListener('pointerdown', outside); });
onBeforeUnmount(() => doc?.removeEventListener('pointerdown', outside));
</script>
<template>
  <div ref="root" class="scene-control" @keydown="keydown" @focusout="focusout">
    <button ref="trigger" type="button" class="icon-button xyuno-appearance-toggle" aria-label="背景效果" :aria-expanded="open" @click="open ? close() : open = true"><Icon name="sun" /></button>
    <Teleport v-if="popoverTarget" :to="popoverTarget">
    <section v-if="open" v-bind="anchor('bg-panel')" ref="panel" class="scene-popover glass" aria-label="背景效果调节" @keydown="keydown" @focusout="focusout">
      <button type="button" class="scene-close icon-button" aria-label="关闭背景效果" :disabled="committing" @click="close(true)"><Icon name="close" :size="18" /></button>
      <label class="scene-slider" :class="{ 'is-disabled': !hasImage }"><span>背景亮度 <span class="scene-value">{{ modelValue.brightness }}</span></span><input aria-label="背景亮度" type="range" min="0" max="130" step="1" :disabled="!hasImage" :value="modelValue.brightness" @input="update({ brightness: Number(($event.target as HTMLInputElement).value) })" /></label>
      <label class="scene-slider" :class="{ 'is-disabled': !hasImage }"><span>毛玻璃 <span class="scene-value">{{ modelValue.blur }}</span></span><input aria-label="毛玻璃" type="range" min="0" max="20" step="1" :disabled="!hasImage" :value="modelValue.blur" @input="update({ blur: Number(($event.target as HTMLInputElement).value) })" /></label>
      <div v-if="hasImage" class="scene-source-preview" aria-label="作品背景预览">
        <span class="scene-thumbnail"><ConversationBackground :image-id="imageId" full-window /></span><span>作品背景</span>
      </div>
      <p v-if="!hasImage" class="muted">上传背景图后可调整</p>
      <div v-if="sessionId && !authorBackground" class="stack">
        <input ref="uploadInput" type="file" accept="image/jpeg,image/png,image/webp" hidden aria-label="上传会话背景" @change="selectBackground" />
        <button type="button" class="button" :disabled="uploading" @click="uploadInput?.click()">{{ uploading ? '正在上传…' : hasImage ? '替换背景' : '上传背景' }}</button>
        <button v-if="hasImage" type="button" class="button quiet" :disabled="uploading" @click="background(null)">恢复默认</button>
        <p v-if="uploadError" role="alert" class="form-error">{{ uploadError }}</p>
      </div>
    </section>
    </Teleport>
  </div>
</template>
<style scoped>
.scene-control { position: relative; }
.scene-popover.scene-popover { position: absolute; z-index: 20; top: calc(env(safe-area-inset-top, 0px) + 65px); right: 3.3%; width: min(252px, 90%); max-height: calc(100% - 80px); overflow-y: auto; overscroll-behavior: contain; padding: 13px; border-radius: 23px; background: color-mix(in srgb, var(--paper) 48%, transparent); backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px); color: var(--ink); }
.scene-close { position: absolute; top: 0; right: 0; width: 44px; height: 44px; background: transparent; }
.scene-slider:first-of-type > span { padding-right: 26px; }
.scene-slider > span { display: flex; align-items: center; justify-content: space-between; font-size: var(--text-13); font-weight: 500; }
.scene-source-preview { display: grid; grid-template-columns: 30% 1fr; align-items: center; gap: 8px; padding-block: 8px; font-size: var(--text-12); }
.scene-thumbnail { display: grid; place-items: center; position: relative; isolation: isolate; width: 100%; aspect-ratio: 1.5; border-radius: 14px; overflow: hidden; --scene-brightness: 1; --scene-blur: 0px; --scene-scale: 1; }
.scene-slider { display: grid; gap: 5px; padding-block: 8px; }
.scene-value { font-size: var(--text-12); font-weight: 400; color: var(--muted); }
.scene-slider input { width: 100%; min-height: 32px; accent-color: var(--accent); padding: 0; }
.scene-slider.is-disabled { color: var(--muted); }
.scene-slider input:disabled { accent-color: var(--muted); cursor: not-allowed; }
.scene-popover .scene-slider input:disabled::-webkit-slider-thumb { background: var(--paper); border-color: var(--muted); box-shadow: none; }
.scene-popover .scene-slider input:disabled::-moz-range-thumb { background: var(--paper); border-color: var(--muted); box-shadow: none; }
.scene-popover .muted { font-size: var(--text-12); }
</style>
