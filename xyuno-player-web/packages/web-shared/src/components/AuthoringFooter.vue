<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
const footer = ref<HTMLElement>(), spacer = ref<HTMLElement>(), height = ref(0), style = ref<Record<string,string>>({ visibility: 'hidden' });
let observer: ResizeObserver, frame = 0;
function revealControl(event: FocusEvent) {
  if (event.target instanceof HTMLElement) event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function measure() {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    if (!spacer.value || !footer.value) return;
    const rect = spacer.value.getBoundingClientRect(), view = window.visualViewport;
    const bottom = (view?.offsetTop || 0) + (view?.height || window.innerHeight);
    const nav = document.querySelector<HTMLElement>('.mobile-navigation');
    const navRect = nav?.getBoundingClientRect();
    const end = nav && getComputedStyle(nav).display !== 'none' && navRect && navRect.top < bottom && navRect.bottom > 0 ? Math.min(bottom,navRect.top) : bottom;
    height.value = footer.value.getBoundingClientRect().height;
    const mobile = matchMedia('(max-width: 760px), (max-width: 1100px) and (max-height: 600px) and (hover: none) and (pointer: coarse)').matches;
    style.value = { left: (mobile ? 0 : rect.left)+'px', width: (mobile ? document.documentElement.clientWidth : rect.width)+'px', top: Math.max(0,end-height.value)+'px' };
  });
}
onMounted(() => {
  observer = new ResizeObserver(measure);
  if (footer.value) observer.observe(footer.value);
  if (spacer.value) observer.observe(spacer.value);
  window.addEventListener('resize',measure); window.addEventListener('scroll',measure,true);
  window.visualViewport?.addEventListener('resize',measure); window.visualViewport?.addEventListener('scroll',measure);
  void nextTick(measure);
});
onBeforeUnmount(() => { cancelAnimationFrame(frame); observer?.disconnect(); window.removeEventListener('resize',measure); window.removeEventListener('scroll',measure,true);
  window.visualViewport?.removeEventListener('resize',measure); window.visualViewport?.removeEventListener('scroll',measure); });
</script>
<template><div ref="spacer" class="authoring-footer-spacer" :style="{ height: height + 'px' }" aria-hidden="true" /><Teleport to="body"><footer ref="footer" class="authoring-footer glass" :style="style"><div class="authoring-footer-row" @focusin="revealControl"><slot /></div></footer></Teleport></template>
<style scoped>
.authoring-footer { position: fixed; z-index: 25; box-sizing: border-box; container-type: inline-size; height: calc(60px + env(safe-area-inset-bottom, 0px)); padding: 0 14px env(safe-area-inset-bottom, 0px); border-radius: 0; background: var(--paper); }
.authoring-footer.glass { border: 0; border-radius: 0; box-shadow: inset 0 0 0 1px hsl(var(--hue) 0% var(--light-lit) / .34), inset 0 .75px 0 hsl(var(--hue) 0% var(--light-lit) / .72), inset 0 0 12px hsl(var(--hue) 0% var(--light-lit) / .10); }
.authoring-footer-row { display: flex; align-items: center; gap: 8px; height: 60px; min-width: 0; overflow-x: auto; overscroll-behavior-x: contain; }
.authoring-footer :deep(.advanced-save-actions) { display: flex; align-items: center; flex-wrap: nowrap; gap: 8px; margin: 0; min-width: 0; }
.authoring-footer.glass .authoring-footer-row :deep(.button) { height: 36px; min-height: 36px; flex: none; padding: 0 13px; border-radius: 14px; font: 500 var(--text-13)/1.5 var(--serif); white-space: nowrap; }
</style>
