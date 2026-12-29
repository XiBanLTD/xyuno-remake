<script setup lang="ts">
import { notificationPages, v1EventCategory } from '../services/notification-pages';
import { v1Features } from '../services/v1-availability';
import { notices, useDelayedPlaceholder } from '../services/page-snapshots';
import { refreshMessageUnread, watchSocialPage } from '../services/message-unread';
import BackButton from '../../../../packages/web-shared/src/components/BackButton.vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { app, back, navigate, notify } from '../../../../packages/web-shared/src/store';
import {
  productRequest,
  type ProductRow,
} from '../../../../packages/web-shared/src/services/product';
import { isV1023Visible } from '../../../../packages/web-shared/src/v1023';
import Icon from '../../../../packages/web-shared/src/components/Icon.vue';
import '../styles/message-notifications.css';

const props = defineProps<{ category: 'like' | 'collection_follow' | 'comments' | 'follows' | 'system' }>();
const owner = app.key;
let alive = true,
  sequence = 0,
  stopEvents: (() => void) | undefined;
let cursor: string | undefined;
const current = () => alive && app.key === owner;
const cached = notices.get(props.category);
const rows = ref<ProductRow[]>(cached?.rows ?? []),
  loading = ref(false),
  loadingOlder = ref(false);
const loadFailed = ref(false),
  readFailed = ref(false),
  before = ref('');
const actionBusy = ref('');
const readThrough = ref(cached?.through ?? '0');
const ready = ref(false);
const placeholder = useDelayedPlaceholder(() => !ready.value && !loadFailed.value && !rows.value.length);
let reading = false,
  refreshQueued = false;
const title = computed(() =>
  ({like:'赞',collection_follow:'收藏与关注',comments:'@和评论',follows:'新增关注',system:'系统消息'})[props.category],
);
const seq = (value: unknown) =>
  /^\d+$/.test(String(value)) ? BigInt(String(value)) : 0n;
const unread = (row: ProductRow) => !row.read_at && seq(row.seq) > seq(readThrough.value);
const merge = (old: ProductRow[], incoming: ProductRow[]) =>
  [
    ...new Map(
      [...old, ...incoming].map((row) => [String(row.seq), row]),
    ).values(),
  ].sort((a, b) =>
    seq(a.seq) > seq(b.seq) ? -1 : seq(a.seq) < seq(b.seq) ? 1 : 0,
  );
