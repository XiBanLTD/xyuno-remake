<script setup lang="ts">
import WalletLedgerRow from './WalletLedgerRow.vue';
import {computed,onBeforeUnmount,onMounted,ref} from 'vue';
import {app} from '../../../../packages/web-shared/src/store';
import {operationError} from '../../../../packages/web-shared/src/services/error-feedback';
import {productRequest} from '../../../../packages/web-shared/src/services/product';

const props=defineProps<{kind:'orders'|'earnings'|'withdrawals'; rechargeOnly?:boolean; pageSize?:number;inlineLedger?:boolean}>();
type HistoryRow={
  id:string;
  status:string;
  created_at:string;
  amount?:string;
  record_kind?:'history'|'application';
  origin_kind?:'imported-history'|'imported-application'|'native-application';
  origin_state?:'ready'|'origin_not_ready';
  source_instance?:string|null;source_tenant?:string|null;source_id?:string|null;
  withdrawal_id?:string;transferred_real_money?:false;real_withdrawal?:false;
  order_id?:string;
  product_id?:string;
  snapshot?:{name:string;points?:string;price?:string};
};
type HistoryPage={items:HistoryRow[];next_cursor:string|null;next_native_cursor?:string|null};
const labels={orders:'历史订单',earnings:'历史收益',withdrawals:'历史提现'};
const shanghai=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'short'});
const statuses:Record<string,string>={
  pending:'待处理',paid:'已支付',refunded:'已退款',cancelled:'已取消',
  settled:'已结算',completed:'已完成',rejected:'已驳回',
};
const label=computed(()=>props.rechargeOnly?'历史充值订单':labels[props.kind]);
const rows=ref<HistoryRow[]>(),cursor=ref<string|null>(null),nativeCursor=ref<string|null>(null),loading=ref(false),error=ref('');
let mounted=true;
onBeforeUnmount(()=>{mounted=false;});
onMounted(() => {
  if (props.rechargeOnly || props.inlineLedger) void load();
});

// Source amounts are exact micro-points, including fractional legacy earnings.
function pointAmount(value:string|undefined) {
  const digits=String(value??'');
  if (!/^\d+$/.test(digits)) return;
  const amount=BigInt(digits);
  const whole=(amount/1_000_000n).toLocaleString('zh-CN');
  const fraction=(amount%1_000_000n).toString().padStart(6,'0').replace(/0+$/,'');
  return whole+(fraction?'.'+fraction:'');
}
function points(value:string|undefined) {
  const amount=pointAmount(value);
  return amount===undefined ? undefined : amount+' 电量';
}
function title(row:HistoryRow) {
  if (props.kind==='orders') return row.snapshot?.name??row.product_id??'旧订单';
  return points(row.amount)??'金额待核对';
}
function orderAmount(row:HistoryRow) {
  const bundle=points(row.snapshot?.points);
  if (bundle) return '套餐 '+bundle;
  const price=points(row.snapshot?.price);
  return price?'原价 '+price:undefined;
}
function reference(row:HistoryRow) {
  if (props.kind==='orders') return '原订单 '+row.id;
  if (props.kind==='earnings') return '原订单 '+row.order_id;
  if(row.origin_kind==='native-application')return '新申请 '+row.id;
  if(row.origin_kind==='imported-application')return '迁入申请 '+(row.source_id??row.id);
  return '原申请 '+row.id;
}
async function load() {
  if(loading.value)return;
  const owner=app.key;
  const current=()=>mounted&&app.key===owner;
  const query=new URLSearchParams({limit:String(props.pageSize ?? 20)});
  if(props.kind==='orders')query.set('legacy_only','1');
  if(props.rechargeOnly)query.set('legacy_credits','1');
  if(props.kind==='withdrawals')query.set('include_applications','1');
  if(nativeCursor.value)query.set('native_cursor',nativeCursor.value);
  else if(cursor.value)query.set('cursor',cursor.value);
  loading.value=true;
  error.value='';
  try {
    const page:HistoryPage=await productRequest('/commerce/'+props.kind+'?'+query);
    if(current()){
      rows.value=[...(rows.value??[]),...page.items];
      cursor.value=page.next_cursor;nativeCursor.value=page.next_native_cursor??null;
    }
  }catch(cause){
    if(current())error.value=operationError(cause,label.value+'暂时无法读取，请重试。');
  }finally{
    if(current())loading.value=false;
  }
}
</script>

<template>
  <article :class="inlineLedger ? 'glass commerce-card wallet-ledger-day' : 'glass panel stack'" :aria-label="label">
    <h2>{{ label }}</h2>
    <p v-if="error && !inlineLedger" role="alert">{{ error }}</p>
    <p v-if="loading" role="status">正在读取{{ label }}…</p>
    <template v-if="rows">
      <p class="muted">{{ kind==='withdrawals'?'沙箱记录，仅供查询，未发生真实转款。':'沙箱记录，仅供查询。' }}</p>
      <p v-if="!rows.length">暂无{{ label }}。</p>
      <ul v-else-if="inlineLedger" class="wallet-ledger-entries">
        <WalletLedgerRow v-for="row in rows" :key="row.id" :created-at="row.created_at"
          :label="row.status==='pending' ? '待结算' : statuses[row.status] ?? '历史收益'"
          direction="收益" :amount="pointAmount(row.amount)" />
      </ul>
      <ul v-else class="stack">
        <li v-for="row in rows" :key="(row.record_kind??'history')+':'+(row.withdrawal_id??row.id)">
          <p>{{ title(row) }} · {{ row.status==='pending' && kind==='earnings' ? '待结算' : statuses[row.status] }}</p>
          <p v-if="kind==='orders' && orderAmount(row)">{{ orderAmount(row) }}</p>
          <p v-if="kind==='withdrawals' && row.origin_state==='origin_not_ready'" class="muted">来源待核对，仅保留原记录。</p>
          <p class="muted">{{ reference(row) }} · {{ shanghai.format(new Date(row.created_at)) }}</p>
        </li>
      </ul>
    </template>
    <template v-if="inlineLedger">
      <p v-if="error" role="alert">{{ error }}</p>
      <button v-if="error || cursor" class="button quiet" :disabled="loading" @click="load">{{ error ? '重试' : '加载更多' }}</button>
    </template>
    <button v-else-if="cursor || nativeCursor || (!rows && (!rechargeOnly || error))" class="button quiet" :disabled="loading" @click="load">
      {{ rechargeOnly && error ? '重试读取'+label : rows ? '更多'+label : '查看'+label }}
    </button>
  </article>
</template>
