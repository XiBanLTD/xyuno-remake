<script setup lang="ts">
import { computed, ref } from 'vue';
import { Music2, X } from '@lucide/vue';
import RolePresentationFrame from './RolePresentationFrame.vue';
import type { RolePresentation } from '../../../contracts/types';

const props = withDefaults(defineProps<{ source: string; css?: string; clearance?: number }>(), { clearance: 84 });
const open = ref(false), mounted = ref(false);
const presentation = computed<RolePresentation>(() => ({ version: 2, runtime: 'isolated', showcase: props.source, css: props.css }));
function toggle() {
  mounted.value = true;
  open.value = !open.value;
}
</script>
<template>
  <aside class="conversation-music-player" aria-label="会话音乐播放器"
    :style="{ bottom: Math.max(64, clearance) + 'px' }">
    <button type="button" class="player-toggle" :aria-expanded="open"
      :aria-label="open ? '收起会话播放器' : '展开会话播放器'"
      :title="open ? '收起会话播放器' : '展开会话播放器'" @click="toggle">
      <component :is="open ? X : Music2" :size="21" aria-hidden="true" />
    </button>
    <div v-if="mounted" v-show="open" class="player-surface">
      <RolePresentationFrame :presentation="presentation" persistent-player :before="false" :after="false" title="会话播放器面板"/>
    </div>
  </aside>
</template>
<style scoped>
.conversation-music-player {
  position: absolute; z-index: 3; top: min(8%, 44px); right: 12px;
  width: min(360px, calc(100% - 24px)); min-height: 0;
  display: flex; flex-direction: column; align-items: flex-end; gap: 6px;
  pointer-events: none; overflow: hidden;
}
.player-toggle, .player-surface { pointer-events: auto; }
.player-toggle {
  width: 44px; height: 44px; flex: 0 0 44px; display: grid; place-items: center;
  padding: 0; border-radius: 50%; color: var(--ink); background: var(--surface);
  border: 1px solid var(--line); cursor: pointer;
}
.player-surface { width: 100%; height: 300px; max-height: calc(100% - 50px); min-height: 0; overflow: hidden; }
</style>