function rememberRead(value: unknown) {
  if (seq(value) > seq(readThrough.value)) readThrough.value = String(value);
}
async function markLoadedRead() {
  if (
    !current() ||
    document.visibilityState !== 'visible' ||
    reading ||
    !rows.value.length
  )
    return;
  const displayed=rows.value.filter(unread).slice(0,100);
  if(!displayed.length) return;
  reading = true;
  let succeeded = false;
  try {
    const seqs=displayed.map(row=>String(row.seq));
    // v1 只有按类别的已读游标：已读到本页已显示的最大序号。
    const through=seqs.reduce((top,value)=>seq(value)>seq(top)?value:top,seqs[0]);
    await productRequest('/social/events/read','POST',{category:v1EventCategory(props.category),through_seq:through});
    if (!current() && app.key === owner) void refreshMessageUnread();
    if (!current()) return;
    for(const row of rows.value) if(seqs.includes(String(row.seq))) row.read_at=true;
    readFailed.value = false;
    succeeded = true;
  } catch {
    if (current()) {
      if (!readFailed.value) notify('当前网络不稳定，请重试～ [NET-011]');
      readFailed.value = true;
    }
  } finally {
    reading = false;
    // New notifications may arrive while the earlier receipt is in flight.
    if (succeeded && current()) await markLoadedRead();
  }
}
let pendingLoad: Promise<void> | undefined;
async function load(older = false, manual = false) {
  if (!current() || document.hidden || (older && !before.value)) return;
  if (pendingLoad) {
    if (!older) refreshQueued = true;
    return pendingLoad;
  }
  // The page watcher must await the last catch-up and its read receipts
  // before it refreshes the badge, even if a manual history read started first.
  pendingLoad = drainLoads(older, manual);
  return pendingLoad;
}
async function drainLoads(older: boolean, manual: boolean) {
  try {
    await loadPage(older, manual);
    while (refreshQueued && current() && !document.hidden) {
      refreshQueued = false;
      await loadPage(false, false);
    }
  } finally {
    refreshQueued = false;
    pendingLoad = undefined;
  }
}
async function loadPage(older: boolean, manual: boolean) {
  const attempt = ++sequence;
  if (older) loadingOlder.value = true;
  else loading.value = true;
  try {
    const valid = () => current() && attempt === sequence && !document.hidden;
    const result = await notificationPages(productRequest, props.category, cursor,
      older ? before.value : '', valid);
    if (!result || !valid()) return;
    if (older || cursor === undefined) before.value = result.before;
    if (!older) cursor = result.cursor;
    // The first response replaces the preview, including removed notifications.
    rows.value = merge(ready.value ? rows.value : [], result.items);
    ready.value = true;
    loadFailed.value = false;
    rememberRead(result.through);
    notices.set(props.category, { rows: rows.value.slice(0, 30), through: readThrough.value });
    await nextTick();
    await markLoadedRead();
    if (manual && !refreshQueued && current()) await refreshMessageUnread();
  } catch {
    if (current() && attempt === sequence) {
      if (manual || !loadFailed.value) notify(older ? '当前网络不稳定，请重试～ [NET-010]' : '当前网络不稳定，请重试～ [NET-009]');
      loadFailed.value = true;
    }
  } finally {
    if (current() && attempt === sequence) {
      loading.value = false;
      loadingOlder.value = false;
    }
  }
}
const claiming=ref('');
async function claim(row:ProductRow){
  if(claiming.value || !current() || row.payload.claimed_at)return;
  claiming.value=row.resource_id;
  try{
    const receipt=await productRequest('/commerce/notices/claim','POST',{id:row.resource_id});
    if(!current())return;
    for(const item of rows.value)if(item.kind==='system_notice' && item.resource_id===row.resource_id)
      item.payload.claimed_at=receipt.claimed_at;
    notify(receipt.replay?'这份奖励已领取':'已领取 '+row.payload.label);
  } catch(e){
    if(current())notify((e as Error).message || '领取失败，请稍后重试。');
  } finally {claiming.value=''}
}
function heading(row: ProductRow) {
  if(row.kind==='system_notice')return row.payload.title;
  const names: Record<string, string> = {
    follow:'新增关注',friend_request:'好友申请',friend_accepted:'已成为好友',
    comment:'收到评论',mention:'有人提到了你',comment_like:'评论被赞',
    like: '收到新的赞',
    collection: '作品被收藏',
    support_reply: '客服回复了你的工单',
    work_reviewed: '作品审核结果',
    work_taken_down: '作品已下架',
    creator_reviewed: '创作者申请结果',
    report_resolved: '举报处理结果',
    activity_reviewed: '活动审核结果',
    withdrawal_reviewed: '提现处理结果',
    thread_joined: '会话成员更新',
  };
  return names[row.kind] || row.title || '系统通知';
}
function body(row: ProductRow) {
  const p = row.payload || {};
  const who=p.actor_name || '一位用户';
  if(row.kind==='follow')return who+' 关注了你。';
  if(row.kind==='friend_request')return who+' 申请添加好友。';
  if(row.kind==='friend_accepted')return who+' 通过了好友申请。';
  if(row.kind==='comment_like')return who+' 赞了你的评论。';
  if(row.kind==='comment'||row.kind==='mention')return who+(p.parent_id?' 回复了评论。':row.kind==='comment'?' 发表了评论。':' 在评论中提到了你。');
  if (row.kind === 'like' && p.count != null)
    return `${p.actor_name || '有用户'}点赞了你${p.count}次${p.target_name ? ' · 《' + p.target_name + '》' : ''}。`;
  if (['like', 'collection'].includes(row.kind))
    return `${p.actor_name || '一位用户'}${row.kind === 'like' ? '赞了' : '收藏了'}${p.target_name ? '《' + p.target_name + '》' : p.target_type === 'post' ? '你的动态' : '你的作品'}。`;
  if (row.kind === 'support_reply')
    return '你提交的问题有了新回复，点击查看处理进展。';
  if (row.kind === 'creator_reviewed' && p.status === 'revoked')
    return '创作者标记已撤销，作品、投稿和收益不受影响。' + (p.reason || '');
  if (['work_reviewed', 'creator_reviewed'].includes(row.kind))
    return `${p.status === 'approved' ? '审核已通过。' : p.status === 'rejected' ? '审核未通过。' : '审核状态已更新。'}${p.reason || ''}`;
  if (row.kind === 'work_taken_down') return `《${p.name || '作品'}》已下架。${p.reason || ''}`;
  if (row.kind === 'report_resolved')
    return p.resolution || '你提交的举报已有处理结果。';
  return (
    row.text || p.text || p.reason || row.message || '请查看本条服务通知。'
  );
}
function action(row: ProductRow) {
  if(['comment','mention','comment_like'].includes(row.kind))return row.payload?.target_type==='publication'?'去评论区':'查看动态';
  if(row.kind==='follow')return '查看作者主页';
  if(['friend_accepted','friend_request'].includes(row.kind))return '好友与关系';
  if (
    ['like', 'collection'].includes(row.kind) &&
    row.payload?.target_type === 'publication'
  )
    return '查看作品';
  if (row.kind === 'support_reply') return '查看回复';
  if (['work_reviewed', 'work_taken_down'].includes(row.kind)) return '查看我的创作';
  if (row.kind === 'creator_reviewed') return '查看申请';
  return '';
}
async function openNotification(row: ProductRow) {
  if (actionBusy.value) return;
  actionBusy.value = String(row.seq);
  try {
    if(row.kind==='follow')navigate({page:'authorProfile',id:row.payload?.account_id});
    else if(['friend_accepted','friend_request'].includes(row.kind))navigate('msgAdd');
    else if(['comment','mention','comment_like'].includes(row.kind)){
      if(row.payload?.target_type!=='publication')navigate('moments');
      else {
        const work=await productRequest('/catalog/works/'+encodeURIComponent(row.payload.target_id)+'/interaction');
        if(current() && work) navigate({page:'cardDetail',tab:'public',id:row.payload.target_id,focus:row.resource_id});
      }
    } else if (['like', 'collection'].includes(row.kind)) {
      const work = await productRequest(
        '/discovery/works/' + encodeURIComponent(row.resource_id),
      );
      if (!current()) return;
      const page = work.kind === 'story' ? 'novelDetail' : 'cardDetail';
      if (!isV1023Visible(page)) { notify('该作品类型暂未开放查看。'); return; }
      navigate({ page, id: work.id, tab: 'public' });
    } else if (row.kind === 'support_reply')
      navigate({ page: 'supportTickets', id: row.resource_id });
    else if (['work_reviewed', 'work_taken_down'].includes(row.kind)) navigate('myCreation');
    else if (row.kind === 'creator_reviewed') navigate('creatorApply');
  } catch (e) {
    if (current()) notify(Number((e as { status?: number }).status) === 404
      ? '作品已撤回或暂不可见，通知记录仍保留。'
      : '当前网络不稳定，请重试～ [NET-015]');
  } finally {
    if (current()) actionBusy.value = '';
  }
}
const when = (value: string) => new Date(value).toLocaleString('zh-CN');
onMounted(() => {
  stopEvents = watchSocialPage(() => load(), () =>
    ['like', 'collection_follow', 'comments', 'system'].includes(props.category));
});
onBeforeUnmount(() => {
  alive = false;
  sequence++;
  stopEvents?.();
});
</script>

