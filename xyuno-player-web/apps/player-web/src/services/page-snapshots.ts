import { ref, watch } from 'vue';
import { app } from '../../../../packages/web-shared/src/store';
import type { ProductRow } from '../../../../packages/web-shared/src/services/product';

// Only the current login's most recent page per category survives navigation.
export const shelves = new Map<string, { a: ProductRow[]; c: ProductRow[]; p: ProductRow[] }>();
export const notices = new Map<string, { rows: ProductRow[]; through: string }>();
watch(() => [app.key, app.authenticated], () => {
  shelves.clear();
  notices.clear();
}, { flush: 'sync' });

export function useDelayedPlaceholder(pending: () => boolean) {
  const visible = ref(false);
  watch(pending, (waiting, _, cleanup) => {
    visible.value = false;
    if (!waiting) return;
    const timer = setTimeout(() => { visible.value = true; }, 200);
    cleanup(() => clearTimeout(timer));
  }, { immediate: true });
  return visible;
}
