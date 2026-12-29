<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { app } from '../../../../packages/web-shared/src/store';
import { productRequest } from '../../../../packages/web-shared/src/services/product';
import { operationError } from '../../../../packages/web-shared/src/services/error-feedback';
import { checkinDay, points, signedToday } from '../services/v1-wallet';
import '../styles/commerce.css';
type Row = { day: string; amount: string | number };
const items = ref<Row[]>(), loading = ref(false), busy = ref(false), error = ref(''), notice = ref('');
const signed = computed(() => !!items.value && signedToday(items.value));
let active = true, sequence = 0;
onBeforeUnmount(() => { active = false; sequence++; });
async function load() {
  const owner = app.key, request = ++sequence;
  const current = () => active && owner === app.key && request === sequence;
  items.value = undefined;
  error.value = '';
  if (!app.authenticated || !app.businessMode) return;
  loading.value = true;
  try {
    const result = await productRequest('/commerce/checkins?limit=7');
    if (current()) items.value = result.items;
  } catch (cause) {
    if (current()) error.value = operationError(cause, '签到记录暂时无法读取，请重试。');
  } finally {
    if (current()) loading.value = false;
  }
}
async function checkin() {
  if (busy.value || loading.value || signed.value) return;
  const owner = app.key;
  busy.value = true;
  error.value = notice.value = '';
  try {
    const receipt = await productRequest('/commerce/checkins', 'POST', {});
    if (!active || owner !== app.key) return;
    notice.value = receipt.replay ? '今天已经签到过了。' : `签到成功，获得 ${points(receipt.amount)} 积分。`;
  } catch (cause) {
    if (!active || owner !== app.key) return;
    // 响应丢失时记录可能已写入：先读回服务端记录再判断，不让用户重复提交。
    await load();
    if (signed.value) notice.value = '今天的签到已到账，不会重复领取。';
    else error.value = operationError(cause, '签到结果未确认，请重新加载记录后重试。');
    return;
  } finally {
    if (active && owner === app.key) busy.value = false;
  }
  await load();
}
watch(() => [app.key, app.authenticated, app.businessMode], load, { immediate: true });
</script>
<template>
  <section class="stack" aria-label="每日签到">
    <p v-if="!app.authenticated" class="muted">登录后查看签到。<button class="button" @click="app.authOpen = true">登录</button></p>
    <p v-else-if="!app.businessMode" class="muted">连接账户后查看签到。</p>
    <p v-if="loading" role="status">正在核对签到记录…</p>
    <p v-if="error" role="alert">{{ error }} <button class="button quiet" :disabled="busy || loading" @click="load">重新加载签到记录</button></p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <article v-if="items" class="stack glass commerce-card activity-checkin">
      <header class="activity-checkin-heading">
        <h2>每日签到</h2>
        <span class="muted">{{ signed ? '今日已签到' : '今日未签到' }}</span>
      </header>
      <p v-if="!items.length" class="muted">暂无签到记录。</p>
      <ul v-else class="stack">
        <li v-for="row in items" :key="row.day">{{ checkinDay(row) }} · +{{ points(row.amount) }} 积分</li>
      </ul>
      <div class="activity-checkin-actions">
        <button class="button" :class="signed ? 'quiet' : 'primary'" :disabled="signed || busy || loading" @click="checkin">{{ busy ? '签到中…' : signed ? '今日已签到' : '签到领积分' }}</button>
      </div>
    </article>
  </section>
</template>
