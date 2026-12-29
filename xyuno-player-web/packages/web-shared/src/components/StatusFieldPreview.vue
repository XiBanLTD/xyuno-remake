<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { prepareAgentPanels } from '../../../contracts/runtime/agent-panels.mjs';
import { projectOpeningPanels } from '../../../contracts/runtime/opening-panels.mjs';
import { presentationInitialValues } from '../../../contracts/runtime/role-presentation.mjs';
import { validStatusValue } from '../../../contracts/runtime/status-filler.mjs';
import type { GameplayValue, RoleCard } from '../../../contracts/types';
import RolePresentationFrame from './RolePresentationFrame.vue';

const props = defineProps<{ role: RoleCard; variables?: RoleCard['variables'] }>();
const open = ref(false), selected = ref(''), draft = ref(''), error = ref('');
const overrides = ref<Record<string, GameplayValue>>({});
const defaults = computed(() => presentationInitialValues(props.variables));
const values = computed(() => ({ ...defaults.value, ...overrides.value }));
const presentation = computed(() => projectOpeningPanels(props.role.presentation));
const fields = computed(() => {
  const plan = prepareAgentPanels({ presentation:presentation.value, variables:props.variables });
  const options = [];
  if (!plan) return [];
  for (const side of ['before', 'after'] as const) {
    const template = document.createElement('template');
    template.innerHTML = plan[side];
    const seen = new Set<string>();
    for (const el of template.content.querySelectorAll('[data-slot]')) {
      const key = el.getAttribute('data-slot')!;
      const definition = props.variables?.[key];
      if (!Object.hasOwn(plan.bindings, key) || !definition) continue;
      const raw = el.getAttribute('data-slot-index');
      if (raw !== null && !/^(?:0|[1-9]\d?)$/.test(raw)) continue;
      const index = definition.type === 'list' && raw !== null ? Number(raw) : null;
      if (index !== null && index >= 64) continue;
      const path = index === null ? key : `${key}[${index}]`;
      if (seen.has(path)) continue;
      seen.add(path);
      const label = definition.label || key;
      const item = index === null ? label : label.replace(/^按顺序填\d+项[：:]/u,'').split('；')[index] || key;
      options.push({ id:side+'/'+path, side, key, index, definition,
        label:(side === 'before' ? '前置栏' : '后置栏')+' · '+path+(item === key ? '' : ' · '+item) });
    }
  }
  return options;
});
const field = computed(() => fields.value.find(f => f.id === selected.value) ?? fields.value[0]);
function loadValue() {
  const f = field.value;
  if (!f) return;
  const v = values.value[f.key];
  const sample = f.index !== null && Array.isArray(v) ? v[f.index] : v;
  draft.value = sample == null ? '' : typeof sample === 'object' ? JSON.stringify(sample) : String(sample);
  error.value = '';
}
watch(field, loadValue, { immediate:true });
watch(() => [props.role.id, props.variables, presentation.value], () => { overrides.value = {}; loadValue(); });
function applyValue() {
  const f = field.value;
  if (!f) return;
  const { type, min, max } = f.definition;
  let value: GameplayValue;
  try {
    if (f.index !== null) {
      const prior = values.value[f.key];
      const items = Array.isArray(prior) ? [...prior] : [];
      while (items.length <= f.index) items.push('');
      items[f.index] = draft.value;
      value = items;
    } else value = type === 'string' ? draft.value : JSON.parse(draft.value);
    if (!validStatusValue(type,value)) throw Error();
    if (type === 'boolean' && typeof value !== 'boolean') throw Error();
    if (type === 'number' || type === 'integer') {
      if (typeof value !== 'number' || (min !== undefined && value < min) || (max !== undefined && value > max)) throw Error();
      if (type === 'integer' && !Number.isSafeInteger(value)) throw Error();
    }
    if (f.definition.enum && !f.definition.enum.some(option => option === value)) throw Error();
    overrides.value = { ...overrides.value, [f.key]:value };
    error.value = '';
  } catch { error.value = '预览值与字段声明不符。'; }
}
function reset() { overrides.value = {}; loadValue(); }
</script>

<template>
  <details v-if="field" class="field-preview" @toggle="open = ($event.target as HTMLDetailsElement).open">
    <summary>状态栏换值预览</summary>
    <div v-if="open" class="fields">
      <label class="field">映射字段
        <select :value="field.id" @change="selected = ($event.target as HTMLSelectElement).value">
          <option v-for="f in fields" :key="f.id" :value="f.id">{{ f.label }}</option>
        </select>
      </label>
      <label class="field">预览值
        <textarea v-model="draft" rows="2" :aria-invalid="!!error" />
      </label>
      <div class="actions">
        <button type="button" class="button" @click="applyValue">应用预览值</button>
        <button type="button" class="button" :disabled="!Object.keys(overrides).length" @click="reset">恢复默认值</button>
      </div>
      <p v-if="error" role="alert" class="advanced-error">{{ error }}</p>
      <RolePresentationFrame :presentation="presentation" :character="role.characterName || role.name"
        :variables="variables" :values="values" :before="field.side === 'before'" :after="field.side === 'after'"
        :showcase="false" message-role="assistant" title="状态栏字段预览" />
    </div>
  </details>
</template>

<style scoped>
.field-preview { margin-bottom: 12px; min-width: 0; }
.field-preview summary { cursor: pointer; font-weight: 600; }
.fields { display: grid; gap: 10px; margin-top: 12px; }
.fields select, .fields textarea { width: 100%; min-width: 0; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; }
</style>
