<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ChevronLeft, ChevronRight, RefreshCw } from '@lucide/vue';
import { app, navigate } from '../../../../packages/web-shared/src/store';
import { ApiError } from '../../../../packages/web-shared/src/services/api';
import { productRequest } from '../../../../packages/web-shared/src/services/product';
import BackButton from '../../../../packages/web-shared/src/components/BackButton.vue';

type Day={d:string; visits:number; turns:number; rooms:number};
type Report={name:string; read_count:string; visitors:string|null; starters:string|null;
  senders:string|null; traced:string; start:string; end:string; today:string; daily:Day[]};
const ranges=['近 7 天','近 30 天','自定义日期'];
const metrics=computed(()=>showRooms.value?['详情访问','消息','新增会话']:['详情访问','消息']);
const keys=['visits','turns','rooms'] as const;
const report=ref<Report>(), busy=ref(false), error=ref('');
const publicationId=computed(()=>app.route.id?.trim());
const notFound=ref(false);
const unavailable=computed(()=>!publicationId.value || notFound.value);
const range=ref(0),metric=ref(0),from=ref(''),to=ref(''),cursor=ref<number>();
const fmt=(n:number|string)=>Number(n).toLocaleString('zh-CN');
const series=computed(()=>report.value?.daily||[]);
const total=(k:typeof keys[number])=>series.value.reduce((n,item)=>n+item[k],0);
const complete=computed(()=>report.value?.traced!=null && total('turns')===Number(report.value.traced));
const showRooms=computed(()=>complete.value && report.value?.starters!=null);
const showSenders=computed(()=>complete.value && report.value?.senders!=null);
function selectMetric(i:number){
  metric.value=(i+metrics.value.length)%metrics.value.length;
  cursor.value=undefined;
}
const points=computed(()=>series.value.map(day=>day[keys[metric.value]]));
const max=computed(()=>Math.max(2,Math.ceil(Math.max(0,...points.value)/2)*2));
const x=(i:number)=>points.value.length===1?150:300*i/(points.value.length-1);
const left=(i:number)=>x(i)/3+'%';
const y=(v:number)=>100-96*v/max.value;
const line=computed(()=>points.value.map((v,i)=>x(i)+','+y(v)).join(' '));
const ticks=computed(()=>Array.from({length:Math.min(5,series.value.length)},(_,i)=>
  Math.round(i*(series.value.length-1)/Math.max(1,Math.min(4,series.value.length-1)))));
