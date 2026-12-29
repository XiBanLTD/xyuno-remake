<script setup lang="ts">
import { Crown,Puzzle,Feather,Star,Heart,Gem } from '@lucide/vue';
const icons:Record<string,typeof Crown>={crown:Crown,puzzle:Puzzle,feather:Feather,star:Star,heart:Heart,gem:Gem};
defineProps<{items?:{name:string;icon:string;color:string}[]}>();
</script>
<template>
  <span v-if="items?.length" class="user-badges">
    <span v-for="(item,i) in items.slice(0,3)" :key="i" :class="i?'xy-tag-mini':'xy-tag'"
      :data-tone="item.color" :title="item.name" :aria-label="item.name" role="img">
      <component :is="icons[item.icon] || Star" :class="i?'xy-tag-mini__ic':'xy-tag__ic'" :size="13" aria-hidden="true"/>
      <span v-if="!i" class="xy-tag__text">{{ item.name }}</span>
    </span>
  </span>
</template>
<style scoped>
.user-badges{display:inline-flex;align-items:center;gap:5px;vertical-align:middle;flex-wrap:wrap;max-width:100%}
.xy-tag{--tgc:#eac26e;position:relative;display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 9px 0 6px;border-radius:999px;
  font-family:var(--sans);font-size:var(--text-12);line-height:1;font-weight:500;letter-spacing:0;
  color:color-mix(in srgb,var(--tgc) 34%,var(--ink) 66%);white-space:nowrap;vertical-align:middle;flex:none;overflow:hidden;
  background:linear-gradient(180deg,color-mix(in srgb,var(--tgc) 17%,transparent),color-mix(in srgb,var(--tgc) 6%,transparent));
  border:1px solid color-mix(in srgb,var(--tgc) 38%,transparent);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.14),0 2px 10px -5px color-mix(in srgb,var(--tgc) 70%,transparent)}
.xy-tag__ic{width:13px;height:13px;flex:none;color:var(--tgc);filter:drop-shadow(0 0 4px color-mix(in srgb,var(--tgc) 75%,transparent))}
.xy-tag__text{position:relative;z-index:1}
.xy-tag::after{content:"";position:absolute;inset:0;pointer-events:none;
  background:linear-gradient(105deg,transparent 35%,rgba(255,255,255,.42) 48%,transparent 60%);
  transform:translateX(-130%);animation:xy-shine 4.2s ease-in-out infinite}
@keyframes xy-shine{0%,62%{transform:translateX(-130%)}88%,100%{transform:translateX(130%)}}
[data-tone=gold]{--tgc:#eac26e}
[data-tone=mint]{--tgc:#63d6c2}
[data-tone=pink]{--tgc:#f09ec4}
.xy-tag-mini{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:999px;
  vertical-align:middle;flex:none;overflow:hidden;
  background:linear-gradient(180deg,color-mix(in srgb,var(--tgc) 17%,transparent),color-mix(in srgb,var(--tgc) 6%,transparent));
  border:1px solid color-mix(in srgb,var(--tgc) 38%,transparent);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.14),0 2px 10px -5px color-mix(in srgb,var(--tgc) 70%,transparent)}
.xy-tag-mini__ic{width:13px;height:13px;color:var(--tgc);filter:drop-shadow(0 0 4px color-mix(in srgb,var(--tgc) 75%,transparent))}
[data-tone=blue]{--tgc:#4a9dea}
[data-tone=violet]{--tgc:#a385eb}
.xy-tag,.xy-tag-mini{box-sizing:border-box;max-width:100%}
.xy-tag__text{overflow:hidden;text-overflow:ellipsis}
:root[data-theme="light"] .xy-tag::after{opacity:.45}
@media(prefers-reduced-motion:reduce){.xy-tag::after{animation:none}}
</style>
