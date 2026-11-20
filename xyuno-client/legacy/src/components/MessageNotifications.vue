<script setup lang="ts">
import BackButton from './BackButton.vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { app, back, navigate } from '../store';
import {
  openProductEvents,
  productRequest,
  type ProductRow,
} from '../services/product';
import { isV1023Visible } from '../v1023';
import Icon from './Icon.vue';
import '../styles/message-notifications.css';

const props = defineProps<{ category: 'likes' | 'system' }>();
const owner = app.key;
let alive = true,
  sequence = 0,
  stopEvents: (() => void) | undefined;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
const current = () => alive && app.key === owner;
const rows = ref<ProductRow[]>([]),
  loading = ref(false),
  loadingOlder = ref(false);
const error = ref(''),
  readError = ref(''),
  before = ref('');
const actionBusy = ref(''),
  actionError = ref<{ seq: string; text: string }>();
const readThrough = ref('0');
let reading = false,
  refreshQueued = false;
const title = computed(() =>
  props.category === 'likes' ? '赞和收藏' : '系统消息',
);
const seq = (value: unknown) =>
  /^\d+$/.test(String(value)) ? BigInt(String(value)) : 0n;
const unread = (row: ProductRow) => seq(row.seq) > seq(readThrough.value);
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
  const through = String(rows.value[0].seq);
  if (seq(through) <= seq(readThrough.value)) return;
  reading = true;
  readError.value = '';
  let succeeded = false;
  try {
    const result = await productRequest('/social/events/read', 'POST', {
      category: props.category,
      through_seq: through,
    });
    if (!current()) return;
    rememberRead(result.through_seq || through);
    succeeded = true;
  } catch {
    if (current()) readError.value = '已读状态未保存，未读提示暂时保留。';
  } finally {
    reading = false;
    // New notifications may arrive while the earlier receipt is in flight.
    if (succeeded && current()) void markLoadedRead();
  }
}
async function load(older = false) {
  if (!current() || (older && !before.value)) return;
  if (loading.value || loadingOlder.value) {
    if (!older) refreshQueued = true;
    return;
  }
  const attempt = ++sequence;
  if (older) loadingOlder.value = true;
  else loading.value = true;
  error.value = '';
  try {
    const latest = !older && rows.value[0]?.seq;
    const base = '/social/events?category=' + props.category + '&limit=30';
    let result = await productRequest(
      base +
        (older
          ? '&before=' + encodeURIComponent(before.value)
          : latest
            ? '&after=' + encodeURIComponent(latest)
            : ''),
    );
    if (!current() || attempt !== sequence) return;
    const hadHistory = rows.value.length > 0;
    let incoming = result.items || [];
    // Catch up in forward order so a burst of more than one page cannot leave gaps.
    while (latest && result.has_more && result.items?.length) {
      result = await productRequest(
        base + '&after=' + encodeURIComponent(result.next_cursor),
      );
      if (!current() || attempt !== sequence) return;
      incoming = [...incoming, ...(result.items || [])];
    }
    rows.value = merge(rows.value, incoming);
    if (older || !hadHistory) before.value = result.before_cursor || '';
    rememberRead(result.read_through);
    await nextTick();
    void markLoadedRead();
  } catch (e) {
    if (current() && attempt === sequence)
      error.value = (e as Error).message || '通知暂时无法加载，请重试。';
  } finally {
    if (current() && attempt === sequence) {
      loading.value = false;
      loadingOlder.value = false;
      if (refreshQueued) {
        refreshQueued = false;
        void load();
      }
    }
  }
}
function heading(row: ProductRow) {
  const names: Record<string, string> = {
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
  if (row.kind === 'like' && p.count != null)
    return `${p.actor_name || '有用户'}点赞了你${p.count}次${p.target_name ? ' · 《' + p.target_name + '》' : ''}。`;
  if (['like', 'collection'].includes(row.kind))
    return `${p.actor_name || '一位用户'}${row.kind === 'like' ? '赞了' : '收藏了'}${p.target_name ? '《' + p.target_name + '》' : p.target_type === 'post' ? '你的动态' : '你的作品'}。`;
  if (row.kind === 'support_reply')
    return '你提交的问题有了新回复，点击查看处理进展。';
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
  actionError.value = undefined;
  try {
    if (['like', 'collection'].includes(row.kind)) {
      const work = await productRequest(
        '/discovery/works/' + encodeURIComponent(row.resource_id),
      );
      if (!current()) return;
      const page = work.kind === 'story' ? 'novelDetail' : 'cardDetail';
      if (!isV1023Visible(page)) throw new Error('该作品类型暂未开放查看。');
      navigate({ page, id: work.id, tab: 'public' });
    } else if (row.kind === 'support_reply')
      navigate({ page: 'supportTickets', id: row.resource_id });
    else if (['work_reviewed', 'work_taken_down'].includes(row.kind)) navigate('myCreation');
    else if (row.kind === 'creator_reviewed') navigate('creatorApply');
  } catch (e) {
    if (current())
      actionError.value = {
        seq: String(row.seq),
        text:
          Number((e as { status?: number }).status) === 404
            ? '作品已撤回或暂不可见，通知记录仍保留。'
            : (e as Error).message,
      };
  } finally {
    if (current()) actionBusy.value = '';
  }
}
const when = (value: string) => new Date(value).toLocaleString('zh-CN');
onMounted(() => {
  void load();
  stopEvents = openProductEvents((event) => {
    const interaction = ['like', 'collection'].includes(event.kind);
    if (
      [
        'follow',
        'friend_request',
        'friend_accepted',
        'comment',
        'mention',
        'message',
      ].includes(event.kind)
    )
      return;
    if ((props.category === 'likes') !== interaction) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      if (current()) void load();
    }, 200);
  });
  document.addEventListener('visibilitychange', markLoadedRead);
});
onBeforeUnmount(() => {
  alive = false;
  sequence++;
  stopEvents?.();
  clearTimeout(refreshTimer);
  document.removeEventListener('visibilitychange', markLoadedRead);
});
</script>

