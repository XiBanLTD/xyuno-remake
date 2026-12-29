<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, reactive, ref } from 'vue';
import { cropAvatar, validateCover, type AvatarCrop } from '../services/authoring-artwork';
import { artworkRect } from '../../../contracts/runtime/artwork-crop.mjs';
import '../styles/avatar-crop.css';
const props = defineProps<{ source: Blob; initial?: AvatarCrop; mode?: 'cover' | 'avatar'; preserveSource?: boolean; saving?: boolean; saveError?: string }>();
const emit = defineEmits<{ cancel: []; confirm: [blob: Blob, crop: AvatarCrop, uploadedSource?: File] }>();
const dialog = ref<HTMLDialogElement>();
const image = ref<HTMLImageElement>();
const width = ref(0), height = ref(0), busy = ref(false), error = ref('');
const crop = reactive<AvatarCrop>({ ...(props.initial || { x: .5, y: .5, zoom: 1 }) });
const source = ref(URL.createObjectURL(props.source));
const uploadInput = ref<HTMLInputElement>();
let uploadedSource: File | undefined;
async function selectUpload(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || busy.value) return;
  error.value = '';
  try { validateCover(file); }
  catch (cause) { error.value = (cause as Error).message; return; }
  busy.value = true;
  const url = URL.createObjectURL(file);
  try {
    const candidate = new Image();
    candidate.src = url;
    await candidate.decode();
    if (!alive) { URL.revokeObjectURL(url); return; }
    URL.revokeObjectURL(source.value);
    source.value = url;
    uploadedSource = file;
    width.value = candidate.naturalWidth;
    height.value = candidate.naturalHeight;
    Object.assign(crop, { x: .5, y: .5, zoom: 1 });
  } catch {
    URL.revokeObjectURL(url);
    if (alive) error.value = '图片无法读取，请重新选择。';
  } finally { busy.value = false; }
}
const area = computed(() => artworkRect(width.value, height.value, props.mode === 'cover' ? .75 : 1, crop));
const frame = computed(() => ({
  left: `${area.value.x / width.value * 100}%`,
  top: `${area.value.y / height.value * 100}%`,
  width: `${area.value.width / width.value * 100}%`, height: `${area.value.height / height.value * 100}%`,
  borderRadius: props.mode === 'cover' ? '0' : '50%',
}));
let alive = true;
const pointers = new Map<number, { x: number; y: number }>();
let pinch: { distance: number; zoom: number } | undefined;
const distance = () => { const [a,b] = [...pointers.values()]; return a && b ? Math.hypot(a.x-b.x, a.y-b.y) : 0; };
function stop(event: PointerEvent) { pointers.delete(event.pointerId); drag = undefined; pinch = undefined; }
function zoomBy(amount: number) { if (!props.saving) crop.zoom = Math.max(1, Math.min(4, crop.zoom + amount)); }
function wheel(event: WheelEvent) { event.preventDefault(); zoomBy(-event.deltaY * .002); }
let drag: { pointer: number; x: number; y: number; left: number; top: number; scale: number } | undefined;
const clamp = (n: number) => Math.max(0, Math.min(1, n));
function start(event: PointerEvent) {
  if (busy.value || props.saving || !image.value || !width.value) return;
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  if (pointers.size === 2) { pinch = { distance: distance(), zoom: crop.zoom }; drag = undefined; return; }
  const rect = image.value.getBoundingClientRect();
  const scale = rect.width / width.value;
  if (!(event.target as HTMLElement).closest('.avatar-crop-frame')) {
    crop.x = clamp(((event.clientX - rect.left) / scale - area.value.width / 2) / (width.value - area.value.width || 1));
    crop.y = clamp(((event.clientY - rect.top) / scale - area.value.height / 2) / (height.value - area.value.height || 1));
  }
  drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, left: crop.x, top: crop.y, scale };
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}
function move(event: PointerEvent) {
  if (busy.value || props.saving) return;
  if (pointers.has(event.pointerId)) pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (pinch && pointers.size === 2) { crop.zoom = Math.max(1, Math.min(4, pinch.zoom * distance() / (pinch.distance || 1))); return; }
  if (!drag || event.pointerId !== drag.pointer) return;
  crop.x = clamp(drag.left + (event.clientX - drag.x) / drag.scale / (width.value - area.value.width || 1));
  crop.y = clamp(drag.top + (event.clientY - drag.y) / drag.scale / (height.value - area.value.height || 1));
}
function key(event: KeyboardEvent) {
  if (props.saving) return;
  if (['+', '=', '-'].includes(event.key)) { event.preventDefault(); zoomBy(event.key === '-' ? -.1 : .1); return; }
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const amount = event.shiftKey ? .1 : .02;
  if (event.key === 'ArrowLeft') crop.x = clamp(crop.x - amount);
  if (event.key === 'ArrowRight') crop.x = clamp(crop.x + amount);
  if (event.key === 'ArrowUp') crop.y = clamp(crop.y - amount);
  if (event.key === 'ArrowDown') crop.y = clamp(crop.y + amount);
}
async function confirm() {
  if (busy.value || props.saving || !width.value) return;
  busy.value = true; error.value = '';
  try {
    const blob = props.preserveSource ? uploadedSource || props.source : await cropAvatar(uploadedSource || props.source, { ...crop });
    if (alive) emit('confirm', blob, { ...crop }, uploadedSource);
  } catch { error.value = '无法裁剪这张图片，请重新选择。原头像未修改。'; }
  finally { busy.value = false; }
}
onMounted(() => dialog.value?.showModal());
onBeforeUnmount(() => { alive = false; dialog.value?.close(); URL.revokeObjectURL(source.value); });
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="avatar-crop-dialog glass" aria-labelledby="avatar-crop-title" @cancel.prevent="!saving && emit('cancel')">
      <form v-validate @submit.prevent="confirm">
        <h2 id="avatar-crop-title">{{ mode === 'cover' ? '框选封面' : '框选头像' }}</h2>
        <p id="avatar-crop-help">拖动取景框，双指或滚轮缩放。也可以用方向键、加减键和下方滑杆调整。</p>
        <div class="avatar-crop-stage" @pointerdown.prevent="start" @pointermove="move" @pointerup="stop" @pointercancel="stop" @wheel="wheel">
          <img ref="image" :src="source" alt="头像原图" draggable="false" @load="width = image!.naturalWidth; height = image!.naturalHeight" @error="error = '图片无法读取，请重新选择。'" />
          <div v-if="width" class="avatar-crop-frame" :style="frame" tabindex="0" role="group" :aria-label="mode === 'cover' ? '封面取景框' : '头像取景框'" aria-describedby="avatar-crop-help" @keydown="key"><span aria-hidden="true"></span></div>
        </div>
        <label>取景大小<input v-model.number="crop.zoom" type="range" min="1" max="4" step="0.02" :disabled="busy || saving" /></label>
        <label>水平位置<input v-model.number="crop.x" type="range" min="0" max="1" step="0.01" :disabled="busy || saving" /></label>
        <label>垂直位置<input v-model.number="crop.y" type="range" min="0" max="1" step="0.01" :disabled="busy || saving" /></label>
        <p v-if="error || saveError" role="alert" class="advanced-error">{{ error || saveError }}</p>
        <input ref="uploadInput" type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden aria-label="上传头像" @change="selectUpload" />
        <footer><button v-if="mode !== 'cover'" type="button" class="button avatar-upload-button" :disabled="busy || saving" @click="uploadInput?.click()">上传头像</button><button type="button" class="button" :disabled="saving" @click="emit('cancel')">取消</button><button type="submit" class="button primary" :disabled="busy || saving || !width">{{ busy || saving ? '正在处理…' : saveError ? '重试上传' : mode === 'cover' ? '确认封面' : '确认头像' }}</button></footer>
      </form>
    </dialog>
  </Teleport>
</template>

<style scoped>
.avatar-upload-button { margin-right: auto; }
.avatar-crop-dialog footer .button { flex: 0 0 auto; white-space: nowrap; }
</style>