function inspect(event:PointerEvent){
  const rect=(event.currentTarget as HTMLElement).getBoundingClientRect();
  cursor.value=Math.round(Math.min(1,Math.max(0,(event.clientX-rect.left)/rect.width))*(series.value.length-1));
}
function advance(delta:number){
  cursor.value=Math.max(0,Math.min(series.value.length-1,(cursor.value??series.value.length-1)+delta));
}
let attempt=0;
function analysisReport(data: unknown): Report {
  if (!data || typeof data !== 'object' || !Array.isArray((data as Report).daily) ||
      !(data as Report).daily.every(day => day && typeof day.d === 'string' &&
        Number.isFinite(Number(day.visits)) && Number.isFinite(Number(day.turns)) &&
        Number.isFinite(Number(day.rooms))))
    throw new Error('作品数据暂未加载完成，请重试。');
  return data as Report;
}
async function load(i:number){
  const publication=publicationId.value;
  if(!publication || notFound.value)return;
  range.value=i;
  const id=++attempt;
  const query=new URLSearchParams();
  if(i===2){query.set('from',from.value);query.set('to',to.value);}
  else query.set('days',i===0?'7':'30');
  busy.value=true;error.value='';cursor.value=undefined;
  try{
    const data=await productRequest('/creator/works/'+encodeURIComponent(publication)+'/analysis?'+query);
    if(id!==attempt)return;
    report.value=analysisReport(data);
    if(metric.value>=metrics.value.length)selectMetric(0);
    from.value=data.start;to.value=data.end;
  }catch(e){
    if(id!==attempt)return;
    if(e instanceof ApiError && (e.status===404 || e.code==='not_found')){
      report.value=undefined;
      notFound.value=true;
    }else error.value=(e as Error).message;
  }
  finally{if(id===attempt)busy.value=false;}
}
watch(()=>[app.key,publicationId.value,app.ready,app.authenticated],()=>{
  attempt++;report.value=undefined;notFound.value=false;busy.value=false;error.value='';
  if(app.ready && app.authenticated && publicationId.value)void load(0);
},{immediate:true});
</script>
<template>
  <section class="analysis" aria-label="作品数据分析">
    <header><BackButton @click="navigate('myCreation')"/><div><div class="kicker">ANALYSIS</div>
      <h1>{{report?.name||'作品数据分析'}}</h1></div></header>
    <nav v-if="!unavailable" class="segmented" aria-label="统计周期">
      <button v-for="(label,i) in ranges" :key="label" :aria-pressed="range===i" :disabled="busy"
        @click="i===2 ? range=2 : load(i)">{{label}}</button>
    </nav>
    <form v-if="!unavailable && range===2" @submit.prevent="load(2)">
      <label>开始日期<input type="date" v-model="from" :max="report?.today" required/></label>
      <label>结束日期<input type="date" v-model="to" :min="from" :max="report?.today" required/></label>
      <button class="button primary" :disabled="busy">查询</button>
    </form>
    <p v-if="unavailable" class="empty-state" role="status">暂未开放</p>
    <p v-else-if="busy" role="status">正在读取作品数据…</p>
    <p v-else-if="error" role="alert">{{error}} <button class="quiet" @click="load(range)"><RefreshCw :size="14"/> 重试</button></p>
    <template v-else-if="report && series.length">
      <small>{{report.start}} 至 {{report.end}} · 北京时间</small>
      <div class="stats">
        <article class="glass panel"><b>累计阅读</b><strong>{{fmt(report.read_count)}}</strong>
          <small>全部日期</small></article>
        <article class="glass panel"><b>详情访问</b><strong>{{fmt(total('visits'))}}</strong>
          <small v-if="report.visitors!=null">访问人数 {{fmt(report.visitors)}}</small></article>
        <article v-if="showRooms && report.starters!=null" class="glass panel"><b>新增会话</b><strong>{{fmt(total('rooms'))}}</strong>
          <small>会话人数 {{fmt(report.starters)}}</small></article>
        <article class="glass panel"><b>消息</b><strong>{{fmt(total('turns'))}}</strong>
          <template v-if="showSenders && report.senders!=null">
            <small>发消息人数 {{fmt(report.senders)}}</small>
            <small v-if="Number(report.senders)">人均消息 {{(total('turns')/Number(report.senders)).toFixed(1)}}</small>
          </template></article>
      </div>
      <article class="glass panel trend">
        <div class="tabs">
          <button v-for="(label,i) in metrics" :key="label" :aria-pressed="metric===i"
            @click="selectMetric(i)">{{label}}</button>
        </div>
          <div class="summary" aria-live="polite"><b>{{fmt(cursor==null?total(keys[metric]):points[cursor])}} {{['次','轮','个'][metric]}}</b>
            <small>{{cursor==null?series.length+' 天合计':series[cursor].d}}</small></div>
          <div class="plot" tabindex="0" role="slider" :aria-label="metrics[metric]+'按日趋势'" :aria-valuemin="1"
            :aria-valuemax="series.length" :aria-valuenow="(cursor??series.length-1)+1"
            :aria-valuetext="cursor==null?'合计 '+total(keys[metric]):series[cursor].d+' '+points[cursor]"
            @keydown.left.prevent="advance(-1)" @keydown.right.prevent="advance(1)" @keydown.esc="cursor=undefined"
            @pointermove="inspect" @pointerdown="inspect" @pointerleave="cursor=undefined">
            <svg viewBox="0 0 300 100" preserveAspectRatio="none" aria-hidden="true">
              <defs><linearGradient id="analysis-fill" x2="0" y2="1">
                <stop stop-color="currentColor" stop-opacity=".28"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/>
              </linearGradient></defs>
              <path d="M0 4H300 M0 52H300 M0 100H300" stroke="var(--line)" fill="none"/>
              <polygon v-if="series.length>1" :points="'0,100 '+line+' 300,100'" fill="url(#analysis-fill)"/>
              <polyline :points="line" stroke="currentColor" vector-effect="non-scaling-stroke" stroke-width="2" fill="none"/>
            </svg>
            <small v-for="n in [0,max/2,max]" :key="n" class="axis" :style="{top:y(n)+'%'}">{{fmt(n)}}</small>
            <small v-for="i in ticks" :key="'t'+i" class="tick" :style="{left:left(i)}">{{series[i].d.slice(5).replace('-','/')}}</small>
            <template v-for="(v,i) in points" :key="i">
              <i v-if="series.length<=14 || cursor===i" :class="{selected:cursor===i}" :style="{top:y(v)+'%',left:left(i)}"/>
            </template>
          </div>
        <div class="pager"><button aria-label="上一指标" @click="selectMetric(metric-1)"><ChevronLeft :size="16"/></button>
          <span v-for="(_,i) in metrics" :key="i" :class="{active:metric===i}"/>
          <button aria-label="下一指标" @click="selectMetric(metric+1)"><ChevronRight :size="16"/></button></div>
      </article>
      <footer>
        <p>累计阅读包含卡片停留和详情阅读，同一账号每 30 分钟最多计一次。详情访问按成功打开详情的请求统计，包含重复访问。</p>
        <p><template v-if="showRooms">新增会话按首次完成对话统计。</template>消息按对话轮次统计，重生成不计。</p>
      </footer>
    </template>
    <p v-else-if="report" class="empty-state" role="status">暂未开放</p>
    <p v-else role="status">正在读取作品数据…</p>
  </section>
