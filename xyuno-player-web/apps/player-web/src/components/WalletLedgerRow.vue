<script setup lang="ts">
import { ledgerTime } from '../services/ledger-display';

defineProps<{
  plain?: boolean;
  createdAt: string;
  label?: string;
  amount?: string;
  direction: string;
  credit?: boolean;
}>();
</script>

<template>
  <li v-if="plain"><slot /><slot name="actions" /></li>
  <li v-else class="wallet-compact-row">
    <div class="wallet-ledger-copy">
      <p>{{ label }}</p>
      <time class="muted" :datetime="createdAt">{{ ledgerTime(createdAt) }}</time>
    </div>
    <span class="wallet-row-amount" :class="{ 'wallet-ledger-credit': credit }">{{ amount ?? '金额待核对' }}<slot name="question" /></span>
    <span class="muted">{{ direction }}</span>
  </li>
</template>

<style scoped>
.wallet-row-amount { white-space:pre-line; }
</style>
