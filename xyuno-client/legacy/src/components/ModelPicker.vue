<script setup lang="ts">
import { operationError } from '../services/error-feedback';
import { computed, ref, watch } from 'vue';
import { app, businessClient, persist } from '../store';

const session = computed(() =>
  app.data.sessions.find((s) => s.id === app.route.id),
);
type ModelPrice = {
  mode: 'free' | 'per_success' | 'characters' | 'tokens';
  free: boolean;
  unit_price: number;
  input_price: number;
  output_price: number;
  max_charge: number;
  units_per_point: number;
};
const models = ref<{ id: string; context: number; unit: string; pricing?: ModelPrice }[]>([]);
const points = (value: number, price: ModelPrice) =>
  (value / price.units_per_point).toLocaleString('zh-CN', { maximumFractionDigits: 6 });
function priceLabel(price?: ModelPrice) {
  if (!price) return '价格暂不可用';
  if (price.mode === 'per_success')
    return `每次成功回复 ${points(price.unit_price, price)} 积分`;
  const unit = price.mode === 'characters' ? '字符' : 'Token';
  return `每千${unit}：输入 ${points(price.input_price, price)} / 输出 ${points(price.output_price, price)} 积分`;
}
const error = ref(''),
  busy = ref(false),
  selected = ref('');
let epoch = 0;
watch(
  () => [app.key, app.route.id, session.value?.configurationId],
  async () => {
    const current = ++epoch,
      client = businessClient();
    models.value = [];
    error.value = '';
    selected.value = session.value?.model || 'qwen3.7-plus';
    if (!client) return;
    busy.value = true;
    try {
      const result = await client.read(
        '/models?configuration_id=' +
          encodeURIComponent(
            session.value?.configurationId || app.defaultConfiguration,
          ),
      );
      if (current === epoch) models.value = result.items;
    } catch (e) {
      if (current === epoch)
        error.value = operationError(e, '无法读取模型');
    } finally {
      if (current === epoch) busy.value = false;
    }
  },
  { immediate: true },
);
async function save() {
  const s = session.value;
  if (!s || busy.value || app.busy) return;
  const old = s.model;
  s.model = selected.value;
  busy.value = true;
  error.value = '';
  try {
    await persist();
  } catch (e) {
    s.model = old;
    error.value = operationError(e, '保存失败');
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <div class="stack">
    <label v-if="session" class="field"
      >当前会话模型
      <select
        v-model="selected"
        :disabled="busy || app.busy || session.status !== 'idle'"
        @change="save"
      >
        <option v-if="!models.some((m) => m.id === selected)" :value="selected">
          {{ selected }}（当前不可用）
        </option>
        <option v-for="model in models" :key="model.id" :value="model.id">
          {{ model.id }}
        </option>
      </select>
    </label>
    <div v-for="model in models" :key="model.id" class="settings-row">
      <span
        >{{ model.id
        }}<small
          >{{ model.context.toLocaleString() }}
          {{
            model.unit === 'utf16' ? '字符上下文' : 'Token 上下文'
          }}</small
        ><small v-if="!model.pricing?.free" class="model-price">{{ priceLabel(model.pricing) }}</small
        ><small v-if="model.pricing && !model.pricing.free"
          >单次上限 {{ points(model.pricing.max_charge, model.pricing) }} 积分</small
        ></span
      >
      <span class="badge">文本</span>
    </div>
    <p v-if="error" class="status-banner" role="alert">{{ error }}</p>
    <p v-if="busy" class="muted">正在读取或保存…</p>
  </div>
</template>
