<script setup lang="ts">
import { computed, ref } from 'vue';
import { app, persist, report } from '../../../../packages/web-shared/src/store';
import Icon from '../../../../packages/web-shared/src/components/Icon.vue';

const emit = defineEmits<{ use: [prompt: string] }>();
defineProps<{ disabled: boolean }>();
const initial = ['继续', '推进剧情', '描写周围环境', '放慢一些节奏', '回顾目前的线索']
  .map(name => ({ name, prompt: name }));
const commands = computed(() => app.data.preferences.readerCommands ?? initial);
const manage = ref(false), editing = ref<number>(), name = ref(''), prompt = ref(''), saving = ref(false);
function edit(index: number) {
  editing.value = index;
  name.value = commands.value[index]?.name ?? '';
  prompt.value = commands.value[index]?.prompt ?? '';
}
async function save(next: typeof initial) {
  if (saving.value || next.length > 10) return;
  const prefs = app.data.preferences, old = prefs.readerCommands;
  saving.value = true;
  prefs.readerCommands = next;
  try { await persist(); editing.value = undefined; }
  catch (error) { prefs.readerCommands = old; report(error); }
  finally { saving.value = false; }
}
function commit() {
  if (editing.value === undefined || !name.value.trim() || !prompt.value.trim() || prompt.value.length > 2000) return;
  const next = commands.value.slice();
  next[editing.value] = { name: name.value.trim(), prompt: prompt.value.trim() };
  void save(next);
}
</script>
<template>
  <div class="reader-commands">
    <p v-if="editing === undefined" class="fine-print">OOC 是场外指导，例如「先写窗外的雨」。点指令随本轮发送，聊天只显示正文。</p>
    <template v-if="editing === undefined">
      <div class="command-controls"><button type="button" class="quiet" :disabled="saving" @click="manage = !manage">{{ manage ? '完成管理' : '管理指令' }}</button>
        <button v-if="manage" type="button" class="icon-button" title="添加指令" aria-label="添加指令" :disabled="saving || commands.length >= 10" @click="edit(commands.length)"><Icon name="plus" /></button>
        <span v-if="manage" class="command-count">{{ commands.length }}/10</span>
      </div>
      <div class="command-grid">
        <div v-for="(command, i) in commands" :key="i" class="command-entry">
          <button type="button" :disabled="saving || (!manage && disabled)" :title="manage ? '编辑指令' : '发送场外指令'" @click="manage ? edit(i) : emit('use', command.prompt)">{{ command.name }}</button>
          <button v-if="manage" type="button" class="icon-button" :aria-label="'删除指令：' + command.name" title="删除指令" :disabled="saving" @click="save(commands.filter((_, n) => n !== i))"><Icon name="close" :size="16" /></button>
        </div>
      </div>
    </template>
    <form v-else @submit.prevent="commit">
      <label class="field">指令名<input v-model="name" required maxlength="2000" placeholder="例如：放慢节奏" /></label>
      <label class="field">提示词<textarea v-model="prompt" required rows="2" maxlength="2000" placeholder="（OOC：先描写窗外的雨，再回应我的话。）" /></label>
      <div class="command-controls"><span class="command-count">{{ prompt.length }}/2000</span><button type="button" class="quiet" :disabled="saving" @click="editing = undefined"><span>取消</span></button><button class="command-save" :disabled="saving || !name.trim() || !prompt.trim()"><span>保存指令</span></button></div>
    </form>
  </div>
</template>
<style scoped>
.reader-commands { display:grid; gap:0; min-width:0; font-size:var(--text-12); line-height:1.45; }
.reader-commands .fine-print { margin:0; font:inherit; color:var(--muted); }
.reader-commands form { display:grid; gap:5px; }
.reader-commands .field { display:grid; gap:2px; margin:0; font:500 var(--text-12)/1.4 var(--serif); }
.reader-commands :is(input,textarea) { display:block; width:100%; min-height:0; margin:0; padding:5px 8px; font:400 var(--text-13)/1.4 var(--serif); border-radius:var(--r-s,11px); }
.reader-commands textarea { resize:vertical; }
.reader-commands .command-grid { display:flex; flex-wrap:wrap; gap:0 8px; }
.command-entry,.command-controls { display:flex; align-items:center; min-width:0; }
.command-entry { position:relative; max-width:100%; isolation:isolate; }
.command-entry::before,.command-controls button span { background:color-mix(in srgb,var(--surface-solid) 48%,transparent); border:1px solid var(--line); border-radius:999px; box-shadow:inset 0 .5px 0 color-mix(in srgb,var(--ink) 12%,transparent); }
.command-entry::before { content:''; position:absolute; inset:9px 0; z-index:-1; pointer-events:none; }
.reader-commands button { font:500 var(--text-12)/1.25 var(--serif); min-width:44px; min-height:44px; padding:0 8px; background:transparent; border:0; box-shadow:none; }
.command-entry button:first-child { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.command-entry .icon-button,.command-controls .icon-button { width:44px; padding:0; flex:none; }
.reader-commands button:focus-visible { outline:2px solid var(--accent); outline-offset:-3px; }
.command-controls { gap:2px; }
.command-count { font:400 var(--text-12)/1.3 var(--font-num,system-ui); color:var(--muted); font-variant-numeric:tabular-nums; }
form .command-count { margin-right:auto; }
form .command-controls button { padding:0 2px; }
.command-controls button span { display:inline-grid; align-items:center; min-height:2em; padding:0 10px; }
.command-save:not(:disabled) span { color:var(--ink); background:color-mix(in srgb,var(--accent) 22%,var(--surface)); }
</style>
