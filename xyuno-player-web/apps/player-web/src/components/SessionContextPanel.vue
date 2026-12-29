<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { app, businessClient, sessionFor } from '../../../../packages/web-shared/src/store';
import { contextPolicy, validateContextPolicy, DEFAULT_CONTEXT_POLICY } from '../../../../packages/contracts/runtime/context-policy.mjs';
import { sessionUiError } from '../../../../packages/web-shared/src/services/error-feedback';

const props = defineProps<{ sessionId: string }>();
const loading = ref(false), busy = ref(false), error = ref('');
const custom = ref(false), inherited = ref({ ...DEFAULT_CONTEXT_POLICY });
const form = reactive({ recentMessages: 10, recentTurns: DEFAULT_CONTEXT_POLICY.recentTurns,
  trigger: DEFAULT_CONTEXT_POLICY.compressionTrigger * 100, target: DEFAULT_CONTEXT_POLICY.compressionTarget * 100 });
const limitMessages = ref(false);
const diagnostic = ref<any>(null);
const retryRead = ref<'settings' | 'diagnostic'>();
const savedSignature = ref('');
let epoch = 0, row: any;
const signature = computed(() => JSON.stringify([custom.value, limitMessages.value, form]));
const dirty = computed(() => !!savedSignature.value && signature.value !== savedSignature.value);
const unavailable = computed(() => loading.value || busy.value || app.busy || !!sessionFor(props.sessionId)?.pendingRequestId || !!sessionFor(props.sessionId)?.pending);
function policy() {
  const effective = contextPolicy(row);
  return validateContextPolicy({
    ...(effective.maxInput === undefined ? {} : { maxInput: effective.maxInput }),
    ...(effective.summaryTrigger === undefined ? {} : { summaryTrigger: effective.summaryTrigger }),
    recentTurns: form.recentTurns,
    compressionTrigger: form.trigger / 100,
    compressionTarget: form.target / 100,
    ...(limitMessages.value ? { recentMessages: form.recentMessages } : {}),
  });
}
function validationError(e: unknown) {
  const raw = e instanceof Error ? e.message : '';
  if (!raw || !/contextPolicy|recentMessages|recentTurns|compressionTrigger|compressionTarget/.test(raw)) return sessionUiError(e, 'context');
  return raw
    .replaceAll('contextPolicy', '上下文设置').replaceAll('recentMessages', '带入消息数')
    .replaceAll('recentTurns', '保留最近轮数').replaceAll('compressionTrigger', '开始压缩比例')
    .replaceAll('compressionTarget', '压缩后目标');
}
const validation = computed(() => { try { if (custom.value) policy(); return ''; } catch (e) { return validationError(e); } });
function hydrate(current: any) {
  row = current;
  const effective = contextPolicy(current, current.model_compression_policy);
  inherited.value = contextPolicy(current.work_snapshot?.content, current.model_compression_policy);
  custom.value = current.work_snapshot?.context_policy != null;
  limitMessages.value = effective.recentMessages !== undefined;
  Object.assign(form, { recentMessages: effective.recentMessages ?? 10, recentTurns: effective.recentTurns, trigger: Math.round(effective.compressionTrigger * 100), target: Math.round(effective.compressionTarget * 100) });
  savedSignature.value = signature.value;
}
function hasUnsavedChanges() {
  return dirty.value;
}
function discardChanges() {
  if (busy.value || !row) return false;
  hydrate(row);
  diagnostic.value = null;
  error.value = '';
  retryRead.value = undefined;
  return true;
}
defineExpose({ hasUnsavedChanges, discardChanges });
async function load() {
  const attempt = ++epoch, client = businessClient(), session = sessionFor(props.sessionId);
  row = undefined; savedSignature.value = ''; error.value = ''; retryRead.value = undefined;
  diagnostic.value = null; busy.value = false; loading.value = false;
  if (!client || !session) { error.value = '连接后可设置当前会话。'; return; }
  loading.value = true;
  try {
    const current = await client.read('/conversations/' + client.conversation(session).id + '?include=compression_policy');
    if (attempt !== epoch || client !== businessClient()) return;
    hydrate(current);
  } catch {
    if (attempt === epoch && client === businessClient()) {
      error.value = '暂时没能读到这段会话的设置，请重新读取。';
      retryRead.value = 'settings';
    }
  }
  finally { if (attempt === epoch) loading.value = false; }
}
watch(() => [props.sessionId, app.key], load, { immediate: true });
watch(signature, () => {
  diagnostic.value = null;
  if (retryRead.value === 'diagnostic') { retryRead.value = undefined; error.value = ''; }
}, { flush: 'sync' });
onBeforeUnmount(() => { epoch++; });

async function act(debug = false) {
  const client = businessClient(), session = sessionFor(props.sessionId), attempt = epoch, key = app.key;
  if (!client || !session || !row || unavailable.value || validation.value || (debug && dirty.value)) return;
  const valid = () => attempt === epoch && key === app.key && client === businessClient();
  busy.value = true; error.value = ''; retryRead.value = undefined; diagnostic.value = null;
  try {
    const path = '/conversations/' + row.id;
    if (debug) {
      const result = await client.read(path + '/context');
      if (!valid()) return;
      if (result.revision !== row.revision) {
        const latest = await client.read(path + '?include=compression_policy');
        if (!valid()) return;
        hydrate(latest);
        if (latest.revision !== result.revision) {
          error.value = '这段会话刚刚有更新，请重新读取最新的检查结果。';
          retryRead.value = 'diagnostic';
          return;
        }
      }
      if (!result.accounting || !result.limits || !result.compression) throw new Error('invalid_context_response');
      diagnostic.value = result;
    } else {
      const updated = await client.write(path, 'PATCH', { revision: row.revision, context_policy: custom.value ? policy() : null });
      if (!valid()) return;
      Object.assign(client.conversation(session), updated);
      session.revision = updated.revision;
      hydrate({ ...updated, model_compression_policy: row.model_compression_policy });
    }
  } catch (e) {
    if (valid()) {
      error.value = debug ? '暂时没能读到上下文检查结果，请重新读取。' : sessionUiError(e, 'context');
      if (debug) retryRead.value = 'diagnostic';
    }
  }
  finally { if (attempt === epoch) busy.value = false; }
}
</script>