<template>
  <section class="message-notifications" :aria-label="title">
    <header class="message-notification-heading">
      <BackButton @click="back" />
      <div class="page-heading-copy">
        <span class="eyebrow page-ornament" lang="en" aria-hidden="true">{{ category === 'likes' ? 'LITTLE ECHOES' : 'FROM THE UNIVERSE' }}</span>
        <h1>{{ title }}</h1>
      </div>
      <button
        v-if="rows.length"
        class="icon-button"
        aria-label="刷新通知"
        :disabled="loading || loadingOlder"
        @click="load()"
      >
        <Icon name="retry" :size="18" />
      </button>
    </header>
    <p v-if="error" class="message-notification-error status-banner" role="alert">
      {{ error
      }}<button
        class="quiet"
        :disabled="loading || loadingOlder"
        @click="load()"
      >
        重试
      </button>
    </p>
    <p v-if="readError" class="message-notification-error status-banner" role="alert">
      {{ readError
      }}<button class="quiet" @click="markLoadedRead">重试保存已读</button>
    </p>
    <p
      v-if="loading && !rows.length"
      class="message-notification-empty"
      role="status"
    >
      正在读取通知…
    </p>
    <div v-else-if="!rows.length && !error" class="message-notification-empty">
      <Icon :name="category === 'likes' ? 'heart' : 'shield'" :size="32" />
      <p>{{ category === 'likes' ? '还没有收到赞或收藏' : '暂无系统消息' }}</p>
      <small>{{
        category === 'likes'
          ? '作品收到的赞和收藏会出现在这里'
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
            row.kind === 'like'
              ? 'heart'
              : row.kind === 'collection'
                ? 'bookmark'
                : row.kind === 'support_reply'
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
        <p>{{ body(row) }}</p>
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
        <p
          v-if="actionError?.seq === String(row.seq)"
          class="message-notification-error status-banner"
          role="alert"
        >
          {{ actionError.text }}
        </p>
      </div>
    </article>
    <button
      v-if="before"
      class="quiet message-notification-more"
      :disabled="loading || loadingOlder"
      @click="load(true)"
    >
      {{ loadingOlder ? '正在读取…' : '更早的通知' }}
    </button>
  </section>
</template>
