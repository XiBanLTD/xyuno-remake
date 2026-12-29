<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { app, businessClient, sessionFor } from '../../../../packages/web-shared/src/store';

const props = defineProps<{ sessionId: string }>();
const context = ref<any>(null),
  error = ref(''),
  loading = ref(false);
let epoch = 0;
onBeforeUnmount(() => {
  epoch++;
});
async function load() {
  const attempt = ++epoch,
    owner = app.key,
    client = businessClient(),
    session = sessionFor(props.sessionId);
  context.value = null;
  error.value = '';
  loading.value = false;
  if (!client || !session) return;
  const current = () =>
    attempt === epoch && owner === app.key && client === businessClient();
  loading.value = true;
  try {
    const result = await client.read(
      `/conversations/${client.conversation(session).id}/context`,
    );
    if (!result?.accounting || !result.limits || !result.compression) throw new Error('invalid_context_response');
    if (current()) context.value = result;
  } catch {
    if (current()) error.value = '暂时没能读到上下文用量，请重新读取。';
  } finally {
    if (current()) loading.value = false;
  }
}
watch(
  () => [
    props.sessionId,
    sessionFor(props.sessionId)?.revision,
    app.key,
    app.businessMode,
  ],
  load,
  { immediate: true },
);
const labels: Record<string, string> = {
  application: '应用规则',
  setting: '角色或剧本设定',
  persona: '本会话自设',
  profile: '相关个人资料',
  memory: '会话固定记忆',
  summary: '历史摘要',
  recent: '近期原文',
};
</script>

<template>
  <details class="context-budget">
    <summary>上下文用量</summary>
    <p v-if="loading" class="muted">正在读取…</p>
    <p v-else-if="error" role="alert" class="studio-alert status-banner">
      <span>{{ error }}</span>
      <button class="button quiet" type="button" :disabled="loading" @click="load">重新读取</button>
    </p>
    <template v-else-if="context">
      <p class="muted">
        已保存内容预估 {{ context.accounting.wire }} /
        {{ context.limits.total }}
        {{
          '字符'
        }}，不含尚未发送的输入。
      </p>
      <dl>
        <template v-for="(label, field) in labels" :key="field">
          <dt>{{ label }}</dt>
          <dd>{{ context.accounting[field] }}</dd>
        </template>
      </dl>
      <p v-if="context.profile_selection?.selected_ids" class="muted" data-profile-selection>
        当前选入
        {{
          context.profile_selection.selected_ids.length
        }}
        条已确认画像；其余资料保留在账号中。
      </p>
      <p v-if="context.compression.error" class="status-banner">
        固定内容已超过预算，请精简设定或固定记忆。
      </p>
      <p v-else-if="context.compression.required" class="muted">
        下次回复前需要整理历史；聊天原文会保留。
      </p>
    </template>
  </details>
</template>

<style scoped>
.context-budget {
  border-top: 1px solid var(--line);
  padding-top: 12px;
}
summary {
  cursor: pointer;
}
dl {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 8px;
  margin: 12px 0;
  font-size: var(--text-13);
}
dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
}
</style>
