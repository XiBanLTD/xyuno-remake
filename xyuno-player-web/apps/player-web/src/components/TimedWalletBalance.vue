<script setup lang="ts">
import {formatWalletAmount,walletAmountDecimal} from '../services/commerce-contract';
import type { TimedWallet } from '../services/timed-wallet';

defineProps<{ timed: TimedWallet; label:string }>();
const shanghai = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23',
});
const points = (micro: string) => formatWalletAmount(walletAmountDecimal(BigInt(micro)));
</script>

<template>
  <div class="muted wallet-timed-balance" role="group" :aria-label="label+'电量'">
    <p>{{label}}可用 <strong>{{ points(timed.available) }}</strong> 电量</p>
    <p>最近到期 {{ points(timed.next_expiry.available) }} 电量 ·
      <time :datetime="timed.next_expiry.expires_at">{{ shanghai.format(new Date(timed.next_expiry.expires_at)) }}</time>（北京时间）
    </p>
  </div>
</template>

<style scoped>
.wallet-timed-balance { display: grid; gap: 2px; }
.wallet-timed-balance p { margin: 0; }
</style>
