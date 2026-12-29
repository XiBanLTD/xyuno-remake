import { computed, nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue';

// Keep the small complete directory for existing search/count/pin semantics;
// mount cards in windows. Returning from a detail retains the same window.
const windows = new Map<string, number>();
export function useListWindow<T>(items: Ref<T[]>, scope: () => string) {
  const limit = ref(24), edge = ref<HTMLElement>();
  let observer: IntersectionObserver | undefined;
  const more = computed(() => items.value.length > limit.value);
  const visible = computed(() => items.value.slice(0, limit.value));
  function extend() {
    limit.value += 24;
    windows.set(scope(), limit.value);
    if (windows.size > 64) windows.delete(windows.keys().next().value!);
    void nextTick(observe);
  }
  function observe() {
    observer?.disconnect();
    if (!edge.value || !more.value) return;
    observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) extend();
    }, { root: document.querySelector('[data-scroll-root]'), rootMargin: '400px' });
    observer.observe(edge.value);
  }
  watch(scope, key => { limit.value = windows.get(key) || 24; }, { immediate: true });
  watch([edge, more], () => void nextTick(observe), { flush: 'post' });
  onBeforeUnmount(() => observer?.disconnect());
  return { visible, edge, more, extend };
}
