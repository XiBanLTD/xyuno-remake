<script setup lang="ts">
import { ref } from 'vue';
import { useAnchoredHint } from '../services/anchored-hint';
const props = defineProps<{ anchor?: HTMLElement; id: string }>();
const emit = defineEmits<{ close: [] }>();
const bubble = ref<HTMLElement>();
const position = useAnchoredHint(() => props.anchor, bubble, () => emit('close'));
</script>
<template><Teleport to="body"><div :id="id" ref="bubble" role="tooltip" class="help-hint" :style="position"><slot /></div></Teleport></template>
<style scoped>
.help-hint { position: fixed; z-index: var(--z-menu); box-sizing: border-box; width: max-content; max-width: min(280px, calc(100vw - 28px)); margin: 0; padding: 12px; overflow: auto; overflow-wrap: anywhere; white-space: normal; border-radius: 14px; background: hsl(var(--hue) calc(var(--saturation) * .42) var(--overlay-lit) / var(--overlay-popover)); color: var(--modal-ink); font: 400 var(--text-13)/1.7 var(--serif); box-shadow: var(--shadow); backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-sat)); -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-sat)); }
@media (prefers-reduced-transparency: reduce) { .help-hint { background: var(--surface-solid); color: var(--ink); backdrop-filter: none; } }
</style>
