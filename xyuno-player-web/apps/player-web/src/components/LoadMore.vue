<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
const props = defineProps<{ more: boolean; loading: boolean; error?: string }>();
const emit = defineEmits<{ load: [] }>();
const target = ref<HTMLElement>();
let observer: IntersectionObserver | undefined;
let visible = false;
function request() { if (visible && props.more && !props.loading && !props.error) emit('load'); }
onMounted(() => {
  observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; request(); }, { rootMargin: '160px' });
  if (target.value) observer.observe(target.value);
});
watch(() => props.loading, (now, before) => { if (before && !now) request(); });
onBeforeUnmount(() => observer?.disconnect());
</script>
<template>
  <div ref="target" class="load-more">
    <button v-if="more || error" class="quiet" :disabled="loading" @click="emit('load')">{{ loading ? '加载中…' : error ? '重试加载' : '加载更多' }}</button>
    <span v-else class="muted">已经到底了</span>
  </div>
</template>