<template>
  <form v-validate class="session-context-panel" aria-label="当前会话上下文设置" @submit.prevent="act()">
    <p class="muted">仅对当前会话生效，不修改原作品或其他会话；保存后用于下一次请求。</p>
    <p v-if="loading" role="status">正在读取设置…</p>
    <fieldset :disabled="unavailable || !row">
      <legend>上下文策略</legend>
      <label class="context-choice"><input v-model="custom" type="radio" :value="false" :name="'context-mode-' + sessionId" />沿用作品设置</label>
      <label class="context-choice"><input v-model="custom" type="radio" :value="true" :name="'context-mode-' + sessionId" />自定义当前会话</label>
      <div v-if="custom" class="context-fields">
        <label class="context-choice"><input v-model="limitMessages" type="checkbox" />限制带入消息数</label>
        <label v-if="limitMessages" class="field">带入消息数（1–30）<input v-model.number="form.recentMessages" type="number" min="1" max="30" step="1" required /></label>
        <label class="field">优先保留最近轮数（1–20）<input v-model.number="form.recentTurns" type="number" min="1" max="20" step="1" required /></label>
        <label class="field">开始压缩比例（60%–95%）<input v-model.number="form.trigger" type="number" min="60" max="95" step="1" required /></label>
        <label class="field">压缩后目标（30%–80%）<input v-model.number="form.target" type="number" min="30" max="80" step="1" required /></label>
        <small>压缩后目标须低于开始压缩比例；按可用历史空间计算。为保留记忆可适度高于目标，实际轮数受模型预算限制。超出带入条数的历史先整理为摘要，不删除历史消息。</small>
      </div>
      <p v-else class="muted">优先保留 {{ inherited.recentTurns }} 轮，{{ Math.round(inherited.compressionTrigger * 100) }}% 开始压缩，目标 {{ Math.round(inherited.compressionTarget * 100) }}%。{{ inherited.recentMessages ? '最多带入 ' + inherited.recentMessages + ' 条历史消息。' : '带入消息数沿用原策略。' }}</p>
    </fieldset>
    <p v-if="error || validation" class="context-error status-banner" role="alert">
      <span>{{ error || validation }}</span>
      <button v-if="retryRead" class="button quiet" type="button" :disabled="unavailable" @click="retryRead === 'settings' ? load() : act(true)">重新读取</button>
    </p>
    <div class="context-actions">
      <button class="button primary" type="submit" :disabled="unavailable || !row || !!validation || !dirty">{{ busy ? '处理中…' : '保存设置' }}</button>
      <button class="button quiet" type="button" :disabled="unavailable || !row || dirty || !!validation" @click="act(true)">查看设置效果</button>
    </div>
    <small v-if="dirty" class="muted">保存后可查看设置效果。</small>
    <div v-if="diagnostic" class="context-result" role="status">
      <strong>当前会话检查结果</strong>
      <span>带入历史消息：{{ diagnostic.history_messages }} 条</span>
      <span>上下文占用：{{ diagnostic.accounting.wire }} / {{ diagnostic.limits.total }}（字符）</span>
      <span v-if="diagnostic.compression.trigger_characters !== undefined">历史空间 {{ diagnostic.compression.history_budget }} 字符，触发线 {{ diagnostic.compression.trigger_characters }}，目标线 {{ diagnostic.compression.target_policy_characters }}。</span>
      <span>历史整理：{{ diagnostic.compression.error ? '当前内容超出可用预算，请减少设定或消息数后重试' : diagnostic.compression.required ? '下一次请求需要压缩历史' : '当前无需压缩' }}</span>
      <small>按已保存内容检查；发送时还会计入本次输入，不会在这里调用模型。</small>
    </div>
  </form>
</template>

<style scoped>
.session-context-panel { display: grid; gap: 12px; padding: 12px; border: 1px solid var(--line); border-radius: 14px; background: var(--surface); }
.session-context-panel fieldset { border: 0; padding: 0; margin: 0; display: grid; gap: 8px; min-width: 0; }
.session-context-panel legend, .context-result strong { font-size: var(--text-13); font-weight: 500; margin-bottom: 5px; }
.session-context-panel p, .session-context-panel small { font-size: var(--text-12); font-weight: 400; line-height: 1.7; }
.session-context-panel p { margin: 0; }
.context-choice { display: flex; align-items: center; gap: 8px; min-height: 44px; font-size: var(--text-13); }
.context-choice input { accent-color: var(--accent); }
.context-fields { display: grid; gap: 12px; }
.context-fields .field { gap: 5px; font-size: var(--text-13); font-weight: 500; }
.context-fields .field input { min-width: 0; width: 100%; min-height: 36px; padding-block: 5px; font-size: var(--text-13); font-weight: 400; line-height: 1.6; }
.context-choice input { flex: 0 0 auto; width: auto; }
.context-fields small, .context-result small { color: var(--muted); }
.context-actions { display: flex; flex-wrap: wrap; gap: 2%; }
.context-actions .button { width: auto; min-height: 3.4em; border-radius: 14px; font-size: var(--text-12); font-weight: 500; white-space: nowrap; }
.context-result { display: grid; gap: 5px; font-size: var(--text-12); overflow-wrap: anywhere; }
</style>
