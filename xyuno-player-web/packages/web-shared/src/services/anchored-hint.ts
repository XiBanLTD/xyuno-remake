import { nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';

/** One viewport-aware placement rule for informational and long-press hints. */
export function useAnchoredHint(anchor: () => HTMLElement | undefined, bubble: Ref<HTMLElement | undefined>, close: () => void) {
  let frame = 0, observer: ResizeObserver | undefined;
  const position = ref<Record<string, string>>({ visibility: 'hidden' });
  function place() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const target = anchor(), hint = bubble.value;
      if (!target || !hint) return;
      if (!target.isConnected) { close(); return; }
      const view = window.visualViewport;
      const left = (view?.offsetLeft || 0) + 14, top = (view?.offsetTop || 0) + 14;
      const width = Math.max(0, (view?.width || document.documentElement.clientWidth) - 28);
      const height = Math.max(0, (view?.height || innerHeight) - 28);
      hint.style.maxWidth = Math.min(280, width) + 'px';
      hint.style.maxHeight = height + 'px';
      const rect = target.getBoundingClientRect(), box = hint.getBoundingClientRect();
      if (rect.bottom < top || rect.top > top + height || rect.right < left || rect.left > left + width) { close(); return; }
      const above = rect.top - top - 8, below = top + height - rect.bottom - 8;
      const y = above >= box.height || above >= below ? rect.top - box.height - 8 : rect.bottom + 8;
      position.value = { left: Math.max(left, Math.min(left + width - box.width, rect.left + (rect.width - box.width) / 2)) + 'px', top: Math.max(top, Math.min(top + height - box.height, y)) + 'px', visibility: 'visible' };
    });
  }
  function outside(event: Event) {
    if (!anchor()?.contains(event.target as Node) && !bubble.value?.contains(event.target as Node)) close();
  }
  function escape(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.stopPropagation(); close(); anchor()?.focus({ preventScroll: true });
  }
  onMounted(() => {
    observer = new ResizeObserver(place);
    if (bubble.value) observer.observe(bubble.value);
    if (anchor()) observer.observe(anchor()!);
    void nextTick(place);
    document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', escape, true);
    window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    window.visualViewport?.addEventListener('resize', place); window.visualViewport?.addEventListener('scroll', place);
  });
  watch(anchor, () => { close(); });
  onBeforeUnmount(() => {
    cancelAnimationFrame(frame); observer?.disconnect();
    document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape, true);
    window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true);
    window.visualViewport?.removeEventListener('resize', place); window.visualViewport?.removeEventListener('scroll', place);
  });
  return position;
}