<template>
  <section class="message-notifications" :aria-label="title">
    <header v-if="category==='follows'||category==='system'" class="message-notification-heading">
      <BackButton @click="back" />
      <div class="page-heading-copy">
        <span class="eyebrow page-ornament" lang="en" aria-hidden="true">{{ category !== 'system' ? 'LITTLE ECHOES' : 'FROM THE UNIVERSE' }}</span>
        <h1>{{ title }}</h1>
      </div>
      <button
        v-if="rows.length || loadFailed"
        class="icon-button"
        aria-label="刷新通知"
        :disabled="loading || loadingOlder"
        @click="readFailed = false; load(false, true)"
      >
        <Icon name="retry" :size="18" />
      </button>
    </header>
    <div v-if="placeholder" class="notification-placeholder" role="status" aria-label="正在读取通知">
      <div v-for="i in 3" :key="i"><i/><span/></div>
    </div>
    <button v-if="loadFailed && category!=='system' && category!=='follows'" class="quiet" :disabled="loading || loadingOlder" @click="load(false,true)">重新加载</button>
    <div v-if="ready && !rows.length && !loadFailed" class="message-notification-empty">
      <Icon :name="category !== 'system' ? 'heart' : 'shield'" :size="32" />
      <p>{{ category !== 'system' ? '还没有收到'+title : '暂无系统消息' }}</p>
      <small>{{
        category !== 'system'
          ? '收到的互动会出现在这里'
          : '审核结果和服务通知会出现在这里'
      }}</small>
    </div>
    <article
      v-for="row in rows"
      :key="row.seq"
      class="message-notification-card glass"
      :data-seq="row.seq"
    >
      <span class="message-notification-symbol" aria-hidden="true"
        ><Icon
          :name="
            (row.kind === 'like' || row.kind === 'comment_like')
              ? 'heart'
              : row.kind === 'collection'
                ? 'bookmark'
                : row.kind === 'follow' ? 'user'
                : ['comment','mention','support_reply'].includes(row.kind)
                  ? 'message'
                  : 'shield'
          "
          :size="20"
      /></span>
      <div class="message-notification-content">
        <h2>
          {{ heading(row)
          }}<i
            v-if="unread(row)"
            class="message-notification-dot"
            aria-label="未读"
          />
        </h2>
        <p :class="{ 'notice-body':row.kind==='system_notice' }">{{ body(row) }}</p>
        <div v-if="v1Features.noticeClaim && row.kind==='system_notice' && row.payload.label" class="notice-reward">
          <strong>{{row.payload.label}}</strong>
          <small v-if="row.payload.reward==='timed_general'">领取后在下一个北京时间凌晨 4 点到期</small>
          <small v-if="row.payload.reward==='membership'">同档会员顺延，不附送开通电量</small>
          <small v-if="row.payload.deadline">领取截止 {{new Date(row.payload.deadline).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}}（北京时间）</small>
          <span v-if="row.payload.claimed_at">已领取</span>
          <span v-else-if="row.payload.deadline && Date.parse(row.payload.deadline)<=Date.now()">已过期</span>
          <button v-else class="button primary" type="button" :disabled="!!claiming" @click="claim(row)">
            {{claiming===row.resource_id?'领取中…':'领取奖励'}}
          </button>
        </div>
        <time>{{ when(row.created_at) }}</time>
        <button
          v-if="action(row)"
          class="quiet message-notification-action"
          :disabled="!!actionBusy"
          @click="openNotification(row)"
        >
          {{ actionBusy === String(row.seq) ? '正在打开…' : action(row)
          }}<Icon name="right" :size="14" />
        </button>
      </div>
    </article>
    <button
      v-if="before"
      class="quiet message-notification-more"
      :disabled="loading || loadingOlder"
      @click="load(true, true)"
    >
      {{ loadingOlder ? '正在读取…' : '更早的通知' }}
    </button>
  </section>
</template>
<style scoped>
.notification-placeholder { display:grid; gap:12px; }
.notification-placeholder div { display:flex; align-items:center; gap:14px; padding:18px 12px; }
.notification-placeholder i,.notification-placeholder span { background:var(--line); border-radius:6px; }
.notification-placeholder i { width:38px; height:38px; border-radius:50%; }
.notification-placeholder span { height:12px; width:60%; box-shadow:0 21px var(--line); margin-bottom:21px; }
</style>

<style scoped>
.notice-reward{display:grid;justify-items:start;gap:8px;margin:12px 0}
.message-notification-content .notice-body{white-space:pre-wrap;overflow-wrap:anywhere;display:block;max-height:none}
</style>
