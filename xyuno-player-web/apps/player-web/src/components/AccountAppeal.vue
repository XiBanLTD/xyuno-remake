<script setup lang="ts">
import { watchVisibleRefresh, socialRefreshInterval, ticketRefreshPath } from '../services/visible-refresh';
import { computed, ref, watch, onBeforeUnmount } from 'vue';
import { GatewayApi, ApiError } from '../../../../packages/web-shared/src/services/api';
import { randomId } from '../../../../packages/web-shared/src/services/random-id';

const props = defineProps<{ credential: string }>();
const tickets = ref<any[]>([]),
  selected = ref<any>();
const subject = ref('账号使用申诉'),
  text = ref(''),
  actionError = ref(''),
  listError = ref(''),
  detailError = ref(''),
  error = computed(() => actionError.value || listError.value || (selected.value ? detailError.value : '')),
  success = ref('');
const busy = ref(false),
  cursor = ref('');
let generation = 0;
const requests = new Map<string, string>();
async function run(action: (request: GatewayApi['request']) => Promise<void>, failure = actionError) {
  if (busy.value) return;
  const epoch = ++generation,
    key = props.credential.trim(),
    client = new GatewayApi(key);
  const valid = () => epoch === generation && key === props.credential.trim();
  busy.value = true;
  failure.value = '';
  success.value = '';
  const request: GatewayApi['request'] = async (path, method = 'GET', body) => {
    if (!valid()) throw new Error('SK 已切换');
    const signature = JSON.stringify([path, method, body]);
    let id: string | undefined;
    if (method !== 'GET') {
      id = requests.get(signature) || randomId();
      requests.set(signature, id);
    }
    try {
      const result = await client.request(path, method, body, id);
      if (!valid()) throw new Error('SK 已切换');
      requests.delete(signature);
      return result;
    } catch (e) {
      if (
        e instanceof ApiError &&
        e.status >= 400 &&
        e.status < 500 &&
        ![408, 409, 429].includes(e.status)
      )
        requests.delete(signature);
      throw e;
    }
  };
  try {
    await action(request);
  } catch (e) {
    if (valid()) failure.value = (e as Error).message;
  } finally {
    if (valid()) busy.value = false;
  }
}
async function load(more = false) {
  await run(async (request) => {
    const result = await request(
      '/api/v1/support/tickets?limit=30' +
        (more && cursor.value
          ? '&cursor=' + encodeURIComponent(cursor.value)
          : ''),
    );
    tickets.value = more ? [...tickets.value, ...result.items] : result.items;
    cursor.value = result.next_cursor || '';
  }, more ? actionError : listError);
}
async function open(id: string) {
  await run(async (request) => {
    selected.value = await request(
      '/api/v1/support/tickets/' + encodeURIComponent(id),
    );
    detailError.value = '';
  });
}
async function send() {
  await run(async (request) => {
    const result = selected.value
      ? await request(
          '/api/v1/support/tickets/' + selected.value.id + '/messages',
          'POST',
          { text: text.value },
        )
      : await request('/api/v1/support/tickets', 'POST', {
          subject: subject.value,
          text: text.value,
        });
    const id = selected.value?.id || result.id;
    text.value = '';
    selected.value = await request('/api/v1/support/tickets/' + id);
    success.value = '已发送给人工客服';
  });
}
watch(
  () => props.credential,
  (credential, _, cleanup) => {
    generation++;
    requests.clear();
    actionError.value = '';
    listError.value = '';
    detailError.value = '';
    success.value = '';
    cursor.value = '';
    tickets.value = [];
    selected.value = undefined;
    text.value = '';
    busy.value = false;
    // Suspended accounts can only access ticket endpoints. Background reads
    // must not disable the form or replace newer edits and navigation.
    const client = new GatewayApi(credential.trim());
    cleanup(watchVisibleRefresh(async () => {
      if (busy.value) return;
      const epoch = generation;
      const ticket = selected.value;
      const current = () => epoch === generation && !document.hidden && !busy.value && selected.value === ticket;
      try {
        if (ticket) {
          const result = await client.request('/api/v1' + ticketRefreshPath(ticket));
          if (!current()) return;
          detailError.value = '';
          if (!result.unchanged) selected.value = result;
        } else {
          const rows = [];
          let next = '';
          const depth = Math.max(1, Math.ceil(tickets.value.length / 30));
          for (let page = 0; page < depth; page++) {
            const result = await client.request('/api/v1/support/tickets?limit=30' +
              (next ? '&cursor=' + encodeURIComponent(next) : ''));
            if (!current()) return;
            rows.push(...result.items);
            next = result.next_cursor || '';
            if (!next) break;
          }
          listError.value = '';
          tickets.value = rows;
          cursor.value = next;
        }
      } catch (e) {
        if (current() && !tickets.value.length) {
          const failure = ticket ? detailError : listError;
          failure.value = (e as Error).message;
        }
      }
    }, socialRefreshInterval));
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  generation++;
});
</script>

<template>
  <section class="stack" aria-label="账号申诉">
    <h2>人工客服与账号申诉</h2>
    <p class="muted">描述遇到的问题，客服会在工单中回复。</p>
    <p v-if="error" class="status-banner" role="alert">{{ error }}</p>
    <p v-if="success" class="status-banner" role="status">{{ success }}</p>
    <button class="quiet" :disabled="busy" @click="load()">刷新工单</button>
    <button
      v-for="ticket in tickets"
      :key="ticket.id"
      class="button"
      :disabled="busy"
      @click="open(ticket.id)"
    >
      {{ ticket.subject }} ·
      {{ ticket.status === 'closed' ? '已关闭' : '处理中' }}
    </button>
    <button v-if="cursor" class="quiet" :disabled="busy" @click="load(true)">
      更多工单
    </button>
    <template v-if="selected">
      <h3>{{ selected.subject }}</h3>
      <p
        v-for="message in selected.messages"
        :key="message.id"
        style="white-space: pre-wrap"
      >
        {{ message.author_role === 'user' ? '你' : '客服' }}：{{ message.text }}
      </p>
      <button class="quiet" :disabled="busy" @click="selected = undefined">
        新建工单
      </button>
    </template>
    <form v-validate
      v-if="!selected || selected.status !== 'closed'"
      class="stack"
      @submit.prevent="send"
    >
      <label v-if="!selected" class="field"
        >申诉标题<input v-model="subject" required maxlength="160"
      /></label>
      <label class="field"
        >申诉内容<textarea v-model="text" required maxlength="4000" />
      </label>
      <button class="button primary" :disabled="busy">
        发送给客服
      </button>
    </form>
  </section>
</template>
