<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Search, X } from '@lucide/vue';
import { plainProse } from '../../../contracts/runtime/semantic-prose.mjs';
import type { Message } from '../../../contracts/types';

const props = defineProps<{ history?: HTMLElement, messages: Message[] }>();
const emit = defineEmits<{ reading: [] }>();
const open = ref(false), input = ref<HTMLInputElement>(), query = ref(''), current = ref(0);
const anchor = ref<HTMLElement>(), surface = ref<Element>();
onMounted(() => { surface.value = anchor.value?.closest('.conversation-surface') ?? undefined; });
const matches = computed(() => {
  const term = query.value.trim().toLocaleLowerCase();
  if (!term) return [];
  return props.messages.filter(m => (m.role === 'user' ? m.text : plainProse(m.text)).toLocaleLowerCase().includes(term));
});
let marked: HTMLElement | null = null;
function clearMark() { marked?.classList.remove('conversation-nav-match'); marked = null; }
function select(index: number) {
  clearMark();
  current.value = matches.value.length ? (index + matches.value.length) % matches.value.length : 0;
  const id = matches.value[current.value]?.id;
  if (!id || !props.history) return;
  marked = props.history.querySelector('[data-message-id="' + CSS.escape(id) + '"]');
  if (marked) {
    emit('reading');
    marked.classList.add('conversation-nav-match');
    marked.scrollIntoView({block:'center',behavior:'instant'});
  }
}
function edge(end: boolean) {
  const area = props.history;
  if (area) { emit('reading'); area.scrollTop = end ? area.scrollHeight : 0; }
}
async function toggle() {
  open.value = !open.value;
  if (open.value) { await nextTick(); input.value?.focus(); select(current.value); }
  else clearMark();
}
watch(matches, () => { if (open.value) select(0); }, {flush:'post'});
onBeforeUnmount(clearMark);
</script>
<template>
  <span ref="anchor" hidden></span>
  <Teleport v-if="surface" :to="surface">
  <nav class="card-navigation" aria-label="会话胶囊导航">
    <button type="button" aria-label="回到聊天顶部" title="回到聊天顶部" @click="edge(false)"><ChevronUp /></button>
    <button type="button" aria-label="查找已加载的对话" title="查找已加载的对话" :aria-expanded="open" @click="toggle"><Search /></button>
    <button type="button" aria-label="回到聊天底部" title="回到聊天底部" @click="edge(true)"><ChevronDown /></button>
    <div v-if="open" class="card-navigation-search" @keydown.esc="toggle">
      <input ref="input" v-model="query" aria-label="查找消息正文" placeholder="查找消息正文" type="search" @keydown.enter="select(current+1)">
      <button type="button" aria-label="关闭查找" @click="toggle"><X /></button>
      <div class="card-navigation-results">
        <button type="button" :disabled="!matches.length" aria-label="上一条匹配" @click="select(current-1)"><ChevronLeft /></button>
        <input type="number" aria-label="匹配序号" :value="matches.length ? current+1 : 0" min="1" :max="matches.length" :disabled="!matches.length"
          @change="select(Math.max(0,Math.min(matches.length-1,Number(($event.target as HTMLInputElement).value)-1)))">
        <span aria-live="polite">/ {{ matches.length }}</span>
        <button type="button" :disabled="!matches.length" aria-label="下一条匹配" @click="select(current+1)"><ChevronRight /></button>
      </div>
    </div>
  </nav>
  </Teleport>
</template>
<style scoped>
.card-navigation { position:absolute; right:8px; top:50%; transform:translateY(-50%); z-index:10; display:grid; padding:3px; border-radius:22px; background:#27282fee; color:white; }
.card-navigation button { display:grid; place-items:center; color:inherit; background:none; border:0; width:32px; height:32px; padding:0; cursor:pointer; }
.card-navigation button:disabled { opacity:.45; }
.card-navigation svg { width:16px; height:16px; }
.card-navigation-search { position:absolute; right:calc(100% + 6px); top:0; display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center; gap:4px; width:min(225px,60vw); padding:8px; border-radius:8px; color:white; background:#27282ff5; }
.card-navigation-search input { min-width:0; padding:4px; color:inherit; font:inherit; border:0; border-bottom:1px solid #ffffff66; background:transparent; }
.card-navigation-results { grid-column:1/-1; display:flex; align-items:center; justify-content:space-between; }
.card-navigation-results input { width:3em; text-align:center; }
:global(.conversation-history article.conversation-nav-match) { outline:2px solid var(--accent,#cb843a); outline-offset:-2px; }
</style>
