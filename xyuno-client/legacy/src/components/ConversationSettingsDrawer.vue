<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { app, sessionFor, persist, report, newSession, exportWorkspace, applyAppearance, ensureSessionMemories, deleteMask, rolePrompt } from '../store';
import WorkCollectionButton from './WorkCollectionButton.vue';
import Icon from './Icon.vue';
import ModelPicker from './ModelPicker.vue';
import SessionContextPanel from './SessionContextPanel.vue';
import SessionStatePanel from './SessionStatePanel.vue';
import ConversationContext from './ConversationContext.vue';
import Prose from './Prose.vue';
import PersonaEditor from './PersonaEditor.vue';
import PlayerAvatar from './PlayerAvatar.vue';
import type { Mask, Session } from '../types';
import { operationError } from '../services/error-feedback';
import PureChatModeControl from './PureChatModeControl.vue';
const props = defineProps<{ sessionId: string; initial?: string }>();
const emit = defineEmits<{ close: [] }>();
const session = computed(() => sessionFor(props.sessionId));
const section = ref(props.initial || ''), root = ref<HTMLElement>();
const error = ref(''), saving = ref(false);
const progressPanel = ref<InstanceType<typeof SessionStatePanel>>();
function requestClose() {
  if (progressPanel.value) progressPanel.value.requestClose(() => emit('close'));
  else emit('close');
}
const editingMask = ref<Mask>(), editorOpen = ref(false);
const confirmingMask = ref<Mask>();
const maskBusy = computed(() => saving.value || app.busy || !!session.value?.pending || !!session.value?.pendingRequestId);
const selectedMask = computed(() => app.data.masks.find(m => m.id === session.value?.maskId));
const memories = computed(() => app.data.memories.filter(m => app.businessMode ? m.sourceSessionId === props.sessionId : m.roleId === session.value?.contentId));
const chapters = computed(() => app.businessMode ? session.value?.chapters || [] : app.data.stories.find(s => s.id === session.value?.contentId)?.chapters || []);
let active = true;
const previousFocus = document.activeElement as HTMLElement | null;
// The close button starts offscreen during the slide-in. Focusing it must not
// scroll the conversation's overflow container along with the drawer.
onMounted(() => void nextTick(() => root.value?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })));
onBeforeUnmount(() => { active = false; previousFocus?.isConnected && previousFocus.focus({ preventScroll: true }); });
function keyboard(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.stopPropagation(); requestClose(); }
  if (event.key !== 'Tab') return;
  const items = [...(root.value?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]') || [])].filter(el => el.offsetParent !== null);
  if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1)?.focus(); }
  else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0]?.focus(); }
}
watch(() => [section.value, props.sessionId, app.key], () => {
  if (section.value === 'memory' && session.value) void ensureSessionMemories(session.value).catch(() => {});
}, { immediate: true });
watch(() => [props.sessionId, app.key], () => { editorOpen.value = false; confirmingMask.value = undefined; saving.value = false; error.value = ''; });
function toggle(name: string) { section.value = section.value === name ? '' : name; confirmingMask.value = undefined; }
async function saveMask(event: Event) {
  await useMask((event.target as HTMLSelectElement).value);
}
async function useMask(id: string) {
  const s = session.value, owner = app.key;
  if (!s || saving.value) return;
  const old = s.maskId;
  s.maskId = id;
  saving.value = true; error.value = '';
  try { await persist(); }
  catch (e) { if (owner === app.key) { s.maskId = old; if (active && session.value === s) error.value = operationError(e); } }
  finally { if (active && owner === app.key && session.value === s) saving.value = false; }
}
function editMask(mask?: Mask) { confirmingMask.value = undefined; error.value = ''; editingMask.value = mask ? { ...mask } : undefined; editorOpen.value = true; }
async function maskSaved(mask: Mask) { editorOpen.value = false; await useMask(mask.id); }
async function removeMask() {
  const mask = confirmingMask.value, owner = app.key, target = props.sessionId;
  if (!mask || maskBusy.value) return;
  const current = () => active && owner === app.key && target === props.sessionId;
  saving.value = true; error.value = '';
  try { await deleteMask(mask.id); if (current()) confirmingMask.value = undefined; }
  catch (e) { if (current()) error.value = operationError(e); }
  finally { if (current()) saving.value = false; }
}
async function saveReading() {
  saving.value = true; error.value = '';
  try { await persist(); } catch (e) { if (active) error.value = (e as Error).message; }
  finally { if (active) saving.value = false; }
}
async function savePureChat(value: Session['chatOptions']) {
  const s = session.value, owner = app.key;
  if (!s || !value || saving.value) return;
  const old = s.chatOptions;
  s.chatOptions = value;
  if (!app.businessMode) {
    const role = app.data.roles.find(item => item.id === s.contentId);
    if (role) s.prompt = rolePrompt(role, value);
  }
  saving.value = true; error.value = '';
  try { await persist(); }
  catch (e) { if (owner === app.key && session.value === s) { s.chatOptions = old; error.value = operationError(e); } }
  finally { if (owner === app.key) saving.value = false; }
}
function updateReadingSize(event: Event) {
  app.data.preferences.fontSize = Number((event.target as HTMLInputElement).value) * 15 / 100;
  applyAppearance();
}
</script>
<template>
  <div class="conversation-drawer-scrim" @click.self="requestClose" @keydown="keyboard">
    <section ref="root" class="conversation-settings-drawer glass" role="dialog" aria-modal="true" aria-label="会话设置">
      <header><h2>会话设置</h2><button type="button" class="icon-button" aria-label="关闭会话设置" @click="requestClose"><Icon name="close" /></button></header>
      <template v-if="session">
        <p class="muted">{{ session.title }}</p>
        <PureChatModeControl v-if="session.kind === 'role'" :model-value="session.chatOptions" :disabled="saving || app.busy || !!session.pending || !!session.pendingRequestId" @update:model-value="savePureChat" />
        <button v-if="app.businessMode" class="drawer-row" type="button" :aria-expanded="section === 'model'" @click="toggle('model')"><Icon name="sparkles" /><span>会话模型</span><Icon name="down" /></button>
        <div v-if="section === 'model' && app.businessMode" class="drawer-panel"><ModelPicker /></div>
        <button class="drawer-row" type="button" :aria-expanded="section === 'reading'" @click="toggle('reading')"><Icon name="book" /><span>阅读偏好</span><Icon name="down" /></button>
        <div v-if="section === 'reading'" class="drawer-panel"><label class="field">文字大小 · {{ Math.round(Math.min(120, Math.max(90, app.data.preferences.fontSize / 15 * 100))) }}%<input type="range" min="90" max="120" :value="Math.min(120, Math.max(90, app.data.preferences.fontSize / 15 * 100))" :disabled="saving" @input="updateReadingSize" @change="saveReading" /></label><label class="drawer-row"><span>回复提示</span><input v-model="app.data.preferences.replyHints" type="checkbox" :disabled="saving" @change="saveReading" /></label></div>
        <button class="drawer-row" type="button" :disabled="!app.businessMode || !session.conversationId" :aria-expanded="section === 'context'" @click="toggle('context')"><Icon name="settings" /><span>上下文设置</span><Icon name="down" /></button>
        <SessionContextPanel v-if="section === 'context' && app.businessMode" :session-id="session.id" />
        <button class="drawer-row" type="button" :aria-expanded="section === 'mask'" @click="toggle('mask')"><Icon name="user" /><span>身份面具</span><Icon name="down" /></button>
        <div v-if="section === 'mask'" class="drawer-panel">
          <label class="field">当前会话身份<select :value="session.maskId" :disabled="maskBusy || editorOpen || !!confirmingMask" @change="saveMask"><option value="">使用默认身份</option><option v-for="mask in app.data.masks" :key="mask.id" :value="mask.id">{{ mask.name }}</option></select></label>
          <div v-if="selectedMask && !editorOpen" class="selected-persona"><span class="selected-persona-avatar"><PlayerAvatar :image-id="selectedMask.avatarImageId" :name="selectedMask.name" /></span><p class="muted">{{ selectedMask.description }}</p></div>
          <div v-if="!editorOpen && !confirmingMask" class="toolbar">
            <button type="button" class="button" :disabled="maskBusy" @click="editMask()">添加</button>
            <button type="button" class="button quiet" :disabled="maskBusy || !selectedMask" @click="editMask(selectedMask)">编辑</button>
            <button type="button" class="button quiet" :disabled="maskBusy || !selectedMask" @click="confirmingMask = selectedMask; error = ''">删除</button>
          </div>
          <div v-if="confirmingMask" role="group" aria-label="删除身份面具确认">
            <p>删除「{{ confirmingMask.name }}」？使用它的会话将恢复默认身份，已有消息保留。</p>
            <div class="toolbar"><button type="button" class="button quiet" :disabled="saving" @click="confirmingMask = undefined">取消</button><button type="button" class="button danger" :disabled="maskBusy" @click="removeMask">{{ saving ? '正在删除…' : '确认删除' }}</button></div>
          </div>
          <PersonaEditor v-if="editorOpen" :key="app.key + ':' + (editingMask?.id || 'new')" :mask="editingMask" :disabled="saving || app.busy || !!session.pending || !!session.pendingRequestId" @cancel="editorOpen = false" @saved="maskSaved" />
        </div>
        <button class="drawer-row" type="button" :aria-expanded="section === 'memory'" @click="toggle('memory')"><Icon name="brain" /><span>会话记忆</span><Icon name="down" /></button>
        <div v-if="section === 'memory'" class="drawer-panel"><ConversationContext v-if="app.businessMode" :session-id="session.id" /><p v-if="session.memoriesState === 'loading'" role="status">正在读取记忆…</p><div v-if="session.memoriesState === 'error'" class="status-banner" role="alert">{{ session.memoriesError }}<button type="button" class="button" @click="ensureSessionMemories(session).catch(() => {})">重新读取</button></div><p v-for="memory in memories" :key="memory.id">{{ memory.text }}</p><p v-if="!memories.length && (!app.businessMode || session.memoriesState === 'loaded')" class="muted">暂无固定记忆</p></div>
        <button v-if="session.kind === 'story'" class="drawer-row" type="button" :aria-expanded="section === 'chapters'" @click="toggle('chapters')"><Icon name="book" /><span>章节目录</span><Icon name="down" /></button>
        <div v-if="section === 'chapters'" class="drawer-panel"><details v-for="(chapter, index) in chapters" :key="chapter.id"><summary>{{ index + 1 }} · {{ chapter.title }}</summary><Prose :text="chapter.text" /></details><p v-if="!chapters.length" class="muted">目前没有固定章节</p></div>
        <SessionStatePanel ref="progressPanel" v-if="app.businessMode" :key="app.key + ':' + session.id" :session-id="session.id" :active="section" @toggle="toggle" @close="section = ''" />
        <WorkCollectionButton :content-id="session.contentId" />
        <button class="drawer-row" type="button" :disabled="app.busy" @click="newSession(session.contentId, session.kind).then(() => emit('close')).catch(report)"><Icon name="plus" /><span>开启新的会话</span></button>
        <button class="drawer-row" type="button" @click="exportWorkspace"><Icon name="download" /><span>导出当前空间</span></button>
        <p v-if="error" role="alert">{{ error }}</p>
      </template>
    </section>
  </div>
