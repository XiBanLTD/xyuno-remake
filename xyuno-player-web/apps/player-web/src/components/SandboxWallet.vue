<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { Zap } from '@lucide/vue';
import { app, navigate } from '../../../../packages/web-shared/src/store';
import { productRequest } from '../../../../packages/web-shared/src/services/product';
import { operationError } from '../../../../packages/web-shared/src/services/error-feedback';
import { routeAvailable } from '../../../../packages/web-shared/src/v1023';
import { points } from '../services/v1-wallet';
import '../styles/commerce.css';
type Wallet = { available: number; held: number };
const wallet = ref<Wallet>(), loading = ref(false), error = ref('');
let active = true, sequence = 0;
onBeforeUnmount(() => { active = false; sequence++; });
async function load() {
  const owner = app.key, request = ++sequence;
  const current = () => active && owner === app.key && request === sequence;
  wallet.value = undefined;
  error.value = '';
  if (!app.authenticated || !app.businessMode) return;
  loading.value = true;
  try {
    const result = await productRequest('/commerce/wallet');
    if (current()) wallet.value = result;
  } catch (cause) {
    if (current()) error.value = operationError(cause, '钱包暂时无法读取，请重试。');
  } finally {
    if (current()) loading.value = false;
  }
}
watch(() => [app.key, app.authenticated, app.businessMode], load, { immediate: true });
</script>
<template>
  <section class="stack commerce-wallet commerce-wallet--embedded" aria-label="钱包余额">
    <p v-if="!app.authenticated" class="muted">登录后查看钱包。<button class="button" @click="app.authOpen = true">登录</button></p>
    <p v-else-if="!app.businessMode" class="muted">连接账户后查看钱包。</p>
    <p v-if="loading" role="status">正在读取钱包…</p>
    <p v-if="error" role="alert">{{ error }} <button class="button quiet" @click="load">重新加载钱包</button></p>
    <article v-if="wallet" class="glass commerce-card stack">
      <h2><Zap :size="16" /> 积分余额</h2>
      <p class="wallet-amount"><strong>{{ points(wallet.available) }}</strong> 可用积分</p>
      <p v-if="Number(wallet.held)" class="muted">预占 {{ points(wallet.held) }} 积分</p>
      <p class="muted">沙箱支付仅供模拟体验，不产生真实收付款。</p>
      <div class="toolbar">
        <button v-if="routeAvailable('membership', app.capabilities)" class="button primary" @click="navigate('membership')">购买积分与会员</button>
        <button v-if="routeAvailable('points', app.capabilities)" class="button quiet" @click="navigate('points')">积分明细与订单</button>
      </div>
    </article>
  </section>
</template>
