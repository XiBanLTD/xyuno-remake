<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { Heart } from '@lucide/vue';
withDefaults(defineProps<{ count: number; liked?: boolean; name?: string; disabled?: boolean }>(), { name: '' });
const emit = defineEmits<{ like: [cancel: boolean] }>();
const held = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
let origin: { x: number; y: number } | undefined;
function stop() { clearTimeout(timer); origin = undefined; }
function down(event: PointerEvent) {
  if (event.button !== 0) return;
  held.value = false; origin = { x: event.clientX, y: event.clientY };
  timer = setTimeout(() => { held.value = true; emit('like', true); }, 600);
}
function move(event: PointerEvent) {
  if (origin && Math.hypot(event.clientX-origin.x,event.clientY-origin.y)>10) { held.value = true; stop(); }
}
function click(event: MouseEvent) {
  if (held.value && event.detail !== 0) { held.value = false; return; }
  emit('like', false);
}
onBeforeUnmount(stop);
</script>
<template>
  <button type="button" class="publication-like" :class="{ liked }" :disabled="disabled"
    :aria-label="'点赞' + name + '，' + count + ' 次；长按或按 Delete 取消自己的全部点赞'"
    :aria-pressed="!!liked" title="点击 +1，长按取消自己的全部点赞"
    @pointerdown="down" @pointermove="move" @pointerup="stop" @pointercancel="stop" @pointerleave="stop"
    @contextmenu.prevent @click.stop="click" @keydown.delete.prevent.stop="emit('like', true)">
    <Heart :size="18" aria-hidden="true" /><span>{{ count }}</span>
  </button>
</template>
<style scoped>
.publication-like.publication-like { display: inline-flex; flex-direction: column; align-items: center; justify-content: center; gap: 0; min-width: 44px; min-height: 44px; padding: .25em; color: inherit; font-size: var(--text-12); font-weight: 600; line-height: 1.5; touch-action: manipulation; user-select: none; -webkit-touch-callout: none; }
.publication-like.publication-like:not(.glass) { background: transparent; }
.publication-like.publication-like.liked { color: inherit; }
.publication-like.publication-like svg { flex: none; fill: none; color: var(--like-accent, var(--accent)); }
.publication-like.publication-like.liked svg { fill: currentColor; }
.publication-like span { font-variant-numeric: tabular-nums; }
.publication-like:active { opacity: .7; }
</style>
