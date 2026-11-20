<script setup lang="ts">
import { ChevronLeft } from '@lucide/vue';
</script>

<template>
  <button type="button" class="icon-button page-back" aria-label="返回">
    <ChevronLeft :size="21" :stroke-width="1.6" aria-hidden="true" />
  </button>
</template>

<style scoped>
/* Navigation is a bare chevron, never a glass action button. The component
   inherits handlers, disabled state, accessible labels and author anchors. */
.icon-button.page-back,
.icon-button.page-back:hover,
.icon-button.page-back:active,
.icon-button.page-back:disabled {
  width: 44px; height: 44px; min-width: 44px; min-height: 44px;
  flex: none; padding: 0; border: 0; background: transparent;
  box-shadow: none; backdrop-filter: none; color: var(--ink);
}
.icon-button.page-back:hover:not(:disabled) { color: var(--accent); }
.icon-button.page-back:disabled { color: var(--muted); }
.icon-button.page-back > svg { width: 21px; height: 21px; stroke-width: 1.6; }
</style>
