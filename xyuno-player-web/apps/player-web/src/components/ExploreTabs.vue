<script setup lang="ts">
import { app, navigate } from '../../../../packages/web-shared/src/store';
import Icon from '../../../../packages/web-shared/src/components/Icon.vue';
defineProps<{ search?: boolean }>();
const tabs = [
  { page: 'discover', label: '发现' },
];
const selected = (page: string) => app.route.page === page || (page === 'discover' && ['search', 'novelSquare'].includes(app.route.page));
</script>
<template>
  <nav class="universe-tabs" aria-label="发现栏目">
    <button v-for="tab in tabs" :key="tab.page" type="button" :class="{ selected: selected(tab.page) }" :aria-current="selected(tab.page) ? 'page' : undefined" @click="navigate(tab.page)">
      <span>{{ tab.label }}</span>
    </button>
    <button v-if="search" type="button" class="universe-tabs-search" aria-label="搜索" @click="navigate('search')"><Icon name="search" :size="18" /></button>
  </nav>
</template>
<style scoped>
.universe-tabs { display: flex; flex: none; align-items: center; gap: 1.5%; width: 100%; min-height: 3.5em; margin: 0; padding: 0 1%; background: transparent; }
.universe-tabs > button { position: relative; flex: none; align-self: stretch; padding: .6em .5em; white-space: nowrap; font-size: var(--text-22); font-weight: 500; color: var(--muted); }
.universe-tabs > .selected { color: var(--ink); }
.universe-tabs > .selected::after { content: ''; position: absolute; inset-inline: .5em; bottom: .25em; height: .12em; background: currentColor; }
.universe-tabs > .universe-tabs-search { margin-left: auto; min-width: 3em; }
</style>
