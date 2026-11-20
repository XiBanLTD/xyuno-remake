<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { Bookmark, BookmarkCheck } from '@lucide/vue';
import { app, businessClient, navigate, uid } from '../store';
const props = defineProps<{ contentId: string; public?: boolean }>();
const collected = ref(false), loading = ref(true), busy = ref(false), error = ref('');
const ready = ref(false);
let epoch = 0;
let pending: { id: string; remove: boolean; path: string; body: object } | undefined;
const target = computed(() => props.public ? props.contentId : businessClient()?.works.get(props.contentId)?.id);
function guard() { const revision = epoch, owner = app.key; return () => revision === epoch && owner === app.key; }
onBeforeUnmount(() => epoch++);
async function load() {
  ++epoch; pending = undefined; busy.value = false; loading.value = true; error.value = ''; ready.value = false; collected.value = false;
  const client = businessClient(), id = target.value, current = guard();
  if (!client || !id) { loading.value = false; return; }
  try {
    const rows = await client.list('/library/collections');
    if (!current()) return;
    collected.value = rows.some(row => props.public ? row.publication_id === id : row.work_id === id);
    ready.value = true;
  } catch { if (current()) error.value = '收藏状态读取失败，请重试。'; }
  finally { if (current()) loading.value = false; }
}
watch(() => [app.key, props.contentId, props.public], load, { immediate: true });
async function toggle() {
  if (!app.authenticated) { navigate('login'); return; }
  if (busy.value || loading.value) return;
  if (!ready.value) { await load(); return; }
  const client = businessClient(), id = target.value, isPublic = props.public, current = guard();
  if (!client || !id) return;
  busy.value = true; error.value = '';
  try {
    if (!pending) {
      // Re-read before writing: another tab may already have changed it.
      const rows = await client.list('/library/collections');
      if (!current()) return;
      const entry = rows.find(row => isPublic ? row.publication_id === id : row.work_id === id);
      pending = { id: uid(), remove: !!entry, path: '/library/collections' + (entry ? '/' + entry.id : ''),
        body: entry ? {} : isPublic ? { publication_id: id } : { work_id: id } };
    }
    const operation = pending;
    await client.write(operation.path, operation.remove ? 'DELETE' : 'POST', operation.body, operation.id);
    if (!current()) return;
    collected.value = !operation.remove; pending = undefined;
  } catch (e) { if (current()) error.value = (e as Error).message; }
  finally { if (current()) busy.value = false; }
}
</script>
<template>
  <div class="work-collection-action">
    <button type="button" class="button quiet" :disabled="loading || busy || (app.authenticated && !target)" :aria-pressed="collected" @click="toggle">
      <BookmarkCheck v-if="collected" :size="17" aria-hidden="true" /><Bookmark v-else :size="17" aria-hidden="true" />{{ busy ? '正在保存…' : error && !ready ? '重试收藏状态' : collected ? '取消收藏' : '加入卡册' }}
    </button>
    <p v-if="error" class="muted" role="alert">{{ error }}</p>
  </div>
</template>
