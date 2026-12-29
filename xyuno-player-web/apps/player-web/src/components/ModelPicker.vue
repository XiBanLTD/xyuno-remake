<script setup lang="ts">
import { LINGXIN_MODEL } from '../../../../packages/web-shared/src/services/models';
import { sessionUiError } from '../../../../packages/web-shared/src/services/error-feedback';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { app, businessClient, chatQuotes, chatAvailable, readChatModels } from '../../../../packages/web-shared/src/store';

const session = computed(() =>
  app.data.sessions.find((s) => s.id === app.route.id),
);
type ModelPrice = {
  mode: 'free' | 'per_success' | 'characters' | 'tokens';
  free: boolean;
  unit_price: number;
  input_price: number;
  output_price: number;
  units_per_point: number;
};
const models = ref<{ id: string; display_name?: string; signal?: string; tags?:string[]; description?:string; stream?: boolean; pricing?: ModelPrice }[]>();
const points = (value: number, price: ModelPrice) =>
  (value / price.units_per_point).toLocaleString('zh-CN', { maximumFractionDigits: 6 });
type Model = NonNullable<typeof models.value>[number];
function feeFor({id,pricing}: Model) {
  const quote = chatQuotes.get(id);
  if (!quote) {
    if (pricing?.free || pricing?.mode === 'free') return '免费';
    if (pricing?.mode === 'per_success') return { amount: points(pricing.unit_price, pricing) };
    return priceLabel(pricing);
  }
  if (!quote.available) return '暂不可用';
  if (quote.daily_free) return quote.daily_free.unlimited ? '会员不限次' : '今日剩 '+quote.daily_free.remaining+' 次';
  const price=quote.prices?.turn ?? quote.max_charge;
  return price === 0 ? '免费' : { amount: price / 1000000 };
}
function priceLabel(price?: ModelPrice) {
  if (!price) return '价格暂不可用';


  const unit = price.mode === 'characters' ? '字符' : 'Token';
  return `每千${unit}：输入 ${points(price.input_price, price)} / 输出 ${points(price.output_price, price)} 积分`;
}
const error = ref(''),
  busy = ref(false);
