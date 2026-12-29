<script setup lang="ts">
import UserBadges from '../../../../packages/web-shared/src/UserBadges.vue';
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue';
import { Share2, Plus, UserRound } from '@lucide/vue';
import type { RoleCard } from '../../../../packages/contracts/types';
import RoleCardView from '../../../../packages/web-shared/src/components/RoleCard.vue';
import PublicationLikeButton from '../../../../packages/web-shared/src/components/PublicationLikeButton.vue';
import WorkCollectionButton from './WorkCollectionButton.vue';
import RoleShareDialog from './RoleShareDialog.vue';
import { resolvePortrait } from '../../../../packages/web-shared/src/store';
import { storiesOf } from '../../../../packages/contracts/runtime/story-lines.mjs';
const props = defineProps<{ role: RoleCard; author?: { id: string; name?: string; bio?: string; avatar?: string; badges?:{name:string;icon:string;color:string}[]; creator?:boolean; character_count?:number; followed?: boolean }; public: boolean; ownAuthor?: boolean; counts?: { likes: number; collections: number; comments: number }; liked?: boolean; starting?: boolean; following?: boolean; busy?: boolean }>();
const emit = defineEmits<{ start: [storyId:string]; like: [cancel: boolean]; author: []; follow: []; clearance: [value: number] }>();
const shareOpen = ref(false), actions = ref<HTMLElement>();
let observer: ResizeObserver | undefined;
function measureActions() {
  const el = actions.value;
  emit('clearance', el && getComputedStyle(el).position === 'fixed' ? Math.max(0, innerHeight - el.getBoundingClientRect().top) + 13 : 0);
}
onMounted(() => { observer = new ResizeObserver(measureActions); if (actions.value) observer.observe(actions.value); window.addEventListener('resize', measureActions); measureActions(); });
onBeforeUnmount(() => { observer?.disconnect(); window.removeEventListener('resize', measureActions); });
const lines = computed(()=>storiesOf(props.role));
const backgrounds = ref<Record<string,string>>({});
watch(lines, async (stories, _, cleanup) => {
  let current = true;
  cleanup(() => { current = false; });
  backgrounds.value = {};
  await Promise.all([...new Set(stories.map(line=>line.backgroundImageId).filter((id):id is string=>!!id))].map(async id=>{
    try {const url=await resolvePortrait(id); if(current && url) backgrounds.value[id]=url;} catch { /* Retain paper background. */ }
  }));
}, { immediate: true });
const coverRole = computed(() => ({ ...props.role, subtitle: '', introduction: '', tags: [] }));
const avatar = computed(() => {
  const src = props.author?.avatar || '';
  return /^(data:image\/|blob:|https?:\/\/|\/)/i.test(src) ? src : '';
});
const avatarStatus = ref<'loading' | 'ready' | 'failed'>('loading');
watch(avatar, () => { avatarStatus.value = 'loading'; });
</script>
<template>
  <div class="role-detail stack">
    <section class="role-detail-overview">
      <div class="role-detail-cover">
        <RoleCardView :role="coverRole" :aspect="5 / 6" variant="shelf" status="" preview />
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
    <section v-if="author && (public || role.sourcePublicationId)" class="role-detail-author" aria-label="作者">
      <button type="button" class="quiet role-detail-author-link" @click="emit('author')">
        <span class="role-detail-author-avatar">
          <UserRound :size="18" aria-hidden="true" />
          <img v-if="avatar && avatarStatus !== 'failed'" :key="avatar" :src="avatar" alt="" @error="avatarStatus = 'failed'" />
        </span>
        <span class="role-detail-author-copy"><span class="role-detail-author-name">{{ author.name || '创作者' }} <UserBadges :items="author.badges"/></span>
          <span v-if="author.bio || author.character_count != null" class="muted role-detail-author-bio">{{ [author.bio, author.character_count != null ? author.character_count + ' 张卡' : ''].filter(Boolean).join(' · ') }}</span>
        </span>
      </button>
      <button v-if="public && !ownAuthor" type="button" class="role-detail-follow" :class="{ 'is-followed': author.followed }"
        :aria-pressed="Boolean(author.followed)" :disabled="busy || following" @click="emit('follow')">
        <Plus v-if="!author.followed" :size="13" aria-hidden="true" />{{ author.followed ? '已关注' : '关注' }}
      </button>
    </section>
    <div v-else class="role-author glass">
      <span class="author-avatar" :class="{ initial: !avatar || avatarStatus !== 'ready' }" aria-hidden="true">
        <img v-if="avatar && avatarStatus !== 'failed'" :key="avatar" :src="avatar" alt=""
          :class="{ ready: avatarStatus === 'ready' }" @load="avatarStatus = 'ready'" @error="avatarStatus = 'failed'" />
      </span>
      <span class="author-name">{{ author?.name || '佚名' }}</span>
    </div>
    <section class="role-detail-introduction">
      <h2>角色卡介绍</h2>
      <p>{{ role.introduction || '还没有填写角色介绍。' }}</p>
      <slot name="management" />
    </section>
    <section><div class="worldline-heading"><h2>{{ lines.length>1?'选择你的世界线':'开始你的故事' }}</h2><small>{{ lines.length }} 条</small></div>
      <button v-for="line in lines" :key="line.id" type="button" class="story-entry"
        :class="{ illustrated: backgrounds[line.backgroundImageId || ''] }"
        :disabled="busy || starting" :aria-label="'进入聊天：' + (line.title || '世界线1')" @click="emit('start', line.id)">
        <img v-if="backgrounds[line.backgroundImageId || '']" :src="backgrounds[line.backgroundImageId || '']" alt="" />
        <span><strong>{{ line.title || '世界线1' }}</strong><small v-if="line.intro">{{ line.intro }}</small></span>
      </button>
    </section>
    <slot name="discussion" />
    <footer ref="actions" class="role-detail-actions">
      <PublicationLikeButton class="glass" :count="counts?.likes || 0" :liked="liked" :name="role.name" :disabled="!public || !counts" @like="cancel => emit('like', cancel)" />
      <WorkCollectionButton :content-id="role.id" :public="public" primary />
    </footer>
    <RoleShareDialog v-if="shareOpen" :card="role" :author="author?.name" @close="shareOpen = false" />
  </div>
