<script setup lang="ts">
import { Plus } from '@lucide/vue';
import { computed } from 'vue';
import { MULTI_CHARACTER_LIMIT } from '../../../contracts/runtime/character-contract.mjs';
import type { RoleCard } from '../../../contracts/types';
import { authoringCopy } from './authoring-copy';
import AuthoringAgeStepper from './AuthoringAgeStepper.vue';
import SupportingRoleDelete from './SupportingRoleDelete.vue';
import { fieldUsage } from '../services/authoring-budget';
const props = defineProps<{ role: RoleCard; busy: boolean; invalidField?: string }>();
const leads = computed(() => props.role.protagonists || []);
function syncPrimary() {
  const first = leads.value[0];
  if (first) Object.assign(props.role, { characterName: first.name, age: first.age ?? 18 });
}
function add() {
  if (!props.busy && leads.value.length < MULTI_CHARACTER_LIMIT) leads.value.push({ name: '', age: 18, persona: '' });
}
</script>
<template>
  <section v-for="(lead, i) in leads" :key="i" class="glass advanced-section" :aria-label="'人物 ' + (i + 1)">
    <div class="advanced-group-heading">
      <h3>人物 {{ i + 1 }}{{ i === 0 ? '（默认角色）' : '' }}</h3>
      <SupportingRoleDelete v-if="i > 0" kind="人物" :index="i + 1" :name="lead.name" :disabled="busy" @confirm="leads.splice(i, 1)" />
    </div>
    <label class="field" :data-budget-field="'protagonists.' + i + '.name'">
      <span>角色名称 * <small>Token：{{ fieldUsage(lead.name) }}</small></span><input v-model="lead.name" :aria-label="'人物 ' + (i + 1) + ' 名称'" placeholder="填写人物在对白中的称呼，例如「林舟」。" required :disabled="busy" :aria-invalid="invalidField === 'protagonists.' + i + '.name'" @input="i === 0 && syncPrimary()" />
      <small v-if="invalidField === 'protagonists.' + i + '.name'" class="field-error" role="alert">请填写人物 {{ i + 1 }} 名称。</small>
    </label>
    <AuthoringAgeStepper :model-value="lead.age ?? 18" :label="'人物 ' + (i + 1) + ' 年龄'" :disabled="busy" @update:model-value="v => { lead.age = v; if (i === 0) syncPrimary(); }" />
    <label class="field" :data-budget-field="'protagonists.' + i + '.persona'">
      <span>角色人设 <small>Token：{{ fieldUsage(lead.persona) }}</small></span>
      <textarea v-model="lead.persona" :aria-label="'人物 ' + (i + 1) + ' 人设'" :placeholder="authoringCopy.persona" rows="4" :disabled="busy" @input="i === 0 && Object.assign(role, {identity: lead.persona, personality: ''})" />
    </label>
  </section>
  <button type="button" class="button supporting-add" :disabled="busy || leads.length >= MULTI_CHARACTER_LIMIT" @click="add"><Plus :size="18" />添加人物（{{ leads.length }}/{{ MULTI_CHARACTER_LIMIT }}）</button>
</template>
