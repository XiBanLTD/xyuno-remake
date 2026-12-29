<script setup lang="ts">
import { onBeforeUnmount } from 'vue';
const props = withDefaults(defineProps<{ modelValue?: number; disabled?: boolean; label?: string }>(), { label: '年龄' });
const emit = defineEmits<{ 'update:modelValue': [value: number] }>();
let timer: ReturnType<typeof setTimeout> | undefined;
let repeated = false;
const value = () => props.modelValue ?? 18;
function change(delta: number) {
  if (!props.disabled) emit('update:modelValue', Math.max(1, Math.min(999, value() + delta)));
}
function stop() { clearTimeout(timer); }
function hold(event: PointerEvent, delta: number) {
  if (event.button !== 0 || props.disabled) return;
  repeated = false;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  timer = setTimeout(function repeat() { repeated = true; change(delta); timer = setTimeout(repeat, 100); }, 400);
}
function click(delta: number) { if (!repeated) change(delta); repeated = false; }
onBeforeUnmount(stop);
</script>
<template>
  <div class="age-field">
    <span>年龄</span>
    <small>对话开始时的年龄，之后随剧情增长。</small>
    <div class="age-stepper">
      <button type="button" :aria-label="'减少' + label" :disabled="disabled || value() <= 1" @pointerdown="hold($event, -1)" @pointerup="stop" @pointercancel="stop" @lostpointercapture="stop" @click="click(-1)">−</button>
      <input :aria-label="label" type="number" min="1" max="999" step="1" placeholder="如 24 岁" :value="value()" :disabled="disabled" @change="emit('update:modelValue', Math.max(1, Math.min(999, Math.round(($event.target as HTMLInputElement).valueAsNumber || 18))))" />
      <button type="button" :aria-label="'增加' + label" :disabled="disabled || value() >= 999" @pointerdown="hold($event, 1)" @pointerup="stop" @pointercancel="stop" @lostpointercapture="stop" @click="click(1)">＋</button>
    </div>
  </div>
</template>
<style scoped>
.age-field { display: grid; gap: 2cqi; color: var(--ink); font-size: var(--text-13); font-weight: 500; }
.age-stepper { width: 50%; justify-self: start; display: grid; grid-template-columns: 13% minmax(0, 1fr) 13%; align-items: center; gap: 2%; border: 1px solid var(--line); border-radius: 13px; padding: .75% 1.5%; }
.age-stepper button { min-height: 1.7em; padding: 0; border-radius: 11px; border: 1px solid var(--line); background: var(--soft); color: var(--ink); font: inherit; touch-action: manipulation; cursor: pointer; }
.age-stepper input { width: 100%; height: 1.7em; min-height: 0; text-align: center; padding: 0 2%; border: 0; background: transparent; color: var(--ink); font: inherit; appearance: textfield; -moz-appearance: textfield; }
.age-stepper input::-webkit-inner-spin-button,
.age-stepper input::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
button:disabled { opacity: .45; cursor: default; }
</style>
