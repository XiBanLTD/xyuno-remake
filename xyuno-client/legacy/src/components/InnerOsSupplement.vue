<script setup lang="ts">
defineProps<{ pending: boolean; disabled?: boolean; expanded: boolean; reduced?: boolean }>();
defineEmits<{ toggle: [] }>();
</script>
<template>
  <div class="inner-os-supplement" :class="{ 'is-pending': pending, 'is-reduced': reduced }">
    <button type="button" :disabled="disabled || pending" :aria-busy="pending" :aria-expanded="expanded" :aria-label="pending ? '内心os生成中' : '内心os'" @click="$emit('toggle')">
      <span class="inner-os-mark">
        <span :class="{ 'inner-os-label-hidden': pending }" :aria-hidden="pending">内心os</span>
        <svg v-if="pending" class="inner-os-heartbeat" viewBox="0 0 44 20" aria-hidden="true"><path d="M0 10H10L14 7L17 14L21 2L25 18L29 8L32 10H44" /></svg>
      </span>
    </button>
    <span class="sr-only" role="status">{{ pending ? '正在生成角色的内心活动…' : '' }}</span>
  </div>
</template>
<style scoped>
/* A quiet supplement to the composer, using existing theme and type tokens. */
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.inner-os-supplement { display: flex; justify-content: flex-start; flex: none; align-self: flex-start; width: 88px; height: 36px; margin: 0; background: linear-gradient(to top,color-mix(in srgb,var(--surface-solid) 38%,transparent),transparent); border-radius: var(--r-m); }
.inner-os-supplement button { position: relative; display: grid; place-items: center; width: 88px; height: 36px; min-height: 36px; padding: 0; border: 0; border-radius: var(--r-m); background: transparent; box-shadow: none; color: var(--muted); font: 400 var(--text-12)/1.5 var(--serif); cursor: pointer; }
.inner-os-supplement button::after { content: ''; position: absolute; inset: -4px 0; }
.inner-os-supplement button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.inner-os-supplement button:disabled { cursor: default; }
.inner-os-supplement.is-pending { background: none; }
.inner-os-supplement.is-pending button:disabled { color: var(--accent); cursor: wait; background: transparent; box-shadow: none; }
.inner-os-mark { position: relative; display: inline-block; }
.inner-os-label-hidden { visibility: hidden; }
.inner-os-heartbeat { position: absolute; left: 0; top: 50%; transform: translateY(-50%); width: 100%; height: 20px; overflow: hidden; }
.inner-os-heartbeat path { fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: 24 70; animation: inner-os-heartbeat 1.4s linear infinite; }
@keyframes inner-os-heartbeat { from { stroke-dashoffset: 94; } to { stroke-dashoffset: 0; } }
.is-reduced .inner-os-heartbeat path { animation: none; stroke-dasharray: none; }
@media (prefers-reduced-motion: reduce) { .inner-os-heartbeat path { animation: none; stroke-dasharray: none; } }
</style>
