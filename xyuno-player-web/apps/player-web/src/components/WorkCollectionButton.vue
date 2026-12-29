<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { Bookmark, BookmarkCheck } from '@lucide/vue';
import { app, businessClient, navigate, notify, uid } from '../../../../packages/web-shared/src/store';
import { conversationDetailTarget } from '../services/conversation-detail-target';
const props = defineProps<{ contentId: string; public?: boolean; primary?: boolean; roleRoom?: boolean }>();
const collected = ref(false), loading = ref(true), busy = ref(false);
const ready = ref(false);
let epoch = 0;
let pending: { id: string; remove: boolean; path: string; body: object } | undefined;
const work = computed(() => {
  if (!app.authenticated) return;
  const works = businessClient()?.works;
  return works?.get(props.contentId) || [...(works?.values() || [])].find(row => row.id === props.contentId);
});
const source = computed(() => {
  if (props.public || !work.value || !(props.roleRoom || work.value.kind === 'character')) return;
  const detail = conversationDetailTarget({ kind:'role', contentId:props.contentId }, app.data.roles, [work.value]);
  return detail?.tab === 'public' ? detail.id : undefined;
});
const isPublication = computed(() => props.public || !!source.value);
const target = computed(() => props.public ? props.contentId : source.value || work.value?.id);
function guard() { const revision = epoch, owner = app.key; return () => revision === epoch && owner === app.key; }
onBeforeUnmount(() => epoch++);
async function load() {
  ++epoch; pending = undefined; busy.value = false; loading.value = true; ready.value = false; collected.value = false;
  const client = businessClient(), id = target.value, current = guard();
  if (!client || !id) { loading.value = false; return; }
  try {
    const rows = await client.list('/library/collections');
    if (!current()) return;
    collected.value = rows.some(row => isPublication.value ? row.publication_id === id : row.work_id === id);
    ready.value = true;
  } catch { if (current()) notify('当前网络不稳定，请重试～ [NET-006]'); }
  finally { if (current()) loading.value = false; }
}
watch(() => [app.key, props.contentId, props.public, target.value], load, { immediate: true });
async function toggle() {
  if (!app.authenticated) { navigate('login'); return; }
  if (busy.value || loading.value) return;
  if (!ready.value) { await load(); return; }
  const client = businessClient(), id = target.value, isPublic = isPublication.value, current = guard();
  if (!client || !id) return;
  busy.value = true;
  try {
    if (!pending) {
      // Re-read before writing: another tab may already have changed it.
      const rows = await client.list('/library/collections');
      if (!current()) return;
      const entry = rows.find(row => isPublic ? row.publication_id === id : row.work_id === id);
      if (!!entry !== collected.value) { collected.value = !!entry; return; }
      pending = { id: uid(), remove: !!entry, path: '/library/collections' + (entry ? '/' + entry.id : ''),
        body: entry ? {} : isPublic ? { publication_id: id, role_work_id: source.value ? work.value?.id : undefined } : { work_id: id } };
    }
    const operation = pending;
    await client.write(operation.path, operation.remove ? 'DELETE' : 'POST', operation.body, operation.id);
    if (!current()) return;
    collected.value = !operation.remove; pending = undefined;
  } catch (error: any) {
    if (current() && ['not_found','youth_restricted','forbidden'].includes(error?.code)) {
      pending = undefined;
      notify('原作品已撤回或暂不可访问，无法收藏。');
      return;
    }
    if (current()) notify(pending ? '当前网络不稳定，请重试～ [NET-007]' : '当前网络不稳定，请重试～ [NET-008]');
  }
  finally { if (current()) busy.value = false; }
}
</script>
<template>
  <div class="work-collection-action">
    <button type="button" class="button" :class="primary ? 'primary' : 'quiet'" :disabled="loading || busy || (app.authenticated && !target)" :aria-pressed="collected" @click="toggle">
      <BookmarkCheck v-if="collected" :size="17" aria-hidden="true" /><Bookmark v-else :size="17" aria-hidden="true" />{{ app.authenticated && !target ? '无法确认作品来源' : busy ? '正在保存…' : target && app.authenticated && !loading && !ready ? '重试收藏状态' : collected ? '取消收藏' : '加入卡册' }}
    </button>
  </div>
</template>
