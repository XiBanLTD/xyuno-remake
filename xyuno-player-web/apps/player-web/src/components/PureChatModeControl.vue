<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue';
import type { PureChatOptions } from '../../../../packages/contracts/types';
import { PURE_CHAT_LOCKED_TIP } from '../../../../packages/contracts/runtime/pure-chat.mjs';

const props = withDefaults(defineProps<{ modelValue?: PureChatOptions; disabled?: boolean; compact?: boolean; declare?: boolean; allowed?: boolean; cardStage?: boolean; hasBeforeStatus?: boolean; hasAfterStatus?: boolean }>(), { cardStage: undefined, hasBeforeStatus: true, hasAfterStatus: true });
const expanded = ref(false), tip = ref(false), tipId = useId();
const tipHost = ref<HTMLElement>();
function closeOutside(event: PointerEvent) {
  if (tip.value && !tipHost.value?.contains(event.target as Node)) tip.value = false;
}
onMounted(() => document.addEventListener('pointerdown', closeOutside));
onBeforeUnmount(() => document.removeEventListener('pointerdown', closeOutside));
const locked = computed(() => !props.declare && !props.allowed);
const emit = defineEmits<{ 'update:modelValue': [value: PureChatOptions] }>();
const defaults: PureChatOptions = { enabled: false, beforeStatus: true, afterStatus: true };
function value() { return { ...defaults, ...(props.modelValue || {}) }; }
function update(patch: Partial<PureChatOptions>) {
  const current = value();
  const next = { ...current, ...patch };
  if (props.disabled || (locked.value && 'enabled' in patch)) return;
  if (patch.enabled === true) expanded.value = true;
  emit('update:modelValue', props.declare ? { enabled: next.enabled } : next);
}
</script>

<template>
  <section class="pure-chat-control" :class="{ compact }" aria-label="纯聊模式">
    <div class="pure-chat-row">
      <span class="pure-chat-copy"><strong>{{ declare ? '允许纯聊模式' : '纯聊模式' }}</strong></span>
      <span v-if="locked" class="pure-chat-help" ref="tipHost" @pointerenter="event => { if (event.pointerType === 'mouse') tip=true; }" @pointerleave="event => { if (event.pointerType === 'mouse') tip=false; }">
        <button type="button" aria-label="纯聊模式使用条件" :aria-expanded="tip" :aria-describedby="tipId" @click="tip=true" @keydown.esc.stop.prevent="tip=false" @pointerup="event => { if (event.pointerType === 'touch') tip=true; }">?</button>
        <small v-if="tip" :id="tipId" role="tooltip">{{ PURE_CHAT_LOCKED_TIP }}</small>
      </span>
      <button type="button" class="pure-chat-switch" role="switch" aria-label="纯聊模式" :aria-checked="!!modelValue?.enabled && !locked" :aria-disabled="declare ? undefined : !!disabled || locked" :disabled="disabled || locked" @click="update({ enabled: !modelValue?.enabled })"><span /></button>
    </div>
    <button v-if="!declare && !locked && (modelValue?.enabled || expanded)" type="button" :aria-expanded="expanded" @click="expanded=!expanded">{{ expanded ? '收起纯聊设置' : '展开纯聊设置' }}</button>
    <div v-if="!declare && !locked && expanded" class="pure-chat-options">
      <label class="pure-chat-option"><span class="pure-chat-option-label">补充描写</span><input type="checkbox" :checked="modelValue?.stageEnabled ?? cardStage ?? true" :disabled="disabled || !modelValue?.enabled" @change="update({ stageEnabled: ($event.target as HTMLInputElement).checked })" /></label>
      <label class="pure-chat-option" :class="{ unavailable: !hasBeforeStatus }"><span class="pure-chat-option-label">前置状态栏</span><input type="checkbox" :checked="modelValue?.beforeStatus !== false" :disabled="disabled || !modelValue?.enabled || !hasBeforeStatus" @change="update({ beforeStatus: ($event.target as HTMLInputElement).checked })" /></label>
      <label class="pure-chat-option" :class="{ unavailable: !hasAfterStatus }"><span class="pure-chat-option-label">后置状态栏</span><input type="checkbox" :checked="modelValue?.afterStatus !== false" :disabled="disabled || !modelValue?.enabled || !hasAfterStatus" @change="update({ afterStatus: ($event.target as HTMLInputElement).checked })" /></label>
    </div>
  </section>
</template>

<style scoped>
.pure-chat-help { position: relative; }
.pure-chat-help [role=tooltip] { position: absolute; right: 0; bottom: 100%; z-index: 2; width: max-content; max-width: 200px; padding: 6px 9px; background: var(--surface); color: var(--ink); border: 1px solid var(--line); border-radius: 6px; }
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
.pure-chat-options label.unavailable { color: var(--muted); opacity: .58; }
.pure-chat-options label.unavailable .pure-chat-option-label { color: var(--muted); }
.pure-chat-options input { width: 1.2em; height: 1.2em; flex: 0 0 1.2em; margin: 0; accent-color: var(--accent); }
@media (max-width: 768px) {
  .pure-chat-row:has(.pure-chat-help) { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; }
  .pure-chat-help { display: contents; }
  .pure-chat-row:has(.pure-chat-help) .pure-chat-switch { grid-column: 3; grid-row: 1; }
  .pure-chat-help [role=tooltip] { position: static; grid-column: 1 / -1; grid-row: 2; width: auto; max-width: none; white-space: normal; overflow-wrap: anywhere; }
}
</style>