</template>
<style scoped>
.conversation-drawer-scrim { position: absolute; inset: 0; z-index: var(--z-drawer); display: flex; justify-content: flex-end; overflow: clip; background: rgb(0 0 0 / .22); }
.conversation-settings-drawer.glass { --surface-alpha: var(--glass-a-modal); width: min(60%, 430px); min-width: 0; flex: none; height: 100%; overflow-y: auto; overscroll-behavior: contain; padding: max(13px, env(safe-area-inset-top)) min(3.3vw, 13px) max(13px, env(safe-area-inset-bottom)); border-radius: 23px 0 0 23px; font: var(--text-13)/1.6 var(--serif); }
header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
h2 { font: 500 var(--text-22)/1.5 var(--sans); letter-spacing: 0; }
.muted { font: 400 var(--text-12)/1.6 var(--sans); }
.drawer-row, :deep(.progress-row) { display: flex; width: 100%; gap: 9px; min-height: 48px; padding: 9px 0; text-align: left; border-bottom: 1px solid var(--line); font: 500 var(--text-13)/1.6 var(--sans); }
.drawer-row > span:first-of-type, :deep(.progress-row-title) { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.drawer-row > svg, :deep(.progress-row > svg) { flex: none; }
.drawer-panel { display: grid; gap: 9px; padding-block: 13px; font-size: var(--text-13); }
.drawer-panel :deep(select) { width: 100%; }
.selected-persona { display: flex; align-items: flex-start; gap: 9px; }
.selected-persona-avatar { width: 44px; height: 44px; flex: none; }
.selected-persona p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.conversation-settings-drawer :deep(:is(h2, h3, legend)) { font: 500 var(--text-13)/1.6 var(--sans); letter-spacing: 0; }
.conversation-settings-drawer > header h2 { font: 500 var(--text-22)/1.5 var(--sans); }
.conversation-settings-drawer :deep(:is(.field, summary, .button)) { font: 500 var(--text-13)/1.6 var(--sans); }
.conversation-settings-drawer :deep(:is(input, textarea, select)) { min-width: 0; max-width: 100%; font: 400 var(--text-13)/1.6 var(--sans); }
.conversation-settings-drawer :deep(:is(.muted, small)) { font: 400 var(--text-12)/1.6 var(--sans); }
.conversation-settings-drawer :deep(strong) { font: 500 var(--text-13)/1.6 var(--sans); }
.conversation-settings-drawer :deep(.button) { white-space: nowrap; }
.conversation-settings-drawer :deep(.toolbar) { flex-wrap: wrap; }
</style>
