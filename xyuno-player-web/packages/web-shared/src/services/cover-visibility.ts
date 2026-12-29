import { ref, watch, type Ref } from 'vue';

// Start signing and decoding a cover one row before it enters the viewport.
export function useCoverVisibility(element: Ref<HTMLElement | undefined>, defer: () => boolean) {
  const ready = ref(false);
  watch([element, defer], ([node, deferred], _, onCleanup) => {
    ready.value = !deferred || typeof IntersectionObserver === 'undefined';
    if (ready.value || !node) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      ready.value = true;
      observer.disconnect();
    }, { rootMargin: '200px 0px' });
    observer.observe(node);
    onCleanup(() => observer.disconnect());
  }, { immediate: true });
  return ready;
}
