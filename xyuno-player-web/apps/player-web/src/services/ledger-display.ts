import { ref, watch } from 'vue';
import {formatWalletAmount,walletAmountMicros} from './commerce-contract';
import { app, businessClient } from '../../../../packages/web-shared/src/store';
import { characterNameOf } from '../../../../packages/contracts/runtime/character-contract.mjs';

export type LedgerReceipt = {kind?: string; purpose?: string; role_conversation_id?: string; reason?: string; description?: string};

export type LedgerAmounts = {confirmed_delta?:string;free_confirmed_delta?:string;timed_confirmed_delta?:string;timed_general_confirmed_delta?:string};

export function receiptLines(row: LedgerAmounts, compact=false) {
  const parts = [
    ['限时免费',row.timed_confirmed_delta],['永久免费',row.free_confirmed_delta],
    [compact?'限时':'限时通用',row.timed_general_confirmed_delta],[compact?'永久':'永久通用',row.confirmed_delta],
  ] as const;
  const lines=parts.flatMap(([label,amount])=>{
    if (!amount) return [];
    const value=walletAmountMicros(amount);
    return value ? [label+' '+(value>0n?'+':'')+formatWalletAmount(amount)] : [];
  });
  return lines.length ? lines : ['0'];
}

export function receiptAmount(row: LedgerAmounts) {
  return receiptLines(row).join('\n');
}

export function receiptCredit(row: LedgerAmounts) {
  return [row.timed_confirmed_delta,row.free_confirmed_delta,row.timed_general_confirmed_delta,row.confirmed_delta]
    .some(amount=>amount && walletAmountMicros(amount)>0n);
}

export function useLedgerLabels() {
  const names = ref(new Map<string,string>());
  let pending = new Set<string>();
  watch(() => app.key, () => {
    pending = new Set();
    names.value.clear();
  }, {flush:'sync'});

  async function loadNames(rows: LedgerReceipt[]) {
    const client = businessClient(), requests = pending;
    if (!client) return;
    for (const row of rows) {
      if (pending !== requests || client !== businessClient()) return;
      const id = row.role_conversation_id;
      if (row.purpose || !id || requests.has(id) || names.value.has(id)) continue;
      requests.add(id);
      try {
        let name;
        if (client.device) name = await client.device.ledgerRoleName(id);
        else {
          const conv = await client.read('/conversations/' + encodeURIComponent(id));
          name = conv.kind === 'character' && conv.work_snapshot ? characterNameOf(conv.work_snapshot) : '';
        }
        if (pending === requests && client === businessClient()) names.value.set(id, name);
      } catch { /* A removed or inaccessible conversation only shows the charge type. */ }
      finally { requests.delete(id); }
    }
  }

  function label(row: LedgerReceipt) {
    // Legacy settlements carried the operation in the receipt text.
    const legacyChat = /^.+? · (?:发送|重说|替换重发|AI 改写) · 模型已受理，已扣电 · /.test(row.description ?? row.reason ?? '');
    const type = row.kind === 'memory' ? '记忆' : row.kind === 'chat' || legacyChat ? '跑卡' : '';
    const name = row.purpose || (row.role_conversation_id && names.value.get(row.role_conversation_id));
    return type && name ? type + ' · ' + name : type;
  }
  return { loadNames, label };
}

const dateFormat = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',dateStyle:'short'});
const clock = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',timeStyle:'short'});
export function ledgerTime(created: string) {
  const date = new Date(created), day = dateFormat.format(date);
  return (day === dateFormat.format(new Date()) ? '今天' : day) + ' ' + clock.format(date);
}
