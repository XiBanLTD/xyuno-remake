<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useCoverVisibility } from '../services/cover-visibility';
import { artworkStyle } from '../../../contracts/runtime/artwork-crop.mjs';
import type { ArtworkCrop } from '../../../contracts/types';
import { app, resolvePortrait } from '../store';
import { defaultArtworkImage } from '../services/default-artwork';
import { imageTone, type ImageTone } from '../image-tone';
const props = defineProps<{ src?: string; imageId?: string; name?: string; crop?: ArtworkCrop; aspect?: number; defer?: boolean }>();
const frame = ref<HTMLElement>();
const coverReady = useCoverVisibility(frame, () => !!props.defer);
const fallbackImage = computed(() => defaultArtworkImage(app.data.preferences));
const width = ref(0), height = ref(0), image = ref<HTMLImageElement>(), canvas = ref<HTMLCanvasElement>();
const style = computed(() => props.aspect ? artworkStyle(width.value, height.value, props.aspect, props.crop) : {});
const motion = window.matchMedia('(prefers-reduced-motion: reduce)'), motionPaused = ref(motion.matches);
const still = computed(() => motionPaused.value || app.data.preferences.reducedMotion);
const updateMotion = () => { motionPaused.value = motion.matches; };
watch(still, () => void nextTick(freeze));
motion.addEventListener('change', updateMotion);
onBeforeUnmount(() => { revision++; motion.removeEventListener('change', updateMotion); });
function freeze() {
  if (!still.value || !image.value?.naturalWidth || !canvas.value) return;
  const scale = Math.min(1, 1024 / Math.max(image.value.naturalWidth, image.value.naturalHeight));
  canvas.value.width = image.value.naturalWidth * scale; canvas.value.height = image.value.naturalHeight * scale;
  canvas.value.getContext('2d')?.drawImage(image.value, 0, 0, canvas.value.width, canvas.value.height);
}
const resolved = ref(''),
  failed = ref(false);
const resolving = ref(false);
const tone = ref<ImageTone>('dark');
let revision = 0;
watch(
  () => [coverReady.value, props.src, props.imageId],
  async () => {
    const current = ++revision;
    if (!coverReady.value) return;
    resolving.value = !!props.imageId;
    failed.value = false;
    resolved.value = props.src || '';
    tone.value = resolved.value ? 'dark' : 'light';
    if (props.imageId) {
      try {
        const url = await resolvePortrait(props.imageId);
        if (current === revision) resolved.value = url || props.src || '';
      } catch {} finally { if (current === revision) resolving.value = false; }
    }
  },
  { immediate: true },
);
function setTone(event: Event) {
  width.value = (event.currentTarget as HTMLImageElement).naturalWidth;
  height.value = (event.currentTarget as HTMLImageElement).naturalHeight;
  void nextTick(freeze);
  const next = imageTone(event.currentTarget as HTMLImageElement);
  if (next) tone.value = next;
}
</script>
<template>
  <span ref="frame" class="artwork" :class="{ 'artwork-framed': aspect }" :data-tone="resolved && !failed ? tone : 'light'" :data-presentation-ready="resolving ? 'false' : undefined"
    ><img
      ref="image"
      v-if="resolved && !failed"
      :src="resolved"
      :alt="name || ''"
      :style="style"
      :class="{ 'artwork-motion-paused': still }"
      loading="lazy"
      width="2"
      height="3"
      @load="setTone"
      @error="failed = true"
    /><canvas v-if="resolved && !failed && still" ref="canvas" :style="style" role="img" :aria-label="name || '图片静帧'" /><span v-if="coverReady && (!resolved || failed)" class="artwork-fallback" aria-hidden="true"
      ><img class="default-artwork-image" :src="fallbackImage" alt="" /></span
    ></span
  >
</template>
<style scoped>
.default-artwork-image { display: block; width: 100%; height: 100%; object-fit: cover; }
.artwork-framed { display: block; position: relative; width: 100%; height: 100%; overflow: hidden; }
.artwork-motion-paused { visibility: hidden; }
.artwork > canvas { width: 100%; height: 100%; object-fit: cover; }
</style>
