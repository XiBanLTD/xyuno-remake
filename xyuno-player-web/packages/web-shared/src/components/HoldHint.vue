<script setup lang="ts">
import { ref } from 'vue';
import { useAnchoredHint } from '../services/anchored-hint';
const props = defineProps<{ anchor?: HTMLElement; text: string; id: string }>();
const emit = defineEmits<{ close: [] }>();
const bubble = ref<HTMLElement>();
const position = useAnchoredHint(() => props.anchor, bubble, () => emit('close'));
</script>
<template><Teleport to="body"><span :id="id" ref="bubble" role="tooltip" class="hold-hint" :style="position">{{ text }}</span></Teleport></template>
<style scoped>
.hold-hint { position: fixed; z-index: var(--z-menu); display: flex; align-items: center; box-sizing: border-box; min-height: 28px; padding: 4px 11px; width: max-content; max-width: min(280px, calc(100vw - 28px)); overflow: auto; white-space: normal; overflow-wrap: anywhere; border-radius: 999px; border: .5px solid hsl(var(--hue) 0% var(--light-lit) / .40); background: hsl(var(--hue) calc(var(--saturation) * .42) var(--overlay-lit) / .5); color: var(--ink); font: 500 var(--text-12)/1.5 var(--sans); backdrop-filter: blur(14px) saturate(var(--glass-sat)); -webkit-backdrop-filter: blur(14px) saturate(var(--glass-sat)); box-shadow: inset 0 .5px 0 hsl(var(--hue) 0% var(--light-lit) / .72),4px 8px 18px hsl(var(--hue) calc(var(--saturation) * .52) 34% / .10); pointer-events: none; }
@media (prefers-reduced-transparency: reduce) { .hold-hint { background: var(--surface-solid); backdrop-filter: none; } }
</style>
