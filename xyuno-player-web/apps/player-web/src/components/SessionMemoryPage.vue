<script setup lang="ts">
import { LINGXIN_MODEL } from '../../../../packages/web-shared/src/services/models';
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { Pencil, RotateCw } from '@lucide/vue';
import { app, businessClient, sessionFor } from '../../../../packages/web-shared/src/store';
import { requestId } from '../../../../packages/web-shared/src/services/business';
import { sessionUiError } from '../../../../packages/web-shared/src/services/error-feedback';

type Kind = 'short' | 'long';
type Settings = {enabled:boolean; short_interval:number; compression_trigger:number};
type Block = {id:string; kind:Kind; start_turn:number; end_turn:number; start_seq:number; end_seq:number; text:string; revision:number; active:boolean; needs_regeneration:boolean};
type MemoryPage = {revision:number; model:string; settings:Settings; completed_turns:number; short_remaining:number; long_min_remaining:number; counts:Record<Kind,number>; blocks:Block[];
  short_memory?:{charge_below:number;default_interval:number;price:number;free_price:number}};

const props = defineProps<{sessionId:string}>();
const page = ref<MemoryPage>();
const form = reactive({enabled:true, interval:5, percent:80});
const kinds:Kind[] = ['short','long'];
const labels:Record<Kind,string> = {short:'短期记忆', long:'长期记忆'};
const selected = ref<Kind>('short');
const busy = ref(''), workingBlock = ref(''), error = ref(''), notice = ref('');
const editing = ref<Block>(), draft = ref('');
const editArea = ref<HTMLTextAreaElement[]>();
const session = computed(()=>sessionFor(props.sessionId));
const settingsDirty = computed(()=>{
  const saved = page.value?.settings;
  return !!saved && (saved.enabled !== form.enabled || saved.short_interval !== form.interval || Math.round(saved.compression_trigger * 100) !== form.percent);
});
const locked = computed(()=>!!busy.value || !!session.value?.pending || !!session.value?.pendingRequestId || app.busy);
const visible = computed(()=>page.value?.blocks.filter(b=>b.kind===selected.value).slice().sort((a,b)=>b.end_turn-a.end_turn || b.end_seq-a.end_seq) ?? []);
const editDirty = computed(()=>!!editing.value && draft.value !== editing.value.text);
const timer = computed(()=>{
  const p = page.value;
  if (!p) return '';
  if (!p.settings.enabled) return '自动记忆已关闭';
  if (p.short_remaining === 0) return '短期记忆等待归档';
  if (p.model === LINGXIN_MODEL) return '距下一次轮数归档还有 ' + p.short_remaining + ' 轮';
  const short = '距下一次短记还有 ' + p.short_remaining + ' 轮';
  return short + (p.long_min_remaining > 0 ? '，长期记忆至少还需 ' + p.long_min_remaining + ' 轮' : '，达到压缩线可生成长期记忆');
});