</template>
<style scoped>
.role-detail { gap: 13px; width: 100%; max-width: 680px; margin-inline: auto; font-family: var(--sans); }
.role-detail-overview { display: grid; gap: 13px; }
.role-detail-cover { width: 100%; margin: 0 auto 5px; }
.role-detail-cover :deep(.role-card.role-card) { width: 100%; margin: 0; border-radius: 23px; box-shadow: var(--shadow); }
.role-detail-cover :deep(.card-info) { display: none; }
.role-detail-cover :deep(.role-card__cover:hover img) { transform: none; }
.role-detail-identity { display: grid; gap: 9px; min-width: 0; }
.role-detail-title { display: flex; align-items: center; gap: 13px; justify-content: space-between; }
h1 { font: 500 var(--text-22)/1.5 var(--sans); margin: 0; min-width: 0; overflow-wrap: anywhere; }
h1.role-detail-title--featured {
  font-family: XinFeatured, var(--serif);
  font-weight: 700;
}
.role-detail-featured-mark { flex: none; display: inline-grid; place-items: center; width: 1.7em; height: 1.7em; font-size: var(--text-12); font-weight: 700; }
h2 { font: 500 var(--text-15)/1.6 var(--sans); margin: 0 0 8px; color: var(--ink); }
p { font: 400 var(--text-15)/1.95 var(--sans); margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.content-tags { margin: 0; gap: 6px; }
.role-detail-share { flex: none; min-height: 44px; padding-inline: 0; background: transparent; border: 0; box-shadow: none; }
.role-detail-introduction > p { font: 400 var(--text-13)/1.85 var(--sans); }
.role-detail-actions { position: sticky; bottom: max(20px, env(safe-area-inset-bottom)); z-index: 30; display: flex; align-items: center; justify-content: flex-end; gap: 12px; isolation: isolate; }
/* The preview has two actions, not a second glass capsule around them. Fade
   the page behind the dock; each action uses the shared material once. */
.role-detail-actions::before { content: ''; position: absolute; inset: -20px -14px calc(-1 * max(20px, env(safe-area-inset-bottom))); z-index: -1; pointer-events: none; background: linear-gradient(0deg, var(--paper), color-mix(in srgb, var(--paper) 90%, transparent) 55%, transparent); }
.role-detail-actions :deep(.publication-like) { flex-direction: row; gap: 8px; color: var(--accent); flex: 1; border-radius: 14px; font-size: var(--text-15); font-weight: 500; }
.role-detail-actions .work-collection-action { flex: 1; }
.role-detail-actions > :deep(*) { min-width: 0; box-sizing:border-box; }
.role-detail-actions > :deep(.publication-like) {height:44px; flex:1 1 0; padding:0;}
.role-detail-actions { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); }
.role-detail-actions :deep(.work-collection-action .button) { width: 100%; height: 44px; border-radius: 14px; }
.role-author { display: flex; align-items: center; gap: 6px; padding: 9px 11px; border-radius: 18px; }
.role-author .author-avatar { position: relative; flex: none; width: 44px; height: 44px; margin-right: 3px; border-radius: 50%; overflow: hidden; background: radial-gradient(circle at 34% 28%, #a98ea0, #6d5462 62%, #4a3742); }
.author-avatar::after { content: ''; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 .75px rgb(255 255 255 / .55); }
.author-avatar img { display: block; width: 100%; height: 100%; border-radius: inherit; object-fit: cover; visibility: hidden; }
.author-avatar img.ready { visibility: visible; }
.role-author .author-name { min-width: 0; overflow-wrap: anywhere; font: 500 var(--text-15)/1.6 var(--sans); }
.role-author small { flex: none; display: inline-flex; align-items: center; min-height: 20px; padding-inline: 8px; border-radius: 999px; color: var(--accent); background: color-mix(in srgb,var(--accent) 14%,transparent); font: 400 var(--text-12)/1 var(--sans); }
.worldline-heading { display: flex; align-items: baseline; gap: 6px; }
.worldline-heading small { color: var(--muted); font-size: var(--text-12); }
.story-entry strong { font: 500 var(--text-15)/1.4 var(--sans); }
.story-entry small { font: 400 var(--text-13)/1.5 var(--sans); color: var(--muted); }
.story-entry.illustrated small { color: rgb(255 255 255 / .88); }
.story-entry { display: flex; align-items: center; width: 100%; text-align: start; color: var(--ink); position: relative; isolation: isolate; overflow: hidden; box-sizing: border-box; height: 74px; padding: 0 12px; border: 0; border-radius: 23px; background: var(--surface-solid, var(--paper)); }
.story-entry:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.story-entry img, .story-entry.illustrated::before { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; z-index: -2; }
.story-entry.illustrated::before { content: ''; background: linear-gradient(90deg,rgba(10,9,13,.86),rgba(10,9,13,.30)); z-index: -1; }
.story-entry.illustrated { color: white; }
.story-entry + .story-entry { margin-top:12px; }
.story-entry > span { flex: 1; min-width: 0; }
.story-entry strong, .story-entry small { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
@media (min-width: 701px) {
  .role-detail-overview { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); align-items: center; gap: 3.3%; }
  .role-detail-cover { width: 100%; }
  .role-detail-title { align-items: flex-start; flex-direction: column; }
}
@media (max-width: 700px) {
  .role-detail-actions { position: fixed; left: 14px; right: 14px; bottom: max(20px, env(safe-area-inset-bottom)); }
}
.role-detail.role-detail .role-detail-author { display: flex; align-items: center; gap: 11px; padding: 12px 13px; border: 1px solid var(--border); border-radius: 18px; background: hsl(var(--hue) calc(var(--saturation) * .3) 60% / .05); }
:root[data-theme='light'] .role-detail-author { background: hsl(0 0% 100% / .58); }
.role-detail-author-link { justify-content: flex-start; padding: 0; min-height: 44px; background: none; border: 0; box-shadow: none; display: flex; align-items: center; gap: 11px; min-width: 0; flex: 1; text-align: start; }
.role-detail-author-avatar { position: relative; display: grid; place-items: center; width: 44px; height: 44px; flex: none; overflow: hidden; border-radius: 50%; color: hsl(0 0% 100% / .8); background: radial-gradient(circle at 50% 34%, hsl(var(--hue) calc(var(--saturation) * .7) 62% / .9), hsl(var(--hue) calc(var(--saturation) * .5) 30% / .95)); box-shadow: inset 0 1px hsl(0 0% 100% / .3), 0 2px 8px -4px #0008; }
.role-detail-author-avatar :deep(img) { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.role-detail-author-copy { display: grid; gap: 1px; min-width: 0; }
.role-detail-author-name { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: var(--text-15); line-height: 1.4; font-weight: 500; color: var(--ink); }
.role-detail-author-name .badge { font-size: var(--text-12); padding: 0 6px; line-height: 18px; }
.role-detail-author-bio { font-size: var(--text-12); line-height: 1.5; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.role-detail .role-detail-follow { margin-inline-start: auto; flex: none; display: inline-flex; align-items: center; justify-content: center; gap: 5px; height: 34px; min-height: 34px; padding: 0 15px; border-radius: 14px; font: 500 var(--text-13)/1.4 var(--serif); color: var(--accent); background: hsl(var(--hue) calc(var(--saturation) * .7) 70% / .14); border: .5px solid hsl(var(--hue) calc(var(--saturation) * .7) 70% / .34); }
.role-detail .role-detail-follow:hover { background: hsl(var(--hue) calc(var(--saturation) * .7) 70% / .2); }
.role-detail .role-detail-follow.is-followed { color: var(--muted); background: hsl(var(--hue) calc(var(--saturation) * .2) 60% / .08); border-color: var(--border); }
</style>