const expanded = defineModel<boolean>('expanded', { default: false });
const selected = computed(() => session.value?.model || LINGXIN_MODEL);
const visibleModels = computed(() => {
  const items = models.value || [];
  const active = session.value && items.find(item => item.id === selected.value);
  const visible = !active ? items : expanded.value ? [active, ...items.filter(item => item !== active)] : [active];
  return visible.map(item => ({ ...item, fee: feeFor(item) }));
});
let epoch = 0;
let refreshCatalog: (() => Promise<void>) | undefined;
watch(expanded, open => { if (open) void refreshCatalog?.(); });
let refresh:ReturnType<typeof setInterval> | undefined;
onBeforeUnmount(() => { epoch++; clearInterval(refresh); });
watch(
  [() => app.key, () => app.route.id, () => session.value?.configurationId || app.defaultConfiguration],
  async () => {
    const current = ++epoch,
      client = businessClient();
    clearInterval(refresh);
    refreshCatalog = undefined;
    models.value = undefined;
    error.value = '';
    if (current > 1) expanded.value = false;
    busy.value = !!client;
    if (!client) return;
    try {
      const configuration = session.value?.configurationId || app.defaultConfiguration;
      const result = await readChatModels(client, configuration);
      if (current === epoch) {
        models.value = result.items;
        let refreshing = false;
        refreshCatalog = async () => {
          if (document.hidden || refreshing || busy.value) return;
          refreshing = true;
          try {
            const latest = await readChatModels(client, configuration);
            if (current === epoch) {
              models.value = latest.items;
            }
          } catch {
            // Keep the last successful snapshot until the next refresh.
          } finally { refreshing = false; }
        };
        refresh = setInterval(refreshCatalog, 10 * 60_000);
      }
    } catch (e) {
      if (current === epoch)
        error.value = sessionUiError(e, 'model');
    } finally {
      if (current === epoch) busy.value = false;
    }
  },
  { immediate: true },
);
const levels:Record<string,number> = {'流畅':4,'普通':3,'缓慢':2,'堵塞':1,'故障':0};
async function save(model:string) {
  const s = session.value, client = businessClient(), current = epoch;
  if (!s || !client || busy.value || app.busy || s.status !== 'idle' ||
      !models.value?.some((item) => item.id === model) || model === selected.value) return;

  busy.value = true;
  error.value = '';
  try {
    const updated = await client.patchConversation(s, { model });
    s.model = updated.model;
    if (current === epoch) expanded.value = false;
  } catch (e) {
    if (current === epoch) error.value = sessionUiError(e, 'model');
  } finally {
    if (current === epoch) {
      busy.value = false;
    }
  }
}
</script>
<template>
  <div class="stack">

    <small v-if="!session && chatQuotes.size">可用 {{ Number(chatAvailable || 0)/1000000 }} 电量。服务器收到模型回复即收一次聊天费，含拒答和停止前的部分回复，后续解析失败仍计费。只思考、未回复不收聊天费。成功保存记忆按对应单价另扣，玩家偏好免费。</small>
    <small v-if="session && models && !models.some(item => item.id === selected)" role="status">原模型已下架或暂不可用，请选择其他模型。历史消息会保留。</small>
    <div class="model-grid" :class="{ 'in-session': session }">
      <button v-for="model in visibleModels" :key="model.id" type="button" class="model-card"
        :aria-pressed="!!session && selected === model.id" :aria-label="model.display_name || model.id"
        :disabled="!session || busy || app.busy || session.status !== 'idle'" :aria-expanded="session && model.id === selected ? expanded : undefined"
        @click="model.id === selected ? expanded = !expanded : save(model.id)">
        <strong>{{ model.display_name || model.id }}</strong>
        <span v-if="typeof model.fee === 'object'" class="fee amount">{{ model.fee.amount }}<img src="./battery.svg" alt="电量">/次</span>
        <span v-else class="fee" :class="{free:model.fee==='免费'}">{{ model.fee }}</span>
        <span class="signal" :data-state="model.signal"><span class="bars" aria-hidden="true"><i v-for="n in 4" :key="n" :class="{lit:n <= (levels[model.signal || ''] ?? 0)}" :style="{height:(4+n*3)+'px'}"></i></span>{{ model.signal || '暂无数据' }}</span>
        <small v-if="model.description" class="description">{{ model.description }}</small>
        <span v-if="model.tags?.length" class="tags"><span v-for="tag in model.tags" :key="tag">{{ tag }}</span></span>
      </button>
    </div>
    <p v-if="error" class="status-banner" role="alert">{{ error }}</p>
    <p v-if="busy" class="muted">正在读取或保存…</p>
  </div>
</template>
<style scoped>
.model-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:10px}
.model-card{font:inherit;color:inherit;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;text-align:left;gap:8px;padding:14px;border:1px solid var(--line);border-radius:14px;background:var(--surface,transparent);cursor:pointer}
.model-card[aria-pressed=true]{border-color:currentColor;background:color-mix(in srgb,currentColor 6%,transparent)}
.model-card strong{font-family:serif;font-size:1.1rem;overflow-wrap:anywhere}
.fee,.tags span{font-size:.78rem;border:1px solid var(--line);border-radius:1em;padding:0 7px}
.fee{max-width:12em;justify-self:end;overflow-wrap:anywhere}.signal,.tags,.description{grid-column:1/-1}
.description{opacity:.82;line-height:1.5;overflow-wrap:anywhere}.tags{flex-wrap:wrap}.tags span{overflow-wrap:anywhere}
.model-grid.in-session{grid-template-columns:minmax(0,1fr)}
.model-card{align-content:start}
.fee.amount{display:inline-flex;align-items:center;gap:2px;white-space:nowrap}
.fee.amount img{width:1.35em;height:1.35em;object-fit:contain}
.fee.free{color:light-dark(#496a37,#b9d7aa);border-color:currentColor}
.bars,.signal,.tags{display:flex;align-items:center;gap:6px}.bars{align-items:flex-end;gap:2px}.bars i{width:4px;border-radius:1px;background:currentColor;opacity:.2}.bars .lit{opacity:1}
.signal{font-size:.9rem}.signal[data-state=流畅]{color:light-dark(#496a37,#b9d7aa)}.signal[data-state=普通]{color:light-dark(#406772,#a9cdd7)}.signal[data-state=缓慢]{color:light-dark(#835f23,#e5cb90)}.signal[data-state=堵塞],.signal[data-state=故障]{color:light-dark(#994b41,#ef9fa7)}
.tags span:first-child{background:color-mix(in srgb,#b77894 14%,transparent)}.tags span:nth-child(2){background:color-mix(in srgb,#889e70 15%,transparent)}
</style>
