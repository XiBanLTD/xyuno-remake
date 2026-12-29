<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue';
import { navigate, notify } from '../../../../packages/web-shared/src/store';
import { editorCopies, hasEditorCopies, type SavedEditor } from '../../../../packages/web-shared/src/services/editor-recovery';

const props = defineProps<{ account: string; draft: string; status: string; busy: boolean }>();
const emit = defineEmits<{ restore: [item: SavedEditor] }>();
const dialog = ref<HTMLDialogElement>();
const items = shallowRef<SavedEditor[]>([]);
const available = ref(false);
let version = 0;
watch(() => [props.account, props.draft], async () => {
  const current = ++version;
  dialog.value?.close();
  items.value = [];
  available.value = false;
  try {
    const found = await hasEditorCopies(props.account, props.draft);
    if (current === version) available.value = found;
  } catch { if (current === version) notify('无法读取本机草稿，请检查浏览器存储权限。'); }
}, { immediate: true, flush: 'sync' });

async function show() {
  const current = version;
  try {
    const rows = await editorCopies(props.account, props.draft);
    if (version !== current || !dialog.value) return;
    items.value = rows;
    dialog.value.showModal();
  } catch { notify('读取本机草稿失败，原内容已保留。'); }
}
function select(item: SavedEditor) {
  if (props.busy) return;
  dialog.value?.close();
  if (props.draft) return emit('restore', item);
  const page = item.draft.startsWith('story:') ? 'storyCreate'
    : item.page === 'createAI' || (!item.page && item.idea) ? 'createAI'
    : item.page === 'createSimple' ? 'createSimple' : 'createProBasic';
  navigate({ page, id: item.content.id });
}
</script>

<template>
  <div v-show="available || status" class="local-drafts">
    <span role="status">{{ status || (draft ? '发现本机编辑副本' : '继续本机未完成的创作') }}</span>
    <button class="button chip" type="button" :disabled="busy" @click="show">{{ draft ? '查看版本' : '本机草稿' }}</button>
    <dialog ref="dialog" class="dialog glass local-versions" aria-label="本机草稿" @close="items = []">
      <header><h2>本机草稿</h2><button type="button" class="button quiet" @click="dialog?.close()">关闭</button></header>
      <p>{{ draft ? '恢复会替换编辑器中的内容，不会更改云端草稿。' : '打开作品后，点击「查看版本」选择要恢复的内容。' }}</p>
      <p v-if="!items.length">没有可恢复的版本</p>
      <article v-for="row in items" :key="row.key">
        <div>
          <strong>{{ row.content.name || '未命名作品' }}</strong>
          <small>{{ row.at ? new Date(row.at).toLocaleString() : '旧版本副本' }} · {{ row.draft.startsWith('role:') ? '角色' : '故事' }}</small>
          <p>{{ (row.idea || row.content.introduction || row.content.opening || row.content.prompt || ('identity' in row.content && row.content.identity) || '').slice(0, 70) }}</p>
        </div>
        <button type="button" class="button" :disabled="busy" @click="select(row)">{{ draft ? '恢复此版' : '打开作品' }}</button>
      </article>
    </dialog>
  </div>
</template>

<style scoped>
.local-drafts, .local-versions header, .local-versions article {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
}
.local-drafts { font-size: var(--text-13); }
.local-versions { margin: auto; width: min(92vw, 32rem); max-height: 75dvh; overflow-y: auto; overscroll-behavior: contain; padding: 16px; color: inherit; }
.local-versions article { border-top: 1px solid var(--line); padding: 12px 0; overflow-wrap: anywhere; }
.local-versions small { display: block; margin: 4px 0; opacity: .75; }
.local-versions button { flex-shrink: 0; }
</style>
