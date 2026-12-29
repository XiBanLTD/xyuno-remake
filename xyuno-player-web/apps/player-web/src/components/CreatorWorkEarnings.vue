<script setup lang="ts">
import {onMounted, ref} from 'vue';
import {BatteryCharging, ChevronDown, ChevronLeft, ChevronRight, RefreshCw} from '@lucide/vue';
import {productRequest, type ProductRow} from '../../../../packages/web-shared/src/services/product';
import {ApiError} from '../../../../packages/web-shared/src/services/api';
const props=defineProps<{standalone?:boolean}>();
const emit=defineEmits<{denied:[]}>();
const opened=ref(false), busy=ref(false), error=ref('');
onMounted(()=>{if(props.standalone)void load();});
const data=ref<ProductRow>(),range=ref('today');
const fmt=(value:unknown)=>BigInt(String(value||0)).toLocaleString('zh-CN');
const fmtBattery=(value:unknown)=>Number(value||0).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const fmtMetric=(name:string,value:unknown)=>name.includes('包')?fmtBattery(value):fmt(value);
const kinds:Record<string,string>={settle:'作品对话收益',supplement:'补发',reverse:'冲正'};
async function load(next=range.value,page=1){
  if(busy.value)return;
  busy.value=true;error.value='';
  try{
    data.value=await productRequest('/creator/center?'+new URLSearchParams({range:next,page:String(page)}));
    range.value=next;
  }catch(e){
    if(e instanceof ApiError && e.status===403 && e.code==='permission_denied'){
      data.value=undefined;
      emit('denied');
    }else error.value=(e as Error).message||'收益暂时无法读取。';
  }
  finally{busy.value=false}
}
function toggle(){
  opened.value=!opened.value;
  if(opened.value)void load();
}
</script>
<template>
<section class="creator-income" aria-label="创作者中心">
  <button v-if="!standalone" class="quiet heading" :aria-expanded="opened" @click="toggle">
    <BatteryCharging :size="20"/>创作者中心<ChevronDown :size="18" :class="{up:opened}"/>
  </button>
  <template v-if="standalone || opened">
    <p v-if="error" role="alert">{{error}} <button class="quiet" @click="load()">重试</button></p>
    <p v-if="busy" role="status">正在读取创作收益…</p>
    <template v-if="data">
      <article class="glass panel">
        <div class="spread">电池包 <small>每日 {{data.settle_time}} 更新</small></div>
        <strong>{{fmtBattery(data.packs)}} <small>个</small></strong>
        <div class="spread"><small>提取暂未开放</small>
          <button class="quiet" aria-label="刷新收益" title="刷新收益" :disabled="busy" @click="load()"><RefreshCw :size="16"/></button>
        </div>
        <details><summary>关于创作收益</summary>
          <p v-if="data.enabled">其他读者使用已发布作品后，按 {{Number(data.rate)}}% 分成，再乘以 {{Number(data.factor)}} 折算为电池包。每日按作者合计。</p>
          <p v-else>今日分成已暂停。</p>
          <p>按北京时间自然日统计，次日结算。限时电量、免费电量和本人对话不参与。</p>
        </details>
      </article>
      <div class="spread"><h3>创作数据</h3><div>
        <button v-for="[id,name] in [['today','当日'],['30d','30天'],['year','全年']]" :key="id" class="quiet"
          :aria-pressed="range===id" :disabled="busy" @click="load(id)">{{name}}</button>
      </div></div>
      <small>{{data.start}} 至 {{data.today}} · 北京时间</small>
      <div class="metrics">
        <article class="glass panel" v-for="[name,value] in [['新增会话',data.rooms],['对话轮次',data.turns],['新增收藏',data.collections],['新增粉丝',data.fans],['今日预估（包）',data.estimate],[range==='today'?'昨日收益（包）':'期间已结算（包）',range==='today'?data.yesterday:data.earned]]" :key="name">
          <small>{{name}}</small><strong>{{name==='昨日收益（包）'&&!data.settled?'待结算':fmtMetric(name,value)}}</strong>
        </article>
      </div>
      <div class="spread"><h3>作品排行</h3><small>获得电池包 · 前 20 名</small></div>
      <div v-for="work in data.works" :key="work.publication_id" class="line spread">
        <span>{{work.title}}</span><b>{{fmtBattery(work.packs)}} 个</b>
      </div>
      <small v-if="!data.works?.length">所选期间暂无核销记录</small>
      <h3>电池包明细</h3>
      <div v-for="item in data.entries" :key="item.id" class="line spread">
        <div>{{kinds[item.kind]}} · {{item.day}}<small>{{new Date(item.created_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}}</small></div>
        <b>{{Number(item.delta)>0?'+':''}}{{fmtBattery(item.delta)}}</b>
      </div>
      <small v-if="!data.entries.length">暂无入账记录</small>
      <div class="spread" v-if="data.more||data.page>1">
        <button class="quiet" aria-label="上一页" :disabled="busy||data.page===1" @click="load(range,data.page-1)"><ChevronLeft/></button>
        {{data.page}}
        <button class="quiet" aria-label="下一页" :disabled="busy||!data.more" @click="load(range,data.page+1)"><ChevronRight/></button>
      </div>
    </template>
  </template>
</section>
</template>
<style scoped>
.creator-income{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.creator-income .heading,.spread{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.heading{font-size:var(--text-16);width:100%;font-weight:600;padding:12px 0}
.heading svg:last-child{margin-inline-start:auto}.up{transform:rotate(180deg)}
.spread{justify-content:space-between}.metrics{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
strong{display:block;margin-top:6px;font-size:var(--text-22)}
small{font-size:var(--text-13);color:var(--muted)}.line small{display:block}
.line{border-top:1px solid var(--line);padding-top:10px}.creator-income h3{margin:10px 0}
button[aria-pressed=true]{color:var(--accent);background:var(--soft)}
summary{cursor:pointer;font-size:var(--text-13)}details{padding-top:8px}
</style>
