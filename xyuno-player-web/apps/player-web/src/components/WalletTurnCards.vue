<script setup lang="ts">
import Artwork from '../../../../packages/web-shared/src/components/Artwork.vue';
import {computed,onBeforeUnmount,ref,watch} from 'vue';
import { ChevronDown, CreditCard } from '@lucide/vue';
import {app,navigate} from '../../../../packages/web-shared/src/store';
import { combineAbortSignals } from '../../../../packages/web-shared/src/services/abort-signals';
import { usesBrowserSession } from '../../../../packages/web-shared/src/services/browser-session';
import {cardDate,cardModel,heldTurnCardUses,heldTurnCardWorks,walletTurnCards,cachedWalletCards,rememberWalletCards,clearWalletCards,turnCardMessages,turnCardStatus,turnCardAvailable,type HeldTurnCard} from '../services/turn-cards';

const props=defineProps<{historyOnly?:boolean;cardId?:string}>();
const cards=ref<HeldTurnCard[]>([]),works=ref<Record<string,string>>({});
const workKinds=ref<Record<string,string>>({}),covers=ref<Record<string,string>>({});
const holding=ref<{total:number;holding_limit:number|null}>();

const cursor=ref<string|null>(null),open=ref(''),loading=ref(false),problem=ref('');
const usePage=ref<Awaited<ReturnType<typeof heldTurnCardUses>>>();
const historyError=ref(''),historyLoading=ref(false);
const unavailable=ref(false),failedMore=ref(false);
const useProblem=ref('');
const phases={held:'已占用',settled:'已核销',released:'已释放',reversed:'已冲正'};
const shanghaiDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',dateStyle:'short'});
const shanghaiTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',timeStyle:'short'});
type UseEntry=Awaited<ReturnType<typeof heldTurnCardUses>>['items'][number];
function useTime(entry:UseEntry) {
  return entry.reversed_at ?? entry.finished_at ?? entry.held_at;
}
const dailyUses=computed(()=>{
  const groups=new Map<string,UseEntry[]>();
  for(const entry of usePage.value?.items ?? []) {
    const date=shanghaiDay.format(new Date(useTime(entry)));
    const entries=groups.get(date);
    if(entries) entries.push(entry);
    else groups.set(date,[entry]);
  }
  return [...groups];
});
let lifetime=new AbortController(),listRequest:AbortController|undefined,historyRequest:AbortController|undefined;
function message(error:unknown) {
  return turnCardMessages[(error as Error)?.message]??'暂时无法读取电卡，请重试。';
}
function applyPage(result:Awaited<ReturnType<typeof walletTurnCards>>){
    problem.value='';
    unavailable.value=false;
    cards.value=result.items;
    cursor.value=result.next_cursor;
    holding.value={total:result.total,holding_limit:result.holding_limit};
    works.value={};workKinds.value={};covers.value={};
    for(const card of result.items)if(card.work){
      works.value[card.work_id]=card.work.name;
      workKinds.value[card.work_id]=card.work.kind;
      if(card.work.cover_url)covers.value[card.work_id]=card.work.cover_url;
    }
}
async function load(more=false) {
  if(more&&loading.value)return;
  listRequest?.abort();listRequest=new AbortController();
  const owner=app.key, {signal, dispose}=combineAbortSignals([lifetime.signal,listRequest.signal]);
  loading.value=true;
  if(!more){historyRequest?.abort();historyLoading.value=false;open.value='';usePage.value=undefined;historyError.value='';}
  try {
    const result=await walletTurnCards(more?cursor.value:null,signal);
    if(signal.aborted||owner!==app.key)return;
    rememberWalletCards(owner,result,more);
    applyPage(cachedWalletCards(owner)!);
  } catch(error) {
    if(signal.aborted) return;
    if(!cards.value.length && (error as {status?:number})?.status===404) {
      unavailable.value=true;
      problem.value='';
    }
    else {
      failedMore.value=more;
      problem.value=message(error);
    }
  } finally {
    dispose();
    if(!signal.aborted) loading.value=false;
  }
}
function toggleHistory(card:HeldTurnCard) {
  if(open.value===card.card_id) {
    historyRequest?.abort();
    open.value='';
    return;
  }
  open.value=card.card_id;
  void history(card);
}
async function history(card:HeldTurnCard,more=false) {
  historyRequest?.abort();
  historyRequest=new AbortController();
  const {signal}=historyRequest;
  if(!more) usePage.value=undefined;
  historyError.value='';
  historyLoading.value=true;
  try {
    const result=await heldTurnCardUses(card.card_id,more?usePage.value?.next_cursor:null,signal,props.historyOnly?'day':undefined,true);
    if(signal.aborted) return;
    cards.value=props.cardId ? [result.card] : cards.value.map(item=>item.card_id===card.card_id?result.card:item);
    if(props.cardId&&!more){
      const metadata=await heldTurnCardWorks([result.card]).catch(()=>[]);
      if(signal.aborted)return;
      works.value=Object.fromEntries(metadata.map(work=>[work.id,work.name]));
      workKinds.value=Object.fromEntries(metadata.map(work=>[work.id,work.kind]));
    }
    usePage.value=more && usePage.value?{...result,items:[...usePage.value.items,...result.items]}:result;
  } catch(error) {
    if(!signal.aborted) historyError.value=message(error);
  } finally {
    if(!signal.aborted) historyLoading.value=false;
  }
}
function use(card:HeldTurnCard) {
  if(!works.value[card.work_id]) return;
  if(card.available_turns===0 || Date.parse(card.expires_at)<=Date.now()) {
    useProblem.value=turnCardMessages[Date.parse(card.expires_at)<=Date.now()?'TURN_CARD_EXPIRED':'TURN_CARD_EXHAUSTED'];
    return;
  }
  navigate({page:workKinds.value[card.work_id]==='story'?'novelDetail':'cardDetail',id:card.work_id,tab:'public'});
}
watch(()=>[app.key,app.authenticated,app.businessMode,props.cardId],()=>{
  lifetime.abort();
  historyRequest?.abort();historyLoading.value=false;
  lifetime=new AbortController();
  cards.value=[];
  works.value={};
  workKinds.value={};covers.value={};holding.value=undefined;
  open.value='';
  usePage.value=undefined;
  problem.value='';
  useProblem.value='';
  loading.value=false;
  unavailable.value=false;
  if(app.authenticated && app.businessMode && usesBrowserSession(app.key) && turnCardAvailable()) {
    if(props.cardId){open.value=props.cardId;void history({card_id:props.cardId} as HeldTurnCard);}
    else {const snapshot=cachedWalletCards(app.key);if(snapshot)applyPage(snapshot);void load();}
  }else clearWalletCards();
},{immediate:true});
function foreground(){
 if(!document.hidden&&app.authenticated&&app.businessMode&&usesBrowserSession(app.key)&&turnCardAvailable()&&!props.cardId)void load();
}
document.addEventListener('visibilitychange',foreground);
window.addEventListener('focus',foreground);
onBeforeUnmount(()=>{lifetime.abort();listRequest?.abort();historyRequest?.abort();document.removeEventListener('visibilitychange',foreground);window.removeEventListener('focus',foreground);});
</script>

