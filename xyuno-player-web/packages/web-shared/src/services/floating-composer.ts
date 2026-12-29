import { ref, watch } from 'vue';

export function useFloatingComposer(enabled: () => boolean = () => true) {
  const floatingDock = ref<HTMLElement>();
  const dockClearance = ref(0);
  watch(() => enabled() ? floatingDock.value : undefined, (dock, _, onCleanup) => {
    if (!dock) {
      dockClearance.value = 0;
      return;
    }
    // Leave the same 14px gutter below the last message as on the sides of the history.
    const measure = () => { dockClearance.value = dock.offsetHeight + 14; };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock, { box: 'border-box' });
    onCleanup(() => observer.disconnect());
  }, { flush: 'post' });
  return { floatingDock, dockClearance };
}
