<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

const emit = defineEmits<{ measure: [height: number] }>();
const bar = ref<HTMLElement>();
let observer: ResizeObserver | undefined;

onMounted(() => {
  const element = bar.value;
  if (!element) return;
  const measure = () => emit('measure', Math.ceil(element.getBoundingClientRect().height));
  observer = new ResizeObserver(measure);
  observer.observe(element);
  measure();
});
onBeforeUnmount(() => observer?.disconnect());
</script>

<template><div ref="bar" class="glass commerce-settlement"><slot /></div></template>
