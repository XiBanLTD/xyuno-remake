<script setup lang="ts">
import BackButton from './BackButton.vue';
import Icon from './Icon.vue';
import ConversationAvatar from './ConversationAvatar.vue';
import type { RoleArtwork } from '../../../contracts/types';
import { useXyunoAnchors } from '../services/xyuno-context';
const anchor = useXyunoAnchors();
withDefaults(
  defineProps<{
    title: string;
    storyTitle?: string;
    cover?: string;
    imageId?: string;
    roleId?: string;
    artwork?: RoleArtwork;
    muted?: boolean;
    kind?: 'role' | 'story';
    audio?: boolean;
    status?: string;
    readonly?: boolean;
    detailAvailable?: boolean;
    settingsPending?: boolean;
  }>(),
  { kind: 'role', status: '持续记录中' },
);
const emit = defineEmits<{
  back: [];
  menu: [];
  audio: [];
  mask: [];
  memory: [];
  settings: [];
  detail: [];
}>();
</script>
<template>
  <header v-bind="anchor('header')" class="reading-header glass role-conversation-header">
    <BackButton
      :disabled="readonly"
      aria-label="返回消息列表"
      v-bind="anchor('back')"
      @click="emit('back')"
    /><button v-if="detailAvailable && !readonly" v-bind="anchor('avatar')" type="button" class="reading-avatar reading-avatar-link"
      :aria-label="kind === 'story' ? '查看剧本详情' : '查看角色卡详情'" @click="emit('detail')"
      ><ConversationAvatar :cover="cover" :image-id="imageId" :role-id="roleId" :name="title" :artwork="artwork"
    /></button><span v-else v-bind="anchor('avatar')" class="reading-avatar"
      ><ConversationAvatar :cover="cover" :image-id="imageId" :role-id="roleId" :name="title" :artwork="artwork"
    /></span>
    <div class="reading-name">
      <h1 v-bind="anchor('title')">{{ title }}</h1>
      <small :class="{ 'story-name': storyTitle }"
        >{{ storyTitle || (kind === 'story' ? '一个世界，许多种可能' : '此刻，只属于你们') }}
        ·
        {{ status }}</small
      >
    </div>
    <div v-bind="anchor('actions')" class="reading-tools">
      <slot name="appearance" />
      <button
        type="button"
        :disabled="readonly"
        class="icon-button"
        :aria-label="muted ? '取消会话静音' : '会话静音'"
        :aria-pressed="muted"
        @click="emit('audio')"
      >
        <Icon :name="muted ? 'mute' : 'volume'" /></button
      ><button
        type="button"
        :disabled="readonly || settingsPending"
        class="icon-button"
        aria-label="对话设置"
        @click="emit('settings')"
      >
        <Icon name="settings" />
      </button>
    </div>
  </header>
</template>
<style scoped>
.reading-header.role-conversation-header .reading-name small.story-name { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.reading-header.role-conversation-header { box-sizing: border-box; height: calc(52px + env(safe-area-inset-top, 0px)); min-height: 52px; padding-block: env(safe-area-inset-top, 0px) 0; }
.reading-header.role-conversation-header .reading-avatar { width: 44px; height: 44px; }
.reading-avatar-link { padding: 0; border: 0; background: transparent; box-shadow: none; cursor: pointer; }
.reading-avatar-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.reading-header.role-conversation-header .reading-name h1 { font-size: var(--text-17); font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

@media (max-width: 760px) {
  .reading-tools :deep(.icon-button[aria-label='角色记忆']) {
    display: none;
  }
}
</style>
