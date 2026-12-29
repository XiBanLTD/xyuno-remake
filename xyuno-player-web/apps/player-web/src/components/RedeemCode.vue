<script setup lang="ts">
import { ref } from 'vue';
import { Ticket } from '@lucide/vue';
import { ApiError } from '../../../../packages/web-shared/src/services/api';
import { productRequest } from '../../../../packages/web-shared/src/services/product';
import { walletAmountDecimal } from '../services/commerce-contract';

const emit = defineEmits<{ redeemed: [] }>();
const code = ref(''), busy = ref(false), error = ref(''), receipt = ref('');
async function redeem() {
  if (busy.value || !code.value.trim()) return;
  busy.value = true;
  error.value = receipt.value = '';
  try {
    const result = await productRequest('/commerce/cdk/redeem','POST',{code:code.value.trim()});
    // v1 只有一种余额，没有 bucket；V4 的账本才区分限时与永久通用电量。
    const type = result.bucket === undefined ? '积分' : result.bucket === 'timed_general' ? '限时通用电量' : '永久通用电量';
    const expiry = result.reward_expires_at ? new Date(result.reward_expires_at).toLocaleString('zh-CN',
      { timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false }) : '';
    receipt.value = (result.replay ? '此码已兑换，未重复发放' : '兑换成功') +
      ' · ' + walletAmountDecimal(BigInt(result.amount)) + ' ' + type + (expiry ? ' · 北京时间 ' + expiry + ' 到期' : '');
    code.value = '';
    emit('redeemed');
  } catch (cause) {
    error.value = cause instanceof ApiError && cause.code==='timed_balance_limit'
      ? '限时通用电量余额将超出上限，请先使用部分电量。兑换码未消耗。'
      : (cause as Error).message || '兑换结果暂时无法确认，请用原码重试。';
  } finally { busy.value = false; }
}
</script>
<template>
  <form class="glass commerce-card redeem" @submit.prevent="redeem">
    <h3><Ticket :size="18" aria-hidden="true" />兑换码</h3>
    <div class="redeem-row">
      <input v-model="code" aria-label="兑换码" placeholder="输入兑换码" maxlength="100" autocomplete="off"
        autocapitalize="none" :spellcheck="false" :disabled="busy" @input="error=receipt=''" />
      <button class="button primary" :disabled="busy || !code.trim()">{{ busy ? '兑换中' : '兑换' }}</button>
    </div>
    <p v-if="receipt" role="status">{{ receipt }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
  </form>
</template>
<style scoped>
.redeem{display:grid;min-width:0;gap:12px}
.redeem h3,.redeem-row{display:flex;align-items:center;gap:8px;margin:0}
.redeem h3 svg{color:var(--accent)}
.redeem-row{min-width:0}
.redeem-row input{min-width:0;flex:1}
.redeem p{font-size:var(--text-14);line-height:1.6;margin:0}
</style>
