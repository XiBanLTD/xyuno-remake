<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { v1Features } from '../services/v1-availability';
import { CircleHelp, CircleCheck } from '@lucide/vue';
import { blockNotice } from '../services/blocked-inputs';
import { app, businessClient, notify, uid } from '../../../../packages/web-shared/src/store';
import { recentDiagnostics } from '../../../../packages/web-shared/src/services/diagnostics';
import { productRequest } from '../../../../packages/web-shared/src/services/product';
import { walletAmountMicros } from '../services/commerce-contract';
import type { LedgerAmounts } from '../services/ledger-display';

type Charge = LedgerAmounts & {
  role_conversation_id?: string; created_at?: string;
  id?: string; category?: string; action?: string; state?: string;
  reversed?: boolean; ticket_id?: string | null;
};
const props = defineProps<{ row: Charge; hold?: boolean }>();
const eligible = computed(() => {
  const r = props.row;
  if (!r.id || !/^[1-9]\d{0,18}$/.test(r.id)) return false;
  if (props.hold) return true;
  if (r.category ? r.category !== 'consumption' : r.action !== 'settle') return false;
  return [r.confirmed_delta,r.free_confirmed_delta,r.timed_confirmed_delta,r.timed_general_confirmed_delta]
    .some(value => value && walletAmountMicros(value) < 0n);
});
const busy = ref(false);
const result = ref('');
watch(() => props.row, () => { result.value = ''; });
const messages = new Map([
  ['sent','已发送工单'], ['returned','已经退回了'], ['pending','对话还在进行中'],
]);
const label = computed(() => result.value || (props.row.reversed || props.row.state==='released'
  ? '已经退回了' : props.row.ticket_id ? '已发送工单' : '对此消耗有疑问'));

async function check() {
  if (busy.value || !eligible.value) return;
  const owner = app.key;
  busy.value = true;
  try {
    const response = await productRequest('/support/tickets','POST',{
      charge_entry_id: props.row.id,
      page: (location.pathname + '#' + app.route.page).slice(0,240),
      viewport: window.innerWidth+'×'+window.innerHeight,
      client: navigator.userAgent.slice(0,180),
      // Send diagnostic codes only, never chat text, URLs or local session history.
      diagnostics: [blockNotice(businessClient()?.account.account_id,props.row.role_conversation_id,Date.parse(props.row.created_at || '')),
        ...recentDiagnostics(10).filter(entry=>entry.code && entry.code!=='content_rejected')
          .map(entry=>[entry.at,entry.code,entry.requestId].filter(Boolean).join(' '))].filter(Boolean).join('\n').slice(0,1000),
    },uid());
    if (owner !== app.key) return;
    const message = messages.get(response.status);
    if (!message) throw new Error('invalid response');
    result.value = message;
    notify(message);
  } catch {
    if (owner === app.key) notify('未能确认核对结果，请重试。同一笔消耗不会重复提交。');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <button v-if="v1Features.chargeQuestion && eligible" class="charge-question" type="button" :disabled="busy"
    title="自动核对这笔消耗，已结算且未退回时提交客服工单" @click="check">
    <component :is="label==='已发送工单' ? CircleCheck : CircleHelp" :size="13" aria-hidden="true" />
    {{ busy ? '核对中…' : label }}
  </button>
</template>

<style scoped>
.charge-question {
  display: flex; align-items: center; gap: 3px; min-height: 44px;
  width: max-content; max-width: calc(100% + 34px);
  padding: 0; border: 0; background: transparent; color: var(--muted);
  font: inherit; font-size: var(--text-12); white-space: normal; text-align: start; cursor: pointer;
}
.charge-question svg { flex: none; }
.charge-question:disabled { cursor: wait; }
</style>
