<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount } from 'vue';
import { Share2, MessageCircle } from '@lucide/vue';
import type { RoleCard } from '../types';
import RoleCardView from './RoleCard.vue';
import PublicationLikeButton from './PublicationLikeButton.vue';
import WorkCollectionButton from './WorkCollectionButton.vue';
import RoleShareDialog from './RoleShareDialog.vue';
const props = defineProps<{ role: RoleCard; author?: { id: string; name?: string; bio?: string; followed?: boolean }; public: boolean; counts?: { likes: number; collections: number; comments: number }; liked?: boolean; starting?: boolean; following?: boolean; busy?: boolean }>();
const emit = defineEmits<{ start: []; like: [cancel: boolean]; follow: []; clearance: [value: number] }>();
const shareOpen = ref(false), actions = ref<HTMLElement>();
let observer: ResizeObserver | undefined;
function measureActions() {
  const el = actions.value;
  emit('clearance', el && getComputedStyle(el).position === 'fixed' ? Math.max(0, innerHeight - el.getBoundingClientRect().top) + 13 : 0);
}
onMounted(() => { observer = new ResizeObserver(measureActions); if (actions.value) observer.observe(actions.value); window.addEventListener('resize', measureActions); measureActions(); });
onBeforeUnmount(() => { observer?.disconnect(); window.removeEventListener('resize', measureActions); });
const coverRole = computed(() => ({ ...props.role, subtitle: '', introduction: '', tags: [] }));
</script>
<template>
  <div class="role-detail stack">
    <section class="role-detail-overview">
      <div class="role-detail-cover">
        <RoleCardView :role="coverRole" variant="shelf" status="" preview />
      </div>
      <div class="role-detail-identity">
        <div class="role-detail-title">
          <h1 :class="{ 'role-detail-title--featured': role.featured }">{{ role.name }}</h1>
          <span v-if="role.featured" class="role-detail-featured-mark" aria-label="加精作品" title="加精作品">精</span>
          <button type="button" class="icon-button role-detail-share" aria-label="分享卡片" title="分享卡片" @click="shareOpen = true"><Share2 :size="18" aria-hidden="true" /></button>
        </div>
        <p v-if="role.subtitle" class="muted">{{ role.subtitle }}</p>
        <div v-if="role.tags.length" class="content-tags"><span v-for="tag in role.tags" :key="tag" class="badge">{{ tag }}</span></div>
      </div>
    </section>
    <section class="role-detail-introduction">
      <h2>角色卡介绍</h2>
      <p>{{ role.introduction || '还没有填写角色介绍。' }}</p>
      <WorkCollectionButton :content-id="role.id" :public="public" />
      <slot name="management" />
    </section>
    <footer ref="actions" class="role-detail-actions">
      <PublicationLikeButton v-if="public" class="glass" :count="counts?.likes || 0" :liked="liked" :name="role.name" :disabled="!counts" @like="cancel => emit('like', cancel)" />
      <button type="button" class="button primary" :disabled="busy || starting" @click="emit('start')"><MessageCircle :size="18" aria-hidden="true" />{{ starting ? '正在打开…' : '聊天' }}</button>
    </footer>
    <RoleShareDialog v-if="shareOpen" :card="role" :author="author?.name" @close="shareOpen = false" />
  </div>
</template>
<style scoped>
.role-detail { gap: 13px; width: 100%; max-width: 680px; margin-inline: auto; font-family: var(--sans); }
.role-detail-overview { display: grid; gap: 13px; }
.role-detail-cover { width: 100%; margin: 0 auto 5px; }
.role-detail-cover :deep(.role-card.role-card) { width: 100%; aspect-ratio: 3 / 4; margin: 0; border-radius: 23px; box-shadow: var(--shadow); }
.role-detail-cover :deep(.card-info) { display: none; }
.role-detail-cover :deep(.role-card__cover:hover img) { transform: none; }
.role-detail-identity { display: grid; gap: 9px; min-width: 0; }
.role-detail-title { display: flex; align-items: center; gap: 13px; justify-content: space-between; }
h1 { font: 500 var(--text-22)/1.5 var(--sans); margin: 0; min-width: 0; overflow-wrap: anywhere; }
h1.role-detail-title--featured {
  color: color-mix(in srgb, hsl(42 78% 62%) 74%, var(--ink));
  background: linear-gradient(110deg, color-mix(in srgb, hsl(42 78% 62%) 78%, var(--ink)), color-mix(in srgb, var(--ink) 90%, transparent) 42%, color-mix(in srgb, hsl(42 78% 62%) 88%, var(--ink)) 58%, color-mix(in srgb, hsl(42 78% 62%) 78%, var(--ink)));
  background-size: 220% 100%;
  -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent;
  animation: role-detail-featured-sheen 4.8s var(--ease-out) infinite;
}
.role-detail-featured-mark { flex: none; display: inline-grid; place-items: center; width: 1.7em; height: 1.7em; border: 1px solid color-mix(in srgb, hsl(42 78% 62%) 56%, var(--line)); border-radius: 5px; color: color-mix(in srgb, hsl(42 78% 62%) 76%, var(--ink)); background: color-mix(in srgb, hsl(42 78% 62%) 14%, transparent); font-size: var(--text-12); font-weight: 700; }
@keyframes role-detail-featured-sheen { from { background-position: 180% 0; } to { background-position: -40% 0; } }
h2 { font: 500 var(--text-17)/1.5 var(--sans); margin: 0 0 9px; color: var(--ink); }
p { font: 400 var(--text-15)/1.95 var(--sans); margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
@media (prefers-reduced-motion: reduce) { h1.role-detail-title--featured { animation: none; } }
.content-tags { margin: 0; gap: 6px; }
.role-detail-share { flex: none; min-height: 44px; padding-inline: 0; background: transparent; border: 0; box-shadow: none; }
.role-detail-introduction { padding-block: 13px; }
.role-detail-actions { position: sticky; bottom: max(20px, env(safe-area-inset-bottom)); z-index: 30; display: flex; align-items: center; justify-content: flex-end; gap: 10px; isolation: isolate; }
/* The preview has two actions, not a second glass capsule around them. Fade
   the page behind the dock; each action uses the shared material once. */
.role-detail-actions::before { content: ''; position: absolute; inset: -20px -14px calc(-1 * max(20px, env(safe-area-inset-bottom))); z-index: -1; pointer-events: none; background: linear-gradient(0deg, var(--paper), color-mix(in srgb, var(--paper) 90%, transparent) 55%, transparent); }
.role-detail-actions :deep(.publication-like) { flex-direction: row; gap: 8px; color: var(--accent); flex: 4; border-radius: 14px; font-size: var(--text-15); font-weight: 500; }
.role-detail-actions > .button { flex: 5; min-height: 44px; }
@media (min-width: 701px) {
  .role-detail-overview { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); align-items: center; gap: 3.3%; }
  .role-detail-cover { width: 100%; }
  .role-detail-title { align-items: flex-start; flex-direction: column; }
}
@media (max-width: 700px) {
  .role-detail-actions { position: fixed; left: 14px; right: 14px; bottom: max(20px, env(safe-area-inset-bottom)); }
}
</style>
