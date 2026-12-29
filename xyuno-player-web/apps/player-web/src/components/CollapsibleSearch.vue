<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { Search, X } from '@lucide/vue';
const props = withDefaults(defineProps<{ modelValue: string; target: string; label: string; placeholder: string; triggerLabel?: string; initialOpen?: boolean }>(), { triggerLabel: '搜索' });
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();
const opened = ref(!!props.initialOpen || !!props.modelValue), input = ref<HTMLInputElement>(), trigger = ref<HTMLButtonElement>();
const fieldId = props.target + '-field';
watch(() => props.modelValue, value => { if (value) opened.value = true; });
async function toggle() {
  opened.value = !opened.value;
  if (!opened.value) { emit('update:modelValue', ''); await nextTick(); trigger.value?.focus(); }
  else { await nextTick(); input.value?.focus(); }
}
</script>
<template>
  <Teleport defer :to="'#' + target">
    <button ref="trigger" type="button" class="icon-button compact-search-trigger" :aria-label="opened ? '收起搜索' : triggerLabel" :aria-expanded="opened" :aria-controls="fieldId" @click="toggle"><X v-if="opened" :size="18" /><Search v-else :size="18" /></button>
  </Teleport>
  <div v-if="opened" :id="fieldId" class="compact-search" role="search">
    <Search :size="18" aria-hidden="true" />
    <input ref="input" :value="modelValue" :aria-label="label" :placeholder="placeholder" maxlength="100" @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)" @keydown.esc.stop="toggle" />
    <button v-if="modelValue" type="button" class="icon-button" aria-label="清空搜索" @click="emit('update:modelValue', ''); input?.focus()"><X :size="18" /></button>
  </div>
</template>
<style>
/* xin-ui-spec field sample: solid surface, 13px corners, 15px input,
   one accent focus ring. The exact same control serves both main tabs. */
.universe-shell .compact-search { display: flex; align-items: center; gap: 9px; min-height: 44px; padding: 0 11px; margin: 0; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--surface-solid); color: var(--muted); transition: border-color var(--dur-fast) var(--ease-out),box-shadow var(--dur-fast) var(--ease-out); }
.universe-shell .compact-search:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb,var(--accent) 14%,transparent); }
.universe-shell .compact-search input { flex: 1; width: 100%; min-width: 0; padding: 9px 0; border: 0; border-radius: 0; background: transparent; box-shadow: none; font: 400 var(--ui-control-size)/1.6 var(--serif); color: var(--ink); }
.universe-shell .compact-search input:focus-visible { outline-color: transparent; box-shadow: none; }
.universe-shell .compact-search > svg { flex: none; }
.universe-shell .compact-search .icon-button { flex: none; margin-right: -11px; background: transparent; box-shadow: none; }
.universe-shell .compact-search-trigger { background: transparent; box-shadow: none; }
</style>
