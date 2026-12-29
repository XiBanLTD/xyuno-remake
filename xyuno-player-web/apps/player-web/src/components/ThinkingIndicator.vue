<script setup lang="ts">
import { ref, watch, onBeforeUnmount } from 'vue';
import { shuffleThinkingPhrases } from '../../../../packages/contracts/runtime/thinking-phrases.mjs';
const props = defineProps<{ timeout?: boolean; reduced?: boolean; phrases?: string[] }>();
const phrase = ref('正在思考');
const media = window.matchMedia('(prefers-reduced-motion: reduce)');
const systemReduced = ref(media.matches);
const updateMedia = () => { systemReduced.value = media.matches; };
media.addEventListener('change', updateMedia);
let ticker: ReturnType<typeof setInterval> | undefined;
const stop = () => { clearInterval(ticker); ticker = undefined; };
watch(() => [props.phrases, props.timeout, props.reduced, systemReduced.value], () => {
  stop();
  if (props.timeout || props.reduced || systemReduced.value) { phrase.value = '正在思考'; return; }
  let round = shuffleThinkingPhrases(props.phrases), index = 0;
  phrase.value = round[index];
  ticker = setInterval(() => {
    if (++index === round.length) { round = shuffleThinkingPhrases(props.phrases, phrase.value); index = 0; }
    phrase.value = round[index];
  }, 3000);
}, { immediate: true });
onBeforeUnmount(() => { stop(); media.removeEventListener('change', updateMedia); });
</script>
<template>
  <div class="reply-thinking" :class="{ 'is-reduced': reduced }" role="status" aria-live="polite" aria-atomic="true">
    <span class="reply-thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span>
    <span>{{ timeout ? '等待较久，正在确认回复…' : phrase }}</span>
  </div>
</template>
<style scoped>
.reply-thinking { display: inline-flex; align-items: center; gap: .65em; min-height: 2.8em; padding: .4em .65em; color: var(--muted); font: 400 var(--text-12)/1.6 var(--sans); }
.reply-thinking-dots { display: inline-flex; align-items: center; gap: .35em; color: var(--accent); }
.reply-thinking-dots i { width: .4em; height: .4em; border-radius: 999px; background: currentColor; animation: reply-think 1.4s ease-in-out infinite; }
.reply-thinking-dots i:nth-child(2) { animation-delay: .16s; }
.reply-thinking-dots i:nth-child(3) { animation-delay: .32s; }
@keyframes reply-think { 0%, 70%, 100% { opacity: .35; transform: translateY(0); } 35% { opacity: 1; transform: translateY(-.3em); } }
.is-reduced .reply-thinking-dots i { animation: none; opacity: .7; }
@media (prefers-reduced-motion: reduce) { .reply-thinking-dots i { animation: none; opacity: .7; } }
</style>
