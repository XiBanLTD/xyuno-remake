<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { BookOpen } from '@lucide/vue';
import PublishedWorkGrid from './PublishedWorkGrid.vue';
import { businessClient, navigate, notify } from '../../../../packages/web-shared/src/store';

const client = businessClient();
const owner = client?.account.account_id;
const works = ref<Record<string, any>[]>([]);
const loading = ref(false), failed = ref(false);
const controller = new AbortController();
onBeforeUnmount(() => controller.abort());
const cursor = ref('');
async function load() {
  if (loading.value) return;
  failed.value = false;
  loading.value = true;
  try {
    if (!client || !owner) throw new Error('缺少账号');
    const query = new URLSearchParams({ author_id:owner, kind:'character', view:'card',
      sort:'published', limit:'12', cursor:cursor.value });
    const page = await client.read('/catalog/works?' + query, controller.signal);
    const ids = new Set(works.value.map(item => item.id));
    for (const item of page.items) {
      if (item.author_id !== owner || item.kind !== 'character' || ids.has(item.id)) continue;
      works.value.push(item);
      ids.add(item.id);
    }
    cursor.value = page.next_cursor || '';
  } catch { failed.value = true; }
  finally { loading.value = false; }
}
void load();
</script>
<template>
  <section class="stack profile-works" aria-label="已发布角色">
    <PublishedWorkGrid v-if="works.length" :works="works" @error="notify($event)" />
    <p v-if="loading" role="status">正在加载作品…</p>
    <button v-else-if="failed" class="button" @click="load">作品加载失败，点击重试</button>
    <button v-else-if="cursor" class="button quiet" @click="load">加载更多</button>
    <div v-else-if="!works.length" class="glass panel empty-state">
      <BookOpen :size="30" aria-hidden="true" />
      <h2>还没有作品</h2>
      <p>从「创作」公开发布的角色会出现在这里。</p>
      <button class="button primary" @click="navigate('myCreation')">去创作</button>
    </div>
  </section>
</template>
<style scoped>
@media (max-width: 719px) {
  .profile-works { padding-bottom: 24px; }
}
</style>
