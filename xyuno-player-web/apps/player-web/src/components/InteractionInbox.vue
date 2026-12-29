<script setup lang="ts">
import { computed } from 'vue';
import { app, back, replaceRoute } from '../../../../packages/web-shared/src/store';
import { messageUnread,type NoticeTab } from '../services/message-unread';
import BackButton from '../../../../packages/web-shared/src/components/BackButton.vue';
import MessageNotifications from './MessageNotifications.vue';


const tabs:{id:NoticeTab;label:string}[]=[
  {id:'like',label:'赞'},{id:'collection',label:'收藏与关注'},{id:'discussion',label:'@和评论'},
];
const tab=computed<NoticeTab>(()=>app.route.page==='commentsAt'?'discussion':tabs.find(item=>item.id===app.route.tab)?.id??'like');
const unread=messageUnread;
</script>
<template>
  <section class="interaction-inbox stack">
    <header class="message-notification-heading">
      <BackButton @click="back()"/>
      <div><small class="muted">LITTLE ECHOES</small><h1>互动消息</h1></div>
    </header>
    <nav class="segmented interaction-tabs" aria-label="互动分类">
      <button v-for="item in tabs" :key="item.id" :aria-label="item.label"
        :aria-describedby="unread?.[item.id] ? 'interaction-unread-' + item.id : undefined"
        :class="{active:tab===item.id}" :aria-pressed="tab===item.id" @click="replaceRoute({page:'likesCollect',tab:item.id})">
        <span class="interaction-label">
          {{ item.label }}
          <span v-if="unread?.[item.id]" class="interaction-unread">
            <span aria-hidden="true">{{ unread[item.id] > 99 ? '99+' : unread[item.id] }}</span>
            <span :id="'interaction-unread-' + item.id" hidden>{{ unread[item.id] }} 条未读</span>
          </span>
        </span>
      </button>
    </nav>
    <MessageNotifications :key="tab" :category="tab==='discussion'?'comments':tab==='collection'?'collection_follow':'like'" />
  </section>
</template>
<style scoped>
.universe-shell .page-outlet .interaction-inbox.stack { gap: 12px; }
.interaction-inbox > .message-notification-heading { display: flex; align-items: center; gap: 12px; }
.interaction-inbox > .message-notification-heading h1 { margin: 0; }
.interaction-inbox > :deep(.message-notifications) {
  width: 100%;
  margin: 0 auto;
  padding: 0 0 24px;
}
.interaction-tabs { display: grid; grid-template-columns: .8fr 1.2fr 1fr; }
.interaction-tabs > button { min-width: 0; padding-inline: 4px; padding-block: 16px 9px; }
.interaction-label { position: relative; }
.interaction-unread {
  position: absolute;
  inset-inline-end: -10px;
  bottom: 95%;
  min-width: 15px;
  padding-inline: 3px;
  border-radius: 10px;
  color: var(--on-accent, var(--paper));
  background: var(--accent);
  font-size: var(--text-12);
  line-height: 1.2;
}
</style>
