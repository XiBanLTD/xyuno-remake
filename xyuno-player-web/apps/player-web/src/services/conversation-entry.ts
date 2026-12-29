import { ref, watch, type Ref } from 'vue';

function viewportReady(surface: HTMLElement, history: HTMLElement) {
  const card = surface.querySelector<HTMLElement>('.role-showcase-card');
  if (!card) return true;
  const list = history.getBoundingClientRect();
  if (!list.height) return false;
  const rect = card.getBoundingClientRect();
  if (rect.bottom <= list.top || rect.top >= list.bottom) return true;
  if(card.querySelector('button[aria-expanded="false"]'))return true;
  const frame=card.querySelector<HTMLIFrameElement>('iframe[data-presentation-ready="true"]');
  if(!frame)return false;
  const dock=surface.querySelector('.conversation-dock')?.getBoundingClientRect();
  const bottom=Math.min(list.bottom,dock?.top ?? list.bottom);
  const needed=Math.max(1,bottom-frame.getBoundingClientRect().top);
  return frame.dataset.openingComplete==='true' || Number(frame.dataset.openingPixels)>=needed;
}

/** Only the first viewport of a newly opened conversation blocks entry. */
export function useConversationEntry(
  key: () => string | undefined,
  surface: Ref<HTMLElement | undefined>,
  dataPending: () => boolean,
) {
  const loading = ref(false);
  const reveal = () => { loading.value = false; };

  watch(key, id => { loading.value = !!id; }, { immediate: true, flush: 'sync' });
  watch([key, loading], (_, __, cleanup) => {
    if (!loading.value) return;
    const timer = setTimeout(reveal, 8000);
    cleanup(() => clearTimeout(timer));
  }, { immediate: true });

  watch([key, surface, loading, dataPending], ([, root, waiting, pending], _, cleanup) => {
    if (!root || !waiting || pending) return;
    const history = root.querySelector<HTMLElement>('.conversation-history');
    if (!history) return;
    if (!root.querySelector('.role-presentation-frame') && viewportReady(root, history)) {
      reveal();
      return;
    }
    let frame = 0;
    // An iframe resize can move a different reply into view. Recheck after layout
    // and the entry scroll position settle before exposing the surface.
    const check = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!viewportReady(root, history)) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (viewportReady(root, history)) reveal();
        });
      });
    };
    const mutations = new MutationObserver(check);
    mutations.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-presentation-ready','data-opening-pixels','data-opening-complete', 'src', 'open'] });
    const resize = new ResizeObserver(check);
    resize.observe(history);
    if (history.firstElementChild) resize.observe(history.firstElementChild);
    for (const event of ['load', 'error', 'scroll']) root.addEventListener(event, check, true);
    check();
    cleanup(() => {
      cancelAnimationFrame(frame);
      mutations.disconnect();
      resize.disconnect();
      for (const event of ['load', 'error', 'scroll']) root.removeEventListener(event, check, true);
    });
  }, { flush: 'post', immediate: true });

  return { loading };
}