</template>
<style scoped>
.analysis{display:grid;grid-template-columns:minmax(0,1fr);width:100%;max-width:960px;margin:0 auto;gap:16px;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.analysis header,.summary,.pager,.tabs{display:flex;align-items:center;gap:10px}
header>div{flex:1;min-width:0}.kicker{color:var(--accent);display:flex;align-items:center;gap:12px;font-family:serif;font-size:var(--text-13)}
.kicker:after{content:"";flex:1;height:1px;background:var(--line)}
h1{font-size:var(--text-22);margin:4px 0 0}
.segmented{display:grid;grid-template-columns:repeat(3,minmax(0,1fr))}
.segmented button[aria-pressed=true]{color:var(--accent);background:var(--soft);border-radius:inherit}
form{display:flex;align-items:end;flex-wrap:wrap;gap:10px}
label{display:grid;gap:5px;flex:1 1 140px;min-width:0}input{max-width:100%;min-width:0;width:100%}
.stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.stats article{display:grid;gap:6px;align-content:start;padding:14px}
.stats article:last-child:nth-child(odd){grid-column:1/-1}
.stats strong{font-size:var(--text-24,24px);line-height:1.25}
small,footer,label,.tabs button{font-size:var(--text-13);color:var(--muted)}
.trend{min-width:0;padding:16px}
.tabs button,.pager button{padding:0 4px;min-height:36px;background:transparent;border:0;color:var(--muted)}
.tabs button[aria-pressed=true]{border-bottom:2px solid var(--accent);color:var(--ink)}
.tabs button:before{content:"";display:inline-block;background:currentColor;width:6px;height:6px;border-radius:50%;margin-right:5px}
.tabs button[aria-pressed=true]:before{background:var(--accent)}
.summary{justify-content:space-between;margin:18px 0}.summary b{font-size:var(--text-20)}
.plot{height:146px;position:relative;margin:0 18px 30px 40px;color:var(--accent);touch-action:pan-y}
svg{display:block}.plot svg{width:100%;height:100%;overflow:visible}
.plot>*{pointer-events:none}.plot i,.axis,.tick{position:absolute;white-space:nowrap;font-size:var(--text-12)}
.axis{right:calc(100% + 8px);transform:translateY(-50%)}.tick{top:calc(100% + 6px);transform:translateX(-50%)}
.plot i{width:7px;height:7px;transform:translate(-50%,-50%);background:currentColor;border:1px solid var(--ink);border-radius:50%}
.plot i.selected{width:12px;height:12px}
.pager{justify-content:center;gap:5px}.pager button{padding:0 12px}
.pager span{width:5px;height:5px;border-radius:5px;background:var(--muted)}.pager span.active{width:15px;background:var(--accent)}
footer p{line-height:1.65;margin:4px 0}
@media(max-width:400px){.stats{gap:8px}.stats article,.trend{padding:10px}.tabs{gap:4px}.plot{height:110px}.tick:nth-of-type(5),.tick:nth-of-type(7){display:none}}
</style>
