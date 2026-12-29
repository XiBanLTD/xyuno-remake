<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { app, businessClient, notify, sessionFor } from '../../../../packages/web-shared/src/store';
import Prose from '../../../../packages/web-shared/src/components/Prose.vue';

const props = defineProps<{ sessionId: string }>();
const preview = ref<any>(null),
  error = ref(''),
  loading = ref(false),
  saving = ref(false),
  confirming = ref(false),
  needsChapter = ref(false),
  chapter = ref('');
const chapters = computed(
  () => preview.value?.proposed?.content?.chapters || [],
);
let epoch = 0;
onBeforeUnmount(() => {
  epoch++;
});

async function load() {
  const attempt = ++epoch,
    client = businessClient(),
    session = sessionFor(props.sessionId);
  preview.value = null;
  error.value = '';
  confirming.value = false;
  needsChapter.value = false;
  chapter.value = '';
  if (!client || !session) return;
  loading.value = true;
  try {
    const result = await client.read(
      `/conversations/${client.conversation(session).id}/work-preview`,
    );
    if (attempt === epoch && client === businessClient())
      preview.value = result;
  } catch (e) {
    if (attempt === epoch) error.value = (e as Error).message;
  } finally {
    if (attempt === epoch) loading.value = false;
  }
}
watch(() => [props.sessionId, app.key, app.businessMode], load, {
  immediate: true,
});

function describe(snapshot: any) {
  const content = snapshot?.content || {};
  return [
    content.identity,
    content.personality,
    content.scenario,
    content.prompt,
    content.before,
    content.after,
    content.opening && `开场白：${content.opening}`,
    ...(content.cast || []).map(
      (role: any) => `参演角色：${role.name}\n${describe(role)}`,
    ),
  ]
    .filter(Boolean)
    .join('\n\n');
}
async function apply() {
  const client = businessClient(),
    session = sessionFor(props.sessionId),
    owner = app.key,
    attempt = epoch;
  if (
    !client ||
    !session ||
    !preview.value?.available ||
    saving.value ||
    app.busy
  )
    return;
  if (needsChapter.value && chapters.value.length && chapter.value === '')
    return;
  const current = () =>
    attempt === epoch && owner === app.key && client === businessClient();
  saving.value = true;
  app.busy = true;
  app.busyLabel = '正在更新会话设定';
  try {
    const body: Record<string, unknown> = {
      revision: preview.value.revision,
      apply_work: true,
      work_fingerprint: preview.value.fingerprint,
      ...(needsChapter.value
        ? {
            chapter_index: chapters.value.length ? Number(chapter.value) : null,
          }
        : {}),
    };
    await client.write(
      `/conversations/${client.conversation(session).id}`,
      'PATCH',
      body,
    );
    if (!current()) return;
    await client.refresh(session);
    if (!current()) return;
    confirming.value = false;
    preview.value = {
      ...preview.value,
      changed: false,
      revision: session.revision,
    };
    notify('已将最新作品设定应用到本会话。');
  } catch (e) {
    if (!current()) return;
    if ((e as any).code === 'chapter_mapping_required')
      needsChapter.value = true;
    error.value = (e as Error).message;
  } finally {
    // The busy flag belongs to this account/client, even if its view unmounted.
    if (owner === app.key && client === businessClient()) {
      app.busy = false;
      app.busyLabel = '';
    }
    if (current()) saving.value = false;
  }
}
</script>

<template>
  <div class="stack conversation-work">
    <p v-if="loading" class="muted">正在核对作品设定…</p>
    <template v-else-if="preview?.available && preview.changed">
      <strong>作品设定有新的修改</strong>
      <small class="muted">当前会话保留已采用的设定，确认后才会更新。</small>
      <button
        class="button primary"
        :disabled="app.busy || saving"
        @click="confirming = true"
      >
        应用到本会话
      </button>
    </template>
    <p v-else-if="preview?.available" class="muted">
      本会话已使用最新作品设定。
    </p>
    <p v-else-if="preview" class="muted">
      来源作品已删除，本会话保留已有设定。
    </p>
    <p v-if="error && !confirming" role="alert" class="form-error">
      {{ error }}
    </p>
    <button
      class="button quiet"
      :disabled="loading || saving || app.busy"
      @click="load"
    >
      重新检查设定
    </button>
  </div>
  <Teleport to="body">
    <div
      v-if="confirming"
      class="modal-scrim"
      @click.self="!saving && (confirming = false)"
    >
      <section
        class="dialog glass stack"
        role="dialog"
        aria-modal="true"
        aria-label="应用最新设定"
      >
        <h2>应用最新设定？</h2>
        <p class="muted">
          这会替换本会话的角色或章节设定，并清理旧摘要。聊天原文和存档仍会保留，开场白不会重发。
        </p>
        <details>
          <summary>查看新设定 · {{ preview.proposed.name }}</summary>
          <div class="work-preview">
            <Prose :text="describe(preview.proposed)" />
            <details v-for="(item, index) in chapters" :key="index">
              <summary>{{ Number(index) + 1 }} · {{ item.title }}</summary>
              <Prose :text="item.text || ''" />
            </details>
          </div>
        </details>
        <label v-if="needsChapter && chapters.length" class="field"
          >更新后的当前章节
          <select v-model="chapter" :disabled="saving">
            <option value="" disabled>请选择章节</option>
            <option
              v-for="(item, index) in chapters"
              :key="index"
              :value="String(index)"
            >
              {{ Number(index) + 1 }} · {{ item.title }}
            </option>
          </select>
        </label>
        <p v-if="needsChapter && !chapters.length" class="muted">
          新设定没有章节，确认后清除原章节选择。
        </p>
        <p v-if="error" role="alert" class="form-error">{{ error }}</p>
        <button
          v-if="error"
          class="button quiet"
          :disabled="saving"
          @click="load"
        >
          重新检查设定
        </button>
        <div class="toolbar">
          <button
            class="button quiet"
            :disabled="saving"
            @click="confirming = false"
          >
            取消
          </button>
          <button
            class="button primary"
            :disabled="
              saving || (needsChapter && chapters.length > 0 && chapter === '')
            "
            @click="apply"
          >
            确认应用
          </button>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.conversation-work {
  border-top: 1px solid var(--line);
  padding-top: 16px;
}
.work-preview {
  max-height: 35dvh;
  overflow: auto;
  padding: 12px 0;
}
summary {
  cursor: pointer;
}
</style>
