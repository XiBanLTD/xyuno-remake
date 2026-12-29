<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { app, businessClient, sessionFor, persist, report, newSession, applyAppearance, deleteMask } from '../../../../packages/web-shared/src/store';
import WorkCollectionButton from './WorkCollectionButton.vue';
import Icon from '../../../../packages/web-shared/src/components/Icon.vue';
import ModelPicker from './ModelPicker.vue';
import SessionMemoryPage from './SessionMemoryPage.vue';
import SessionStatePanel from './SessionStatePanel.vue';
import Prose from '../../../../packages/web-shared/src/components/Prose.vue';
import PersonaEditor from './PersonaEditor.vue';
import PlayerAvatar from '../../../../packages/web-shared/src/components/PlayerAvatar.vue';
import type { Mask, Session } from '../../../../packages/contracts/types';
import { sessionUiError } from '../../../../packages/web-shared/src/services/error-feedback';
import PureChatModeControl from './PureChatModeControl.vue';
import { hasPresentation } from '../../../../packages/contracts/runtime/role-presentation.mjs';
import { normalizePureChat } from '../../../../packages/contracts/runtime/pure-chat.mjs';
const props = defineProps<{ sessionId: string; initial?: string }>();
const emit = defineEmits<{ close: [] }>();
const session = computed(() => sessionFor(props.sessionId));
const section = ref(props.initial || ''), root = ref<HTMLElement>();
const modelsExpanded = computed({
  get: () => section.value === 'model',
  set: (open: boolean) => { if (open !== (section.value === 'model')) toggle('model'); },
});
const error = ref(''), saving = ref(false);
const progressPanel = ref<InstanceType<typeof SessionStatePanel>>();
const contextPanel = ref<InstanceType<typeof SessionMemoryPage>>();
const personaEditor = ref<InstanceType<typeof PersonaEditor>>();
type PendingGuard = { section: 'context' | 'mask'; close: boolean; run: () => void };
const pendingGuard = ref<PendingGuard>();
function requestClose() {
  const close = () => runWithGuard(() => emit('close'), true);
  if (progressPanel.value) progressPanel.value.requestClose(close);
  else close();
}
const editingMask = ref<Mask>(), editorOpen = ref(false);
const confirmingMask = ref<Mask>();
const maskBusy = computed(() => saving.value || app.busy || !!session.value?.pending || !!session.value?.pendingRequestId);
const selectedMask = computed(() => app.data.masks.find(m => m.id === session.value?.maskId));
const chapters = computed(() => app.businessMode ? session.value?.chapters || [] : app.data.stories.find(s => s.id === session.value?.contentId)?.chapters || []);
const hasBeforeStatus = computed(() => {
  const role = session.value?.roleSnapshot;
  return !!(hasPresentation(role?.presentation) && role?.presentation?.before?.trim());
});
const hasAfterStatus = computed(() => {
  const role = session.value?.roleSnapshot;
  return !!(hasPresentation(role?.presentation) && role?.presentation?.after?.trim());
});
let active = true;
const previousFocus = document.activeElement as HTMLElement | null;
// The close button starts offscreen during the slide-in. Focusing it must not
// scroll the conversation's overflow container along with the drawer.
onMounted(() => void nextTick(() => root.value?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })));
onBeforeUnmount(() => { active = false; previousFocus?.isConnected && previousFocus.focus({ preventScroll: true }); });
function keyboard(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.stopPropagation(); if (pendingGuard.value) cancelGuard(); else requestClose(); }
  if (event.key !== 'Tab') return;
  const items = [...(root.value?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]') || [])].filter(el => el.offsetParent !== null);
  if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1)?.focus(); }
  else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0]?.focus(); }
}
watch(() => [props.sessionId, app.key], () => { editorOpen.value = false; confirmingMask.value = undefined; saving.value = false; error.value = ''; pendingGuard.value = undefined; });
function dirtySection(): 'context' | 'mask' | undefined {
  if (section.value === 'context' && contextPanel.value?.hasUnsavedChanges()) return 'context';
  if (section.value === 'mask' && editorOpen.value && personaEditor.value?.hasUnsavedChanges()) return 'mask';
  return undefined;
}
function runWithGuard(run: () => void, close = false) {
  const dirty = dirtySection();
  if (dirty) { pendingGuard.value = { section: dirty, close, run }; return; }
  run();
}
function discardAndContinue() {
  const pending = pendingGuard.value;
  if (!pending) return;
  const discarded = pending.section === 'context'
    ? contextPanel.value?.discardChanges()
    : personaEditor.value?.discardChanges();
  if (!discarded) return;
  pendingGuard.value = undefined;
  pending.run();
}
function cancelGuard() { pendingGuard.value = undefined; }
function toggle(name: string) {
  runWithGuard(() => {
    section.value = section.value === name ? '' : name;
    confirmingMask.value = undefined;
    error.value = '';
  });
}
async function saveConversationPatch(s: Session, changes: Record<string, unknown>) {
  const client = businessClient();
  if (app.businessMode && client && s.conversationId && client.conversations.has(s.id)) {
    await client.patchConversation(s, changes);
    return;
  }
  await persist();
}
async function saveMask(event: Event) {
  await useMask((event.target as HTMLSelectElement).value);
}
async function useMask(id: string) {
  const s = session.value, owner = app.key;
  if (!s || saving.value) return;
  const old = s.maskId;
  s.maskId = id;
  saving.value = true; error.value = '';
  try {
    const client = businessClient();
    if (app.businessMode && client && s.conversationId && client.conversations.has(s.id)) {
      const persona = id ? client.personas.get(id) : undefined;
      await client.patchConversation(s, { persona_id: persona?.id || id || null });
    } else await persist();
  }
  catch (e) { if (owner === app.key) { s.maskId = old; if (active && session.value === s) error.value = sessionUiError(e, 'settings'); } }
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
  catch (e) { if (current()) error.value = sessionUiError(e, 'settings'); }
  finally { if (current()) saving.value = false; }
}
async function saveReading() {
  saving.value = true; error.value = '';
  try { await persist(); } catch (e) { if (active) error.value = (e as Error).message; }
  finally { if (active) saving.value = false; }
}
async function savePureChat(value: Session['chatOptions']) {
  const s = session.value, owner = app.key;
  if (!s || s.detailLoaded === false || s.kind !== 'role' || !value || saving.value) return;
  const old = s.chatOptions;
  const pure = normalizePureChat(value);
  if (JSON.stringify(pure) === JSON.stringify(normalizePureChat(old))) return;
  s.chatOptions = value;
  saving.value = true; error.value = '';
  try { await saveConversationPatch(s, { chat_options: { pure_chat: pure } }); }
  catch (e) { if (owner === app.key && session.value === s) { s.chatOptions = old; error.value = sessionUiError(e, 'settings'); } }
  finally { if (owner === app.key) saving.value = false; }
}
async function saveInnerOs(enabled: boolean) {
  const s = session.value, owner = app.key;
  if (!s || s.detailLoaded === false || s.kind !== 'role' || s.roleSnapshot?.innerOs === false ||
      enabled === (s.innerOs !== false) || saving.value) return;
  const old = s.innerOs;
  s.innerOs = enabled;
  saving.value = true; error.value = '';
  try { await saveConversationPatch(s, { chat_options: { inner_os: enabled } }); }
  catch (e) { if (owner === app.key && session.value === s) { s.innerOs = old; error.value = sessionUiError(e, 'settings'); } }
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
        <PureChatModeControl v-if="session.kind === 'role'" :allowed="session.roleSnapshot?.pureChat?.enabled" :card-stage="session.roleSnapshot?.stageEnabled" :has-before-status="hasBeforeStatus" :has-after-status="hasAfterStatus" :model-value="session.chatOptions" :disabled="saving || app.busy || !!session.pending || !!session.pendingRequestId" @update:model-value="savePureChat" />
        <section v-if="session.kind === 'role'" class="session-feature-control" aria-label="内心 OS">
          <div class="session-feature-row">
            <span><strong>内心 OS</strong><small>允许模型在回复中写出未说出口的想法。</small></span>
            <button type="button" class="pure-chat-switch" role="switch" aria-label="内心 OS" :aria-checked="session.innerOs !== false && session.roleSnapshot?.innerOs !== false" :aria-disabled="session.roleSnapshot?.innerOs === false || saving || app.busy || !!session.pending || !!session.pendingRequestId" :disabled="session.roleSnapshot?.innerOs === false || saving || app.busy || !!session.pending || !!session.pendingRequestId" @click="saveInnerOs(session.innerOs === false)"><span /></button>
          </div>
        </section>
        <button v-if="app.businessMode" class="drawer-row" type="button" :aria-expanded="section === 'model'" @click="toggle('model')"><Icon name="sparkles" /><span>会话模型</span><Icon name="down" /></button>
        <div v-if="app.businessMode" class="drawer-panel xyuno-model-panel"><ModelPicker v-model:expanded="modelsExpanded" /></div>
        <button class="drawer-row" type="button" :aria-expanded="section === 'reading'" @click="toggle('reading')"><Icon name="book" /><span>阅读偏好</span><Icon name="down" /></button>
        <div v-if="section === 'reading'" class="drawer-panel"><label class="field">文字大小 · {{ Math.round(Math.min(120, Math.max(90, app.data.preferences.fontSize / 15 * 100))) }}%<input type="range" min="90" max="120" :value="Math.min(120, Math.max(90, app.data.preferences.fontSize / 15 * 100))" :disabled="saving" @input="updateReadingSize" @change="saveReading" /></label></div>
        <button class="drawer-row" type="button" :disabled="!app.businessMode || !session.conversationId" :aria-expanded="section === 'context'" aria-controls="session-memory-body" @click="toggle('context')"><Icon name="settings" /><span>Ta 的记忆</span><Icon name="down" /></button>
        <SessionMemoryPage v-if="section === 'context' && app.businessMode" id="session-memory-body" ref="contextPanel" :session-id="session.id" />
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
          <PersonaEditor v-if="editorOpen" ref="personaEditor" :key="app.key + ':' + (editingMask?.id || 'new')" :mask="editingMask" :disabled="saving || app.busy || !!session.pending || !!session.pendingRequestId" @cancel="editorOpen = false" @saved="maskSaved" />
        </div>
        <button v-if="session.kind === 'story'" class="drawer-row" type="button" :aria-expanded="section === 'chapters'" @click="toggle('chapters')"><Icon name="book" /><span>章节目录</span><Icon name="down" /></button>
        <div v-if="section === 'chapters'" class="drawer-panel"><details v-for="(chapter, index) in chapters" :key="chapter.id"><summary>{{ index + 1 }} · {{ chapter.title }}</summary><Prose :text="chapter.text" /></details><p v-if="!chapters.length" class="muted">目前没有固定章节</p></div>
        <SessionStatePanel ref="progressPanel" v-if="app.businessMode" :key="app.key + ':' + session.id" :session-id="session.id" :active="section" @toggle="toggle" @close="section = ''" />
        <WorkCollectionButton :key="app.key + session.id" :role-room="session.kind === 'role'" :content-id="session.contentId" />
        <button v-if="session.kind === 'story'" class="drawer-row" type="button" :disabled="app.busy" @click="newSession(session.contentId, session.kind, session.storyId).then(() => emit('close')).catch(report)"><Icon name="plus" /><span>开启新的会话</span></button>
        <p v-if="error" role="alert">{{ error }}</p>
      </template>
      <div v-if="pendingGuard" class="settings-unsaved-scrim" role="presentation" @click.self="cancelGuard">
        <section class="settings-unsaved-dialog glass" role="dialog" aria-modal="true" aria-label="未保存的设置" @keydown.esc.stop.prevent="cancelGuard">
          <h3>还有未保存的{{ pendingGuard.section === 'context' ? '记忆设置' : '身份面具' }}改动</h3>
          <p>先回到当前面板保存，或放弃这些改动{{ pendingGuard.close ? '并关闭设置' : '再切换面板' }}。</p>
          <div class="toolbar">
            <button type="button" class="button quiet" @click="cancelGuard">继续编辑</button>
            <button type="button" class="button danger" @click="discardAndContinue">{{ pendingGuard.close ? '放弃并关闭' : '放弃并切换' }}</button>
          </div>
        </section>
      </div>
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
.session-feature-control { display: grid; gap: 10px; padding: 13px 0; border-bottom: 1px solid var(--line); }
.session-feature-row { display: flex; align-items: center; gap: 13px; }
.session-feature-row > span { display: grid; gap: 3px; flex: 1; min-width: 0; font: 500 var(--text-13)/1.6 var(--sans); }
.session-feature-row small { color: var(--muted); font: 400 var(--text-12)/1.6 var(--sans); }
:deep(.pure-chat-switch) { position: relative; width: 52px; height: 20px; flex: none; padding: 0; border: 0; border-radius: var(--r-pill); background: color-mix(in srgb,currentColor 9%,transparent); cursor: pointer; transition: background-color var(--dur-micro) var(--ease-out); }
:deep(.pure-chat-switch > span) { position: absolute; width: 26px; height: 26px; top: -3px; left: 3px; border-radius: 50%; background: radial-gradient(circle at 32% 25%,hsl(var(--hue) calc(var(--saturation) * .08) 97%),hsl(var(--hue) calc(var(--saturation) * .12) 89%) 58%,hsl(var(--hue) calc(var(--saturation) * .18) 76%)); box-shadow: 0 1px 3px rgb(0 0 0 / .2); transition: transform var(--dur-micro) var(--ease-out); }
:deep(.pure-chat-switch[aria-checked='true']) { background: var(--accent); }
:deep(.pure-chat-switch[aria-checked='true'] > span) { transform: translateX(20px); }
.settings-unsaved-scrim { position: absolute; inset: 0; z-index: 3; display: grid; place-items: center; padding: 18px; background: rgb(0 0 0 / .18); }
.settings-unsaved-dialog { display: grid; gap: 10px; width: min(100%, 340px); padding: 18px; border-radius: 18px; }
.settings-unsaved-dialog h3, .settings-unsaved-dialog p { margin: 0; }
.settings-unsaved-dialog p { color: var(--muted); font-size: var(--text-12); }
.settings-unsaved-dialog .toolbar { justify-content: flex-end; }
</style>
