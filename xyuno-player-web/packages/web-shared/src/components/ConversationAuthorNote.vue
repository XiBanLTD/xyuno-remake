<script setup lang="ts">
defineProps<{ text?: string }>();
</script>
<template>
  <section v-if="text?.trim()" class="conversation-author-note glass xyuno-author-note" aria-label="作者的话">
    <h2>作者的话</h2>
    <p>{{ text }}</p>
  </section>
</template>
<style scoped>
/* The history viewport already supplies 14px: keep the visible inset at 16px. */
.conversation-author-note { margin: 0 2px 12px; padding: 12px 14px; border-radius: 14px; min-width: 0; }
.conversation-author-note h2 { margin: 0 0 6px; font-family: var(--sans); font-size: 11px; font-weight: 500; letter-spacing: .14em; color: var(--muted); }
.conversation-author-note p { margin: 0; font-size: 13px; line-height: 1.75; color: var(--ink); white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
