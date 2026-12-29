<script setup lang="ts">
import {receiptAmount} from '../services/ledger-display';
import WalletChargeQuestion from './WalletChargeQuestion.vue';
import WalletLedgerRow from './WalletLedgerRow.vue';
import {onBeforeUnmount,ref,watch} from 'vue';
import {app,businessClient,navigate} from '../../../../packages/web-shared/src/store';
import {operationError} from '../../../../packages/web-shared/src/services/error-feedback';
import {productRequest} from '../../../../packages/web-shared/src/services/product';

const props=defineProps<{openInitially:boolean;pageSize?:number;inlineLedger?:boolean;chatLabel?:(row:Usage)=>string}>();
const emit=defineEmits<{needRoles:[rows:Usage[]]}>();
type Kind='all'|'chat'|'memory'|'voice_clone';
type Usage={
  id?:string;source_id:string;role_conversation_id?:string;item_label?:string;legacy?:boolean;description?:string;kind:Exclude<Kind,'all'>;action:'reserve'|'settle'|'release';confirmed_delta:string;
  created_at:string;turn_status?:string;reversed:boolean;ticket_id?:string|null;clone_id?:string|null;conversation_id?:string|null;
  local_save_status?:'lost'|'saved'|'unconfirmed';
};
type Page={items:Usage[];next_cursor:string|null};
const filters=[{kind:'all',label:'全部消耗'},{kind:'chat',label:'对话'},{kind:'memory',label:'记忆'},{kind:'voice_clone',label:'音色复刻'}] as const;
const saveLabels={lost:'平台交付失败',saved:'设备已确认保存',unconfirmed:'设备保存未确认'};
const open=ref(false),kind=ref<Kind>('all'),rows=ref<Usage[]>([]),cursor=ref<string|null>(null);
const loading=ref(false),error=ref('');
const openingConversation=ref<string>();
const conversationIssue=ref<{source:string;message:string}>();
let conversationRequest:AbortController|undefined;
let mounted=true, sequence=0;
const forOwner=()=>{const owner=app.key;return ()=>mounted&&owner===app.key;};
onBeforeUnmount(()=>{mounted=false;conversationRequest?.abort();});
function status(row:Usage){
  if(row.reversed)return '已返还';
  if(row.turn_status==='cancelled')return '已停止';
  if(row.turn_status==='failed')return '生成失败';
  return row.action==='release'?'未扣费':'已结算';
}
async function load(next?:string) {
  const request=++sequence,owns=forOwner();
  const current=()=>owns()&&request===sequence;
  loading.value=true;error.value='';
  const query=new URLSearchParams({view:'consumption',kind:kind.value,limit:String(props.pageSize ?? 20)});
  if(next)query.set('cursor',next);
  try {
    const result:Page=await productRequest('/commerce/ledger?'+query);
    if(current()){
      if(props.inlineLedger)emit('needRoles',result.items);
      rows.value=next?[...rows.value,...result.items]:result.items;
      cursor.value=result.next_cursor;
    }
  }catch(cause){
    if(current())error.value=operationError(cause,'消耗明细暂时无法读取，请重试。');
  }finally{
    if(current())loading.value=false;
  }
}
function select(value:Kind) {
  if(openingConversation.value||value===kind.value)return;
  conversationIssue.value=undefined;
  kind.value=value;rows.value=[];cursor.value=null;
  void load();
}
function show(){
  if(open.value)return;
  open.value=true;
  void load();
}
watch(()=>props.openInitially,value=>{if(value)show();},{immediate:true});
async function openOriginalConversation(row:Usage){
  const conversation=row.conversation_id,client=businessClient();
  if(!conversation||!client||openingConversation.value)return;
  const owns=forOwner(), request=new AbortController();
  const current=()=>owns()&&!request.signal.aborted&&businessClient()===client;
  const unavailable='原会话已删除或当前不可查看。';
  conversationRequest=request;
  openingConversation.value=row.source_id;
  conversationIssue.value=undefined;
  try {

    if(!current())return;
    const session=app.data.sessions.find(item=>item.conversationId===conversation);
    if(!session){
      conversationIssue.value={source:row.source_id,message:unavailable};
      return;
    }
    await client.refresh(session,request.signal);
    if(!current())return;
    navigate({page:session.kind==='story'?'reader':'chatRoom',id:session.id,entry:'latest'});
  }catch(cause){
    if(!current())return;
    const code=cause&&typeof cause==='object'&&'status' in cause?cause.status:undefined;
    conversationIssue.value={source:row.source_id,message:code===403||code===404||code===410?unavailable:
      operationError(cause,'原会话暂时无法读取，请重试。')};
  }finally{
    if(current()){
      openingConversation.value=undefined;
      conversationRequest=undefined;
    }
  }
}
</script>