<template>
  <section v-if="historyOnly || app.authenticated && app.businessMode" class="panel stack" aria-label="我的电卡">
    <div class="card-heading"><h2>我的电卡</h2><span v-if="!cardId" class="muted">持有 {{ holding ? holding.total : '—' }} 张 · 持有上限 {{ holding?.holding_limit ?? '—' }}</span></div>
    <p v-if="historyOnly && cards.length" class="muted">按卡查看使用记录，数量以轮次计。</p>
    <p v-if="(loading || historyLoading) && !cards.length" role="status">正在读取电卡…</p>
    <p v-else-if="historyOnly && unavailable" role="status">当前无法查看电卡明细。</p>
    <p v-else-if="!problem && !historyError && !cards.length">暂无电卡记录。</p>
    <article v-for="card in cards" :key="card.card_id" class="card-clip">
      <button type="button" class="button quiet card-clip-head" :aria-expanded="open===card.card_id" @click="toggleHistory(card)">
        <CreditCard :size="22" aria-hidden="true" /><strong>{{ works[card.work_id] || '绑定作品暂不可用' }}</strong>
        <span>{{ turnCardStatus(card) }}</span><ChevronDown :size="16" aria-hidden="true" />
      </button>
      <div v-if="open===card.card_id" class="stack card-clip-detail">
        <div class="card-cover" aria-hidden="true"><CreditCard :size="48" /><Artwork v-if="covers[card.work_id]" :src="covers[card.work_id]!" :name="card.work_id" /></div>
        <dl>
          <dt>指定模型</dt><dd>{{ cardModel(card.model_route) }}</dd>
          <dt>剩余／初始轮次</dt><dd>{{ card.available_turns }}／{{ card.initial_turns }} 轮<span v-if="card.held_turns"> · 占用 {{ card.held_turns }} 轮</span></dd>
          <dt>有效期</dt><dd>{{ cardDate(card.expires_at) }}</dd>
        </dl>
        <button v-if="!historyOnly && works[card.work_id] && card.available_turns && turnCardStatus(card)!=='已到期'" class="button primary" type="button" @click="use(card)">去使用</button>
        <p v-else-if="!historyOnly && !works[card.work_id]">暂时无法进入绑定作品，仍可查看用卡历史。</p>
        <p v-if="historyLoading" role="status">正在读取用卡历史</p>
        <p v-if="historyError" role="alert">{{ historyError }}</p>
        <button v-if="historyOnly && historyError" type="button" class="button quiet" @click="history(card, !!usePage)">重试用卡历史</button>
        <div v-if="usePage">
          <h3>用卡历史</h3>
          <p v-if="!usePage.items.length">暂无用卡记录</p>
          <template v-else-if="historyOnly">
            <section v-for="[date,entries] in dailyUses" :key="date" class="card-use-day">
              <h4><time :datetime="date">{{ date }}</time></h4>
              <ul>
                <li v-for="entry in entries" :key="entry.turn_id">
                  {{ phases[entry.phase] }}
                  <span v-if="entry.phase === 'settled' || entry.phase === 'reversed'"> · 1 轮</span>
                  · <time :datetime="useTime(entry)">{{ shanghaiTime.format(new Date(useTime(entry))) }}</time>
                  <small class="clip-round">回合 {{ entry.turn_id }}</small>
                </li>
              </ul>
            </section>
          </template>
          <ul v-else>
            <li v-for="entry in usePage.items" :key="entry.turn_id">
              {{ phases[entry.phase] }} · {{ cardDate(useTime(entry)) }}
              <small class="clip-round">回合 {{ entry.turn_id }}</small>
            </li>
          </ul>
          <button v-if="usePage.next_cursor" type="button" class="button quiet" :disabled="historyLoading" @click="history(card,true)">更多用卡历史</button>
        </div>
      </div>
    </article>
    <p v-if="cardId && historyError && !cards.length" role="alert">{{ historyError }} <button class="button quiet" @click="history({card_id:cardId} as HeldTurnCard)">重试用卡历史</button></p>
    <p v-if="useProblem" role="alert">{{ useProblem }}</p>
    <p v-if="problem && !loading" role="alert">{{ problem }}</p>
    <button v-if="problem" type="button" class="button quiet" :disabled="loading" @click="load(failedMore)">重试读取电卡</button>
    <button v-else-if="cursor" type="button" class="button quiet" :disabled="loading" @click="load(true)">更多电卡</button>
  </section>
</template>

<style scoped>
.card-heading { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.card-cover { position: relative; overflow: hidden; display: grid; place-items: center; min-height: 120px; border-radius: 12px; background: var(--surface); color: var(--muted); }
.card-cover :deep(img) { position: absolute; width: 100%; height: 100%; inset: 0; object-fit: cover; }
.card-clip-head strong { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.card-clip { border: 1px solid var(--line); border-radius: 1rem; overflow: hidden; }
.card-clip-head { display: flex; justify-content: space-between; gap: 1rem; width: 100%; text-align: left; }
.card-clip-head span { flex: none; }
.card-clip .button { min-height: 44px; }
.card-clip-detail { padding: .75rem 1rem 1rem; }
dl { display: grid; grid-template-columns: auto minmax(0, 1fr); column-gap: 1rem; row-gap: .5rem; margin: 0; }
dd { margin: 0; text-align: right; }
li { margin-block: .5rem; }
.clip-round { display: block; overflow-wrap: anywhere; }
.card-use-day { margin-block: .75rem; }
.card-use-day h4 { font-size: var(--text-13); margin: 0; }
.card-use-day ul { list-style: none; margin: 0; padding: 0; }
</style>
