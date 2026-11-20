<script setup lang="ts">
import type { PureChatOptions } from '../types';

const props = defineProps<{ modelValue?: PureChatOptions; disabled?: boolean; compact?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: PureChatOptions] }>();
const defaults: PureChatOptions = { enabled: false, supplementalDescription: true, beforeStatus: true, afterStatus: true };
function value() { return { ...defaults, ...(props.modelValue || {}) }; }
function update(patch: Partial<PureChatOptions>) {
  const current = value();
  const next = { ...current, ...patch };
  // Explicit off -> on starts with all options on, including old saved false
  // values. Individual option changes while enabled remain user-controlled.
  if (patch.enabled === true && !current.enabled) {
    next.supplementalDescription = true;
    next.beforeStatus = true;
    next.afterStatus = true;
  }
  emit('update:modelValue', next);
}
</script>

<template>
  <section class="pure-chat-control" :class="{ compact }" aria-label="纯聊模式">
    <div class="pure-chat-row">
      <span class="pure-chat-copy"><strong>纯聊模式</strong><small>保留开场白，仅生成角色对白气泡。</small></span>
      <button type="button" class="pure-chat-switch" role="switch" aria-label="纯聊模式" :aria-checked="!!modelValue?.enabled" :disabled="disabled" @click="update({ enabled: !modelValue?.enabled })"><span /></button>
    </div>
    <div v-if="modelValue?.enabled" class="pure-chat-options">
      <label class="pure-chat-option"><span class="pure-chat-option-label">补充描写</span><input type="checkbox" :checked="modelValue.supplementalDescription !== false" :disabled="disabled" @change="update({ supplementalDescription: ($event.target as HTMLInputElement).checked })" /></label>
      <small>开启后，「」内只写角色动作和少量场景描写；关闭后只保留对白。</small>
      <label class="pure-chat-option"><span class="pure-chat-option-label">前置状态栏</span><input type="checkbox" :checked="modelValue.beforeStatus !== false" :disabled="disabled" @change="update({ beforeStatus: ($event.target as HTMLInputElement).checked })" /></label>
      <label class="pure-chat-option"><span class="pure-chat-option-label">后置状态栏</span><input type="checkbox" :checked="modelValue.afterStatus !== false" :disabled="disabled" @change="update({ afterStatus: ($event.target as HTMLInputElement).checked })" /></label>
    </div>
  </section>
</template>

<style scoped>
.pure-chat-control { display: grid; gap: 10px; padding: 13px 0; border-block: 1px solid var(--line); }
.pure-chat-row { display: flex; align-items: center; gap: 13px; }
.pure-chat-copy { display: grid; gap: 3px; flex: 1; min-width: 0; font: 500 var(--text-13)/1.6 var(--sans); }
.pure-chat-copy small, .pure-chat-options small { color: var(--muted); font: 400 var(--text-12)/1.6 var(--sans); }
.pure-chat-switch { position: relative; width: 52px; height: 20px; flex: none; padding: 0; border: 0; border-radius: var(--r-pill); background: color-mix(in srgb,currentColor 9%,transparent); cursor: pointer; transition: background-color var(--dur-micro) var(--ease-out); }
.pure-chat-switch > span { position: absolute; width: 26px; height: 26px; top: -3px; left: 3px; border-radius: 50%; background: radial-gradient(circle at 32% 25%,hsl(var(--hue) calc(var(--saturation) * .08) 97%),hsl(var(--hue) calc(var(--saturation) * .12) 89%) 58%,hsl(var(--hue) calc(var(--saturation) * .18) 76%)); box-shadow: 0 1px 3px rgb(0 0 0 / .2); transition: transform var(--dur-micro) var(--ease-out); }
.pure-chat-switch[aria-checked='true'] { background: var(--accent); }
.pure-chat-switch[aria-checked='true'] > span { transform: translateX(20px); }
.pure-chat-options { display: grid; gap: 8px; padding-left: 13px; border-left: 2px solid color-mix(in srgb,var(--accent) 28%,transparent); }
.pure-chat-options label { display: flex; align-items: center; justify-content: space-between; gap: 9px; width: 100%; min-width: 0; min-height: 36px; color: var(--ink); font: 500 var(--text-13)/1.6 var(--sans); }
.pure-chat-options label > .pure-chat-option-label { display: block; flex: 1 1 auto; width: auto; min-width: 0; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: 1; }
.pure-chat-options input { width: 1.2em; height: 1.2em; flex: 0 0 1.2em; margin: 0; accent-color: var(--accent); }
</style>