<template>
  <article :class="inlineLedger ? 'glass commerce-card wallet-ledger-day' : 'glass panel stack'" aria-label="消耗明细">
    <h2>消耗明细</h2>
    <button v-if="!open" class="button quiet" @click="show">查看消耗明细</button>
    <template v-else>
      <nav v-if="!inlineLedger" class="segmented" aria-label="消耗类型">
        <button v-for="filter in filters" :key="filter.kind" :class="{active:kind===filter.kind}"
          :aria-pressed="kind===filter.kind" :disabled="!!openingConversation" @click="select(filter.kind)">{{ filter.label }}</button>
      </nav>
      <p v-if="error && !inlineLedger" role="alert">{{ error }}
        <button class="button quiet" @click="load(cursor ?? undefined)">重试</button>
      </p>
      <p v-if="loading" role="status">正在读取消耗明细…</p>
      <p v-else-if="!rows.length && !error">暂无消耗明细。</p>
      <ul v-if="rows.length" :class="inlineLedger ? 'wallet-ledger-entries' : 'stack'">
        <WalletLedgerRow v-for="row in rows" :key="row.source_id" :plain="!inlineLedger"
          :label="row.kind==='voice_clone' ? '音色复刻' : row.legacy ? '历史调用' : chatLabel?.(row) || row.item_label || '跑卡'"
          :created-at="row.created_at" :amount="inlineLedger ? receiptAmount(row) : undefined"
          :direction="row.reversed ? '已返还' : '消耗'">
          <p v-if="row.description">{{ row.description }}</p>
          <p v-else>{{ row.kind==='chat'?'对话':'音色复刻' }} · {{ status(row) }}<template v-if="!inlineLedger"> · {{ receiptAmount(row) }} 电量</template></p>
          <p v-if="row.local_save_status">{{ saveLabels[row.local_save_status] }}</p>
          <p v-if="!inlineLedger" class="muted">{{ row.legacy?'流水号':row.kind==='memory'?'记忆':row.kind==='chat'?'回合':'复刻尝试' }} {{ row.source_id }} · {{ new Date(row.created_at).toLocaleString() }}</p>
          <p v-if="row.clone_id" class="muted">原音色记录 {{ row.clone_id }}</p>
          <template #question><WalletChargeQuestion :row="row" /></template>
          <template #actions>
            <button v-if="row.conversation_id" type="button" class="button quiet"
              :disabled="!!openingConversation" @click="openOriginalConversation(row)">
              {{ openingConversation===row.source_id ? '正在读取原会话…' : '查看原会话' }}
            </button>
            <p v-if="conversationIssue?.source===row.source_id" role="alert">{{ conversationIssue.message }}</p>
            <WalletChargeQuestion v-if="!row.ticket_id" :row="row" />
            <button v-if="row.ticket_id" class="button quiet" @click="navigate('supportTickets',row.ticket_id)">查看核对工单</button>
          </template>
        </WalletLedgerRow>
      </ul>
      <template v-if="inlineLedger">
        <p v-if="error" role="alert">{{ error }}</p>
        <button v-if="error || cursor" class="button quiet" :disabled="loading" @click="load(cursor ?? undefined)">{{ error ? '重试' : '加载更多' }}</button>
      </template>
      <button v-else-if="cursor && !error" class="button quiet" :disabled="loading" @click="load(cursor)">更多消耗明细</button>
    </template>
  </article>
</template>
