<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
const props = defineProps<{ modelValue: string[]; disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: string[]] }>();
const root = ref<HTMLElement>();
function resize() {
  root.value?.querySelectorAll('textarea').forEach(input => {
    input.style.height = '0px';
    input.style.height = input.scrollHeight + 'px';
  });
}
function input(index: number, event: Event) {
  const value = props.modelValue.slice();
  value[index] = (event.target as HTMLTextAreaElement).value;
  emit('update:modelValue', value);
}
let observer: ResizeObserver | undefined, width = 0;
onMounted(() => {
  observer = new ResizeObserver(entries => {
    const nextWidth = entries[0]?.contentRect.width;
    if (nextWidth !== width) { width = nextWidth; resize(); }
  });
  if (root.value) observer.observe(root.value);
  void document.fonts.ready.then(resize);
});
onBeforeUnmount(() => observer?.disconnect());
watch(() => props.modelValue, () => { void nextTick(resize); }, { deep: true, immediate: true });
</script>
<template>
  <div ref="root" class="reply-text-editor">
    <textarea v-for="(value, index) in modelValue" :key="index" :value="value"
      :aria-label="index ? `回复正文第 ${index + 1} 段` : '回复正文'"
      :disabled="disabled" rows="1" spellcheck="false" enterkeyhint="enter" @input="input(index, $event)" />
    <p v-if="!modelValue.length" class="muted">此回复没有可编辑文字。</p>
  </div>
</template>
<style scoped>
.reply-text-editor { min-width: 0; display: grid; gap: 8px; }
.reply-text-editor textarea { display: block; width: 100%; min-height: 2em; margin: 0; padding: 2px; border: 0; border-radius: 4px; box-shadow: none; background: transparent; color: var(--ink); resize: none; overflow: hidden; font: inherit; line-height: inherit; }
.reply-text-editor textarea:focus-visible { outline: 1px solid var(--accent); outline-offset: 0; }
</style>