let epoch = 0, controller = new AbortController();
function resetForm(data:MemoryPage) {
  form.enabled = data.settings.enabled;
  form.interval = data.settings.short_interval;
  form.percent = Math.round(data.settings.compression_trigger * 100);
}
function hasUnsavedChanges(){return settingsDirty.value || editDirty.value}
function discardChanges(){
  if (!page.value || busy.value) return false;
  resetForm(page.value); editing.value = undefined;
  return true;
}
defineExpose({hasUnsavedChanges,discardChanges});
type Action = 'load'|'save'|'edit'|'regenerate';
async function act(action:Action, block?:Block) {
  const client = businessClient(), s = session.value, current = page.value, ticket = epoch;
  if (!client || !s?.conversationId) { error.value = '连接当前会话后可查看记忆。'; return; }
  if (busy.value || (action !== 'load' && (!current || locked.value))) return;
  const conv = client.conversation(s), path = '/conversations/' + conv.id;
  const signal = controller.signal;
  const live = ()=>ticket===epoch && client===businessClient() && !signal.aborted;
  busy.value = action; workingBlock.value = block?.id || ''; error.value = ''; notice.value = '';
  try {
    let next;
    if (action === 'load') next = await client.read(path+'/memory-blocks',signal);
    else if (action === 'save') {
      next = await client.write(path+'/memory-blocks','PATCH',{
        revision:current!.revision,enabled:form.enabled,short_interval:form.interval,compression_trigger:form.percent/100,
      });
    } else if (action === 'edit' && block) {
      next = await client.write(path+'/memory-blocks/'+encodeURIComponent(block.id),'PATCH',{revision:block.revision,text:draft.value.trim()});
    } else if (action === 'regenerate' && block) {
      const key = requestId();
      const task = await client.task(path+'/summaries',{
        request_id:key,expected_revision:current!.revision,memory_block_id:block.id,memory_block_revision:block.revision,
      },key);
      await client.wait(task,signal);
      if (!live()) return;
      next = await client.read(path+'/memory-blocks',signal);
    }
    if (!live() || !next) return;
    page.value = next as MemoryPage;
    if (!current || action==='save' || action==='load') resetForm(page.value);
    if (!current && !next.counts.short && next.counts.long) selected.value = 'long';
    conv.revision = s.revision = next.revision;
    if (action==='edit') editing.value = undefined;
    if (action !== 'load') notice.value = action === 'save' ? '设置已保存。' : '记忆已更新。';
  } catch(e) {
    if (live()) error.value = sessionUiError(e,'memory') || '暂时无法读取会话记忆。';
  } finally { if (live()) { busy.value = ''; workingBlock.value = ''; } }
}
function edit(block:Block) {
  editing.value=block; draft.value=block.text;
  nextTick(()=>editArea.value?.[0]?.focus());
}
function choose(kind:Kind) { selected.value=kind; editing.value=undefined; }
function pieces(content:string) { return content.split(/(【[^【】\n]{1,16}】)/u); }
watch(form,()=>{ notice.value=''; });
watch(()=>[props.sessionId,app.key],()=>{
  epoch++; controller.abort(); controller=new AbortController();
  page.value=undefined; busy.value=''; editing.value=undefined; selected.value='short';
  void act('load');
},{immediate:true});
onBeforeUnmount(()=>{epoch++; controller.abort();});
</script>
<template>
  <section class="memory-panel drawer-panel" aria-label="Ta 的记忆">
    <p v-if="!page && busy" class="muted" role="status">正在读取记忆…</p>
    <p v-if="error" class="status-banner" role="alert">
      {{error}} <button v-if="!hasUnsavedChanges()" type="button" class="button quiet" :disabled="!!busy" @click="act('load')">重新读取</button>
    </p>
    <template v-if="page">
      <div class="memory-row">
        <label id="memory-switch-label">自动记忆</label>
        <button id="memory-switch" type="button" class="pure-chat-switch" role="switch" aria-labelledby="memory-switch-label"
          :aria-checked="form.enabled" :disabled="locked" @click="form.enabled=!form.enabled"><span /></button>
      </div>
      <div class="field">
        <div class="memory-row"><label for="memory-interval">短期记忆周期</label><output for="memory-interval">{{form.interval}} 轮</output></div>
        <input id="memory-interval" v-model.number="form.interval" type="range" min="5" max="20" step="1"
          :aria-valuetext="form.interval+' 轮'" :disabled="locked || !form.enabled" />
        <small class="muted">5–20 轮</small>
        <small v-if="form.enabled && page.short_memory?.price" class="muted" aria-live="polite">
          低于 {{page.short_memory.charge_below}} 轮按次计费 ·
          <template v-if="form.interval < page.short_memory.charge_below">
            每份短记 {{page.short_memory.price / 1000000}} 通用电量
            <template v-if="page.short_memory.free_price">，优先使用 {{page.short_memory.free_price / 1000000}} 免费电量（限时优先）</template>
          </template>
          <template v-else>当前周期免费</template>
        </small>
      </div>
      <div class="field">
        <div class="memory-row"><label for="memory-ratio">压缩比例</label><output for="memory-ratio">{{form.percent}}%</output></div>
        <input id="memory-ratio" v-model.number="form.percent" type="range" min="50"
          :max="Math.max(90, Math.round(page.settings.compression_trigger*100))" step="1" :aria-valuetext="form.percent+'%'"
          aria-describedby="memory-ratio-hint" :disabled="locked || !form.enabled" />
        <small id="memory-ratio-hint" class="muted">{{page.model===LINGXIN_MODEL
          ? '灵芯达到轮数或历史占用达到 ' + form.percent + '% 时生成短记。'
          : 'Agent 历史占用达到 ' + form.percent + '%，且有三个连续短记时生成长记。'}}</small>
      </div>
      <div class="toolbar"><button type="button" class="button primary mem-save" :disabled="locked || !settingsDirty"
        @click="act('save')">{{busy==='save'?'保存中…':'保存设置'}}</button></div>
      <p v-if="notice" class="muted" role="status">{{notice}}</p>
      <section class="memory-archive" aria-label="记忆档案">
        <h3>当前所有故事分支</h3>
        <div class="segmented memory-tabs" role="group" aria-label="记忆类型">
          <button v-for="kind in kinds" :key="kind" type="button" :class="{selected:selected===kind}"
            :aria-pressed="selected===kind" :disabled="!!editing || !!busy" @click="choose(kind)">{{labels[kind]}} {{page.counts[kind]}} 条</button>
        </div>
        <p v-if="!visible.length" class="muted">暂无{{labels[selected]}}</p>
        <article v-for="block in visible" :key="block.id" class="mem-card">
          <h4>第 {{block.start_turn}}–{{block.end_turn}} 轮</h4>
          <small v-if="!block.active" class="muted">其他故事分支</small>
          <small v-else-if="block.needs_regeneration" class="muted">来源已更新</small>
          <template v-if="editing?.id===block.id">
            <textarea ref="editArea" v-model="draft" rows="5" maxlength="12000" aria-label="记忆正文" :disabled="locked" />
            <div class="toolbar">
              <button type="button" class="button quiet" :disabled="locked" @click="editing=undefined">取消</button>
              <button type="button" class="button primary" :disabled="locked || !editDirty || !draft.trim()" @click="act('edit',block)">保存记忆</button>
            </div>
          </template>
          <template v-else>
            <p class="memory-prose"><template v-for="(part,i) in pieces(block.text)" :key="i"><strong v-if="i%2">{{part}}</strong><template v-else>{{part}}</template></template></p>
            <div v-if="block.active" class="toolbar">
              <button type="button" class="button quiet" :disabled="locked || !!editing || settingsDirty || !page.settings.enabled || (block.kind==='long' && page.model===LINGXIN_MODEL)"
                :title="block.kind==='long' && page.model===LINGXIN_MODEL ? '切换到 Agent 可重新生成长期记忆' : undefined" @click="act('regenerate',block)"><RotateCw :size="14" />{{busy==='regenerate' && workingBlock===block.id ? '生成中…' : '重新生成'}}</button>
              <button type="button" class="button quiet" :disabled="locked || !!editing || settingsDirty" @click="edit(block)"><Pencil :size="14" />编辑</button>
            </div>
          </template>
        </article>
        <small class="muted" role="status">{{timer}}</small>
      </section>
    </template>
  </section>
</template>
<style scoped>
.memory-panel, .memory-archive, .mem-card { display:grid; gap:12px; min-width:0; }
.memory-row { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.memory-row label, .memory-row output { font:500 var(--text-13)/1.6 var(--sans); }
.memory-row output { color:var(--accent); white-space:nowrap; }
.memory-panel p, .memory-panel :is(h3,h4) { margin:0; }
.memory-panel input[type=range], .memory-panel textarea { width:100%; }
.memory-panel .memory-tabs { display:flex; flex-wrap:wrap; }
.memory-tabs button { flex:1; }
.memory-archive, .mem-card { border-top:1px solid var(--line); padding-top:12px; }
.mem-card h4 { font:500 var(--text-13)/1.6 var(--sans); }
.memory-prose { white-space:pre-line; overflow-wrap:anywhere; line-height:1.7; }
.memory-prose strong { color:var(--accent); }
</style>
