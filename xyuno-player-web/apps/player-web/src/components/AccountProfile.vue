<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { app, businessClient, notify } from '../../../../packages/web-shared/src/store';
const facts = ref<any[]>([]),
  settings = ref({ extraction_enabled: false, injection_enabled: false }),
  revision = ref(0),
  error = ref(''),
  busy = ref(false);
let epoch = 0;
onBeforeUnmount(() => {
  epoch++;
});
async function load() {
  const client = businessClient(),
    owner = app.key,
    attempt = epoch;
  if (!client) return;
  const current = () =>
    owner === app.key && attempt === epoch && client === businessClient();
  try {
    const data = await client.read('/profile');
    if (!current()) return;
    facts.value = data.facts;
    settings.value = data.settings;
    revision.value = data.revision;
    client.account.revision = data.revision;
  } catch (e) {
    if (current()) error.value = (e as Error).message;
  }
}
watch(
  () => [app.key, app.businessMode],
  () => {
    epoch++;
    facts.value = [];
    settings.value = { extraction_enabled: false, injection_enabled: false };
    revision.value = 0;
    error.value = '';
    busy.value = false;
    void load();
  },
  { immediate: true },
);
async function changeSettings(
  field: 'extraction_enabled' | 'injection_enabled',
) {
  const client = businessClient(),
    owner = app.key,
    attempt = epoch;
  if (!client || busy.value) return;
  busy.value = true;
  error.value = '';
  const current = () =>
    owner === app.key && attempt === epoch && client === businessClient();
  try {
    const result = await client.write('/profile/settings', 'PATCH', {
      revision: revision.value,
      [field]: !settings.value[field],
    });
    // The shared resource cache must stay current even if this view was closed.
    if (owner === app.key && client === businessClient())
      client.account.revision = Math.max(
        client.account.revision,
        result.revision,
      );
    if (!current()) return;
    settings.value = result.settings;
    revision.value = result.revision;
  } catch (e) {
    if (current()) error.value = (e as Error).message;
  } finally {
    if (current()) busy.value = false;
  }
}
async function saveFact(fact: any, status: string) {
  const client = businessClient(),
    owner = app.key,
    attempt = epoch;
  if (!client || busy.value) return;
  busy.value = true;
  error.value = '';
  const current = () =>
    owner === app.key && attempt === epoch && client === businessClient();
  try {
    await client.write(
      '/profile/facts/' + fact.id,
      status === 'deleted' ? 'DELETE' : 'PATCH',
      status === 'deleted'
        ? { revision: fact.revision }
        : { revision: fact.revision, fact: fact.fact, status },
    );
    if (!current()) return;
    await load();
    if (current())
      notify(
        status === 'deleted'
          ? '已删除，不再从同一旧来源恢复。'
          : '画像已更新。',
      );
  } catch (e) {
    if (current()) error.value = (e as Error).message;
  } finally {
    if (current()) busy.value = false;
  }
}
</script>
<template>
  <section class="stack">
    <p class="muted">
      这里保存你的真实偏好和事实。故事中的身份、自设和剧情记忆分别保留在各自的位置。
    </p>
    <p v-if="error" role="alert" class="studio-alert status-banner">{{ error }}</p>
    <div class="glass panel stack">
      <label class="settings-row"
        ><span>整理用户画像</span
        ><input
          type="checkbox"
          :checked="settings.extraction_enabled"
          :disabled="busy"
          @change="changeSettings('extraction_enabled')"
      /></label>
      <p class="muted">
        已确认的资料会按当前话题和可用空间选入对话。未选入的资料仍会保留，修改画像不会改写会话记忆。
      </p>
      <label class="settings-row"
        ><span>在对话中使用已确认画像</span
        ><input
          type="checkbox"
          :checked="settings.injection_enabled"
          :disabled="busy"
          @change="changeSettings('injection_enabled')"
      /></label>
    </div>
    <article v-for="fact in facts" :key="fact.id" class="glass panel stack">
      <div class="toolbar">
        <span class="badge">{{ fact.category }}</span
        ><small class="muted">{{
          fact.status === 'confirmed'
            ? '已确认'
            : fact.status === 'disabled'
              ? '已停用'
              : '待确认'
        }}</small>
      </div>
      <label class="field"
        >画像内容<textarea v-model="fact.fact" rows="3" maxlength="1000" />
      </label>
      <div class="toolbar">
        <button
          class="button primary"
          :disabled="busy"
          @click="saveFact(fact, 'confirmed')"
        >
          {{ fact.status === 'confirmed' ? '保存修改' : '确认使用' }}</button
        ><button
          class="button quiet"
          :disabled="busy"
          @click="saveFact(fact, 'disabled')"
        >
          停用</button
        ><button
          class="button quiet danger"
          :disabled="busy"
          @click="saveFact(fact, 'deleted')"
        >
          删除
        </button>
      </div>
    </article>
    <div v-if="!facts.length" class="glass empty-state">
      <h2>还没有用户画像</h2>
      <p>会话结束后会整理明确的真实偏好；故事里的经历不会直接变成你的身份。</p>
    </div>
  </section>
</template>
