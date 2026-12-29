<script setup lang="ts">
import BackButton from '../../../../packages/web-shared/src/components/BackButton.vue';

const emit = defineEmits<{ back: [] }>();
</script>

<template>
  <div class="conversation-skeleton">
    <div class="sk-sheen" aria-hidden="true"></div>
    <span role="status" class="loading-status">正在加载角色卡…</span>
    <div class="sk-content">
    <div class="loading-header">
      <span class="loading-back"><BackButton aria-label="返回消息列表" @click="emit('back')" /></span>
      <span aria-hidden="true" class="loading-title"></span>
      <span v-for="n in 3" :key="n" aria-hidden="true" class="loading-action"></span>
    </div>
    <div class="loading-body" aria-hidden="true">
      <div class="loading-card">
        <span class="loading-label"></span>
        <div class="loading-lines"><i></i><i></i><i></i><i></i></div>
      </div>
    </div>
    <div class="loading-footer">
      <div class="loading-choices" aria-hidden="true"><i></i><i></i></div>
      <div class="loading-input" aria-hidden="true"><i></i><i></i></div>
    </div>
    </div>
  </div>
</template>

<style scoped>
.conversation-skeleton {
  position: absolute;
  inset: 0;
  z-index: var(--z-bottom-bar);
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  overflow: hidden;
  background: var(--paper);
}
.loading-status {
  position: absolute; width: 1px; height: 1px; overflow: hidden;
  clip-path: inset(50%); white-space: nowrap;
}
.loading-header {
  display: flex; align-items: center; gap: 8px;
  padding: calc(12px + env(safe-area-inset-top, 0px)) 14px 12px;
  border-bottom: 1px solid var(--line);
}
.loading-back, .loading-title, .loading-action, .loading-label, .conversation-skeleton i {
  display: block; background: var(--line); border-radius: 999px;
}
.loading-back { flex: none; }
.loading-title { width: min(32%, 125px); height: 18px; margin-right: auto; }
.loading-action { width: 22px; height: 22px; margin-inline: 4px; }
.loading-body, .loading-footer {
  width: 100%; max-width: 928px; margin-inline: auto; padding-inline: 14px; box-sizing: border-box;
}
.loading-body { padding-block-start: 18px; overflow: hidden; }
.loading-card, .loading-input {
  border: 1px solid var(--line); background: color-mix(in srgb, var(--line) 20%, transparent);
}
.loading-card { border-radius: 23px; padding: 22px; }
.loading-label { width: 72px; height: 27px; margin-bottom: 18px; }
.loading-lines { display: grid; gap: 7px; }
.loading-lines i { height: 9px; }
.loading-lines i:first-child { width: 42%; }
.loading-lines i:nth-child(3) { width: 85%; }
.loading-lines i:last-child { width: 70%; }
.loading-footer { padding-bottom: max(12px, env(safe-area-inset-bottom, 0px)); }
.loading-choices, .loading-input { display: flex; align-items: center; gap: 9px; }
.loading-choices { margin-bottom: 9px; }
.conversation-skeleton { --sheen: .09; --sweep-dur: 2s; }
.sk-content { position:absolute; inset:0; display:grid; grid-template-rows:auto minmax(0,1fr) auto;
  animation:sk-breathe 5s ease-in-out infinite; }
.sk-sheen { position:absolute; inset:-12% -30%; z-index:1; pointer-events:none;
  background:linear-gradient(102deg, transparent 36%, rgb(255 255 255 / var(--sheen)) 50%, transparent 64%);
  animation:sk-sweep var(--sweep-dur) cubic-bezier(.45,0,.25,1) infinite; }
@keyframes sk-sweep { from { transform:translateX(-62%); } 60%,to { transform:translateX(62%); } }
@keyframes sk-breathe { 0%,100% { opacity:.9; } 50% { opacity:1; } }
.loading-back,.loading-title,.loading-action,.loading-card,.loading-label,.loading-lines i,.loading-choices,.loading-input {
  animation:sk-pop 320ms cubic-bezier(.22,1.2,.36,1) both; animation-delay:calc(var(--i,1)*45ms); }
.loading-title {--i:2}
.loading-action:nth-child(3) {--i:3} .loading-action:nth-child(4) {--i:4} .loading-action:nth-child(5) {--i:5}
.loading-card {--i:6} .loading-label {--i:7} .loading-lines i {--i:8}
.loading-lines i:nth-child(2) {--i:9} .loading-lines i:nth-child(3) {--i:10} .loading-lines i:nth-child(4) {--i:11}
.loading-choices,.loading-input {--i:12}
@keyframes sk-pop { from {opacity:0; transform:scale(.92)} to {opacity:1; transform:scale(1)} }
@keyframes sk-fade { from {opacity:0} to {opacity:1} }
@media(prefers-reduced-motion:reduce) {
  .sk-content,.sk-sheen {animation:none} .sk-sheen {display:none}
  .loading-back,.loading-title,.loading-action,.loading-card,.loading-label,.loading-lines i,.loading-choices,.loading-input {animation:sk-fade 140ms ease-out both !important}
}
.loading-choices i { width: min(34%, 126px); height: 27px; }
.loading-choices i:first-child { width: min(30%, 108px); }
.loading-input { height: 54px; padding: 7px 9px 7px 18px; border-radius: 18px; }
.loading-input i:first-child { flex: 1; height: 14px; }
.loading-input i:last-child { width: 36px; height: 36px; }
</style>
