<script setup lang="ts">
import { feedbackSnapshot } from '../services/feedback-snapshot';
import { blockNotice } from '../services/blocked-inputs';
import { nextTick, onMounted, onUnmounted, ref } from 'vue';
import { Bug, ImagePlus, LoaderCircle, Send, X } from '@lucide/vue';
import { app, businessClient, notify, uid, uploadPortrait } from '../../../../packages/web-shared/src/store';
import { emailAuthRequest } from '../../../../packages/web-shared/src/services/email-auth';
import { productRequest } from '../../../../packages/web-shared/src/services/product';
import { recentDiagnostics, installDiagnosticListeners } from '../../../../packages/web-shared/src/services/diagnostics';

const props = defineProps<{ authPage?: 'login' | 'register' }>();
type Attachment = { id: string };
const open = ref(false);
const sandbox = ref(false);
let snapshot: { version: 1; role: import('../../../../packages/contracts/types').RoleCard; variablesText: string; width: number; dark: boolean } | undefined;
let snapshotOwner: string | undefined;
const kind = ref('界面异常');
const subject = ref('');
const text = ref('');
const image = ref<File>();
const preview = ref('');
const busy = ref(false);
const error = ref('');
const success = ref(false);
const fileInput = ref<HTMLInputElement>();
const panel = ref<HTMLDialogElement>();
const side = ref<'left' | 'right'>('right');
const position = ref<number>();
const offset = ref<number>();
let drag: { id: number; x: number; y: number; left: number; top: number } | undefined;
let dragged = false;
let closeTimer: ReturnType<typeof setTimeout> | undefined;

function startDrag(event: PointerEvent) {
  if (props.authPage || !event.isPrimary || event.button !== 0) return;
  const button = event.currentTarget as HTMLElement;
  const {left, top} = button.getBoundingClientRect();
  drag = {id:event.pointerId, x:event.clientX, y:event.clientY, left, top};
  dragged = false;
  button.setPointerCapture(event.pointerId);
}
function moveDrag(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId) return;
  const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
  if (!dragged && Math.hypot(dx, dy) < 6) return;
  dragged = true;
  const button = event.currentTarget as HTMLElement;
  offset.value = Math.max(0, Math.min(innerWidth - button.offsetWidth, drag.left + dx));
  position.value = (drag.top + dy) / Math.max(1, innerHeight - button.offsetHeight);
}
function endDrag(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId) return;
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  if (dragged) {
    side.value = rect.left + rect.width / 2 < innerWidth / 2 ? 'left' : 'right';
    position.value = rect.top / Math.max(1, innerHeight - rect.height);
  }
  drag = undefined;
  offset.value = undefined;
  if (!dragged && event.type === 'pointerup' && event.pointerType === 'touch') void openPanel();
}

const kinds = ['Bug 报告', '界面异常', '功能建议', '其他'];

function reset() {
  sandbox.value = false;
  snapshot = undefined;
  snapshotOwner = undefined;
  subject.value = '';
  text.value = '';
  kind.value = '界面异常';
  image.value = undefined;
  if (preview.value) URL.revokeObjectURL(preview.value);
  preview.value = '';
  error.value = '';
}
function close() {
  if (busy.value) return;
  clearTimeout(closeTimer);
  panel.value?.close();
  open.value = false;
  success.value = false;
  reset();
}
function selectImage(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  (event.target as HTMLInputElement).value = '';
  if (!file) return;
  const video = sandbox.value && file.type === 'video/mp4';
  if (!video && !/^image\/(png|jpe?g|webp|gif)$/.test(file.type)) {
    error.value = sandbox.value ? '请选择 PNG、JPEG、WebP、GIF 图片或 MP4 视频。' : '请选择 PNG、JPEG、WebP 或 GIF 图片。';
    return;
  }
  if (!file.size || file.size > 5 * 1024 * 1024) {
    error.value = !file.size ? '请选择非空文件。' : video ? '视频不能超过 5 MB。' : '图片不能超过 5 MB。';
    return;
  }
  if (preview.value) URL.revokeObjectURL(preview.value);
  image.value = file;
  preview.value = URL.createObjectURL(file);
  error.value = '';
}
function removeImage() {
  image.value = undefined;
  if (preview.value) URL.revokeObjectURL(preview.value);
  preview.value = '';
}
function accountId() {
  const value = businessClient()?.account?.account_id;
  return typeof value === 'string' ? value : '';
}
function sessionSummary() {
  return app.data.sessions.slice(-3).map((session) => ({
    id: session.id,
    conversationId: session.conversationId,
    contentId: session.contentId,
    title: session.title,
    kind: session.kind,
    model: session.model,
    messageCount: session.messages.length,
    lastMessageId: session.messages.at(-1)?.id,
    pending: !!session.pending,
    pendingRequestId: session.pendingRequestId,
    lastTask: session.pendingText ? 'pending' : undefined,
  }));
}
/** Where the report was written and a short summary of what the page recorded, in the small scalar form the ticket keeps. */
function ticketContext() {
  const recent = recentDiagnostics(10);
  return {
    page: `${location.pathname}${location.hash}`.slice(0, 300),
    viewport: `${window.innerWidth}×${window.innerHeight}`.slice(0, 40),
    diagnostics: { app: 'player-web', recorded: recent.length, codes: recent.map(entry => String(entry.code ?? '').slice(0, 40)).filter(Boolean) },
  };
}
function diagnosticText(conversation?:string) {
  const route = `${location.pathname}${location.hash}`.slice(0, 240);
  const diagnostics = recentDiagnostics(10)
    .map((entry) => [entry.at, entry.code, entry.message, entry.requestId].filter(Boolean).join(' ')
      .replace(/\s+/g, ' ').slice(0, 180))
    .join('\n');
  return [
    `反馈类型：${kind.value}`,
    `账号：${accountId() || '未知'}`,
    `账号名称：${String(app.data.profile.name || '').slice(0, 80) || '未知'}`,
    ...(conversation ? [blockNotice(accountId(),conversation)].filter(Boolean) : []),
    `当前页面：${route}`,
    `视口：${window.innerWidth}×${window.innerHeight}`,
    `客户端：${navigator.userAgent.slice(0, 180)}`,
    ...(sandbox.value ? [] : [`最近会话：${JSON.stringify(sessionSummary())}`]),
    `前端诊断：\n${diagnostics || '暂无'}`,
  ].join('\n');
}
async function upload(file: File, current: NonNullable<ReturnType<typeof businessClient>>): Promise<Attachment> {
  const owner = current.account.account_id;
  const checkOwner = () => {
    if (!owner || current !== businessClient() || owner !== current.account.account_id || !current.api.sessionCurrent())
      throw new Error('账号已切换，请重新提交。');
  };
  checkOwner();
  if (file.type === 'video/mp4' && !current.account.support_attachments) {
    // A session can outlive a change to the site's private attachment storage.
    const fresh = await current.read('/me?view=directory');
    checkOwner();
    if (fresh.account_id !== owner) throw new Error('账号已切换，请重新提交。');
    if (fresh.support_attachments !== true) throw new Error('当前服务暂不支持视频附件，请上传图片。');
    current.account.support_attachments = true;
  }
  if (!current.account.support_attachments) return uploadPortrait(file);
  const bytes = new Uint8Array(await file.arrayBuffer());
  checkOwner();
  let raw = '';
  for (let i = 0; i < bytes.length; i += 8192)
    raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  const result = await current.write('/support/attachments', 'POST', { data: btoa(raw) }, uid());
  if (!result?.id) throw new Error('附件上传未返回编号。');
  return { id: result.id };
}
async function submit() {
  if (busy.value || success.value) return;
  const title = sandbox.value ? kind.value : subject.value.trim();
  if (sandbox.value && !image.value) { error.value = '请上传预期效果图片或视频。'; return; }
  const description = text.value.trim();
  if (!title) { error.value = '请填写标题。'; return; }
  if (!description) { error.value = '请描述遇到的问题。'; return; }
  if (props.authPage) {
    // Only explicit feedback fields leave the sign-in dialog. Never capture the form or an old session.
    busy.value = true;
    error.value = '';
    try {
      await emailAuthRequest('feedback', { page: props.authPage, kind: kind.value, subject: title, text: description });
      success.value = true;
      closeTimer = setTimeout(close, 1500);
    } catch (value) {
      error.value = value instanceof Error ? value.message : '反馈提交失败，请稍后重试。';
    } finally {
      busy.value = false;
    }
    return;
  }
  const current = businessClient();
  if (!current) { error.value = '请先登录。'; return; }
  if (sandbox.value && (!snapshot || snapshotOwner !== current.account.account_id)) {
    error.value = '请用原账号重新打开美化反馈。'; return;
  }
  const conversation = ['chatRoom','reader'].includes(app.route.page)
    ? app.data.sessions.find(s=>s.id===app.route.id)?.conversationId : undefined;
  const includeConversation = current.account.support_conversation_diagnostics && conversation &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(conversation);
  const body = `${description}\n\n${diagnosticText(conversation)}`.slice(0,includeConversation ? 3200 : 4000);
  busy.value = true;
  error.value = '';
  try {
    const attachments: Attachment[] = [];
    if (image.value) attachments.push(await upload(image.value, current));
    const screenshot = await feedbackSnapshot(sandbox.value);
    // A cross-origin image or an unusually complex page can make a browser
    // snapshot fail. The text report remains useful and must still be sent.
    if (screenshot) {
      try {
        const asset = await upload(screenshot, current);
        if (!attachments.some(item => item.id === asset.id)) attachments.push(asset);
      }
      catch { /* Continue with the text report and any user-selected image. */ }
    }
    if (current !== businessClient()) throw new Error('账号已切换，请重新提交。');
    const result = await productRequest('/support/tickets', 'POST', {
      subject: title.slice(0, 120),
      ...(sandbox.value ? { card_snapshot: snapshot } : {}),
      ...(includeConversation ? {conversation_id:conversation} : {}),
      text: body,
      attachments: attachments.map((asset) => asset.id),
      ...ticketContext(),
    }, uid());
    if (!result?.id) throw new Error('提交回执缺少工单号，请重试。');
    success.value = true;
    notify('反馈已提交，感谢你的说明。');
    closeTimer = setTimeout(close, 1000);
  } catch (value) {
    error.value = value instanceof Error ? value.message : '反馈提交失败，请稍后重试。';
  } finally {
    busy.value = false;
  }
}
async function openPanel(event?: MouseEvent) {
  if (open.value || (event?.detail && dragged)) return;
  open.value = true;
  success.value = false;
  await nextTick();
  panel.value?.showModal();
}
function openSandbox(role: import('../../../../packages/contracts/types').RoleCard, variablesText: string) {
  if (props.authPage || open.value) return;
  snapshotOwner = businessClient()?.account.account_id;
  snapshot = {
    version: 1, role: JSON.parse(JSON.stringify(role)), variablesText,
    width: document.querySelector<HTMLIFrameElement>('iframe[title="会话沙盒预览"]')?.clientWidth || window.innerWidth,
    dark: app.data.preferences.mode === 'dark',
  };
  sandbox.value = true;
  kind.value = '美化预期不符';
  void openPanel();
}
defineExpose({openSandbox});
onMounted(installDiagnosticListeners);
onUnmounted(() => {
  clearTimeout(closeTimer);
  removeImage();
});
</script>

<template>
  <div v-if="authPage || (app.authenticated && app.businessMode)" data-feedback-float :class="{ 'auth-feedback-float': authPage }">
    <button class="feedback-float-button" :class="{dragging:offset!=null}" type="button" aria-label="反馈与 Bug" title="反馈与 Bug"
      :style="{left:offset!=null ? offset+'px' : side==='left' ? 'max(6px, env(safe-area-inset-left))' : 'auto',
        top:position==null ? undefined : 'clamp(max(12px, env(safe-area-inset-top)), calc((100% - 44px) * '+position+'), calc(100% - 44px - var(--free-notice-clearance, 96px + env(safe-area-inset-bottom))))'}"
      @pointerdown="startDrag" @pointermove="moveDrag" @pointerup="endDrag" @lostpointercapture="endDrag"
      @touchend="!authPage && $event.preventDefault()" @click="openPanel">
      <Bug :size="20" />
    </button>
    <dialog v-if="open" ref="panel" class="feedback-float-backdrop" aria-labelledby="feedback-title" @cancel.prevent="close" @click.self="close">
      <section class="feedback-float-panel">
        <header><div><h2 id="feedback-title">反馈与 Bug</h2><p v-if="authPage">无需登录即可反馈。请勿填写密码或验证码。</p><p v-else-if="sandbox">提交时会附带当前完整角色卡（含未保存内容和提示词）、页面快照和诊断摘要，供工单排查。</p><p v-else>提交时会附带当前页面快照和诊断摘要。</p></div><button class="icon-button" type="button" aria-label="关闭反馈" :disabled="busy" @click="close"><X :size="18" /></button></header>
        <form @submit.prevent="submit">
          <div class="feedback-fields">
          <label v-if="sandbox">类型<input :value="kind" readonly /></label>
          <label v-else>类型<select v-model="kind"><option v-for="item in kinds" :key="item">{{ item }}</option></select></label>
          <label v-if="!sandbox">标题<input v-model="subject" maxlength="80" :placeholder="authPage ? '简要说明遇到的问题' : '例如：打开会话后内容为空'" required /></label>
          <label>详细描述<textarea v-model="text" maxlength="1000" rows="5" placeholder="请描述复现步骤和看到的现象" required /></label>
          <div v-if="sandbox" class="expected-label">预期效果 <span aria-hidden="true">*</span></div>
          <div v-if="!authPage" class="feedback-float-attachment">
            <input ref="fileInput" type="file" :accept="'image/png,image/jpeg,image/webp,image/gif' + (sandbox ? ',video/mp4' : '')" hidden @change="selectImage" />
            <button class="button" type="button" :disabled="busy" @click="fileInput?.click()"><ImagePlus :size="16" />{{ sandbox ? (preview ? '更换附件' : '上传图片或视频') : (preview ? '更换截图' : '添加截图') }}</button>
            <small v-if="sandbox && !preview" class="muted">图片或 MP4，最大 5 MB</small>
            <video v-if="preview && image?.type === 'video/mp4'" :src="preview" controls playsinline preload="metadata" />
            <img v-else-if="preview" :src="preview" alt="待上传截图" /><button v-if="preview" :disabled="busy" class="icon-button" type="button" :aria-label="sandbox ? '移除附件' : '移除截图'" @click="removeImage"><X :size="16" /></button>
          </div>
          </div>
          <p v-if="error" class="feedback-float-error" role="alert">{{ error }}</p>
          <p v-if="success" class="feedback-float-success" role="status">已提交</p>
          <button class="button primary feedback-float-submit" type="submit" :disabled="busy || success"><LoaderCircle v-if="busy" class="spin" :size="16" /><Send v-else :size="16" />{{ busy ? '提交中…' : '提交反馈' }}</button>
          <small v-if="sandbox" class="muted">辛苦老师了，预计一月会上美化 AI 助手 BETA 功能，欢迎老师进 QQ 群体验 QUQ～</small>
        </form>
      </section>
    </dialog>
  </div>
</template>

<style scoped>
[data-feedback-float] { position: relative; z-index: 80; }
.feedback-float-button {
  position: fixed; right: max(6px, env(safe-area-inset-right)); bottom: var(--free-notice-clearance, calc(env(safe-area-inset-bottom) + 96px));
  width: 44px; height: 44px; border: 1px solid var(--line); border-radius: 50%; display: grid; place-items: center;
  color: var(--ink); background: var(--paper); box-shadow: var(--shadow); cursor: grab;
  touch-action: none; user-select: none; -webkit-user-select: none;
}
.auth-feedback-float[data-feedback-float] { position: sticky; top: 0; height: 0; }
.auth-feedback-float .feedback-float-button { position: absolute; inset: 0 0 auto auto; cursor: pointer; touch-action: manipulation; }
.feedback-float-button.dragging { cursor: grabbing; }
.feedback-float-button:hover, .feedback-float-button:focus-visible { color: var(--accent); }
.feedback-float-backdrop {
  position: fixed; inset: 0; margin: 0; border: 0; background: transparent; color: var(--ink);
  width: 100%; max-width: none; height: var(--app-viewport-height, 100dvh); max-height: 100dvh;
  box-sizing: border-box; padding: max(12px,env(safe-area-inset-top)) max(12px,env(safe-area-inset-right))
    max(12px,env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left));
}
.feedback-float-backdrop[open] { display: grid; place-items: center; grid-template: minmax(0,1fr) / minmax(0,1fr); }
.feedback-float-backdrop::backdrop { background: rgb(0 0 0 / .44); }
.feedback-float-panel {
  display: flex; flex-direction: column; width: min(420px,100%); max-height: 100%; box-sizing: border-box;
  padding: 18px; border: 1px solid var(--line); border-radius: 12px; background: var(--paper); box-shadow: var(--shadow);
}
.feedback-float-panel header { display: flex; justify-content: space-between; gap: 16px; align-items: flex-start; margin-bottom: 16px; }
.feedback-float-panel h2 { margin: 0; font-size: var(--text-19); }
.feedback-float-panel header p { margin: 5px 0 0; color: var(--muted); font-size: var(--text-13); }
.feedback-float-panel form { min-height: 0; display: flex; flex-direction: column; gap: 12px; }
.feedback-fields { min-height: 0; overflow-y: auto; overscroll-behavior: contain; display: grid; grid-template-columns: minmax(0,1fr); gap: 12px; margin: -4px; padding: 4px; }
.feedback-float-panel form > :not(.feedback-fields) { flex: none; }
.feedback-float-panel label { display: grid; gap: 5px; font-size: var(--text-13); }
.feedback-float-panel input, .feedback-float-panel textarea, .feedback-float-panel select { width: 100%; box-sizing: border-box; font: inherit; color: var(--ink); background: var(--paper); border: 1px solid var(--line); border-radius: 6px; padding: 9px 10px; }
.feedback-float-panel textarea { resize: vertical; min-height: 110px; }
.feedback-fields :is(input,textarea,select):focus-visible { outline-offset: 0; }
.expected-label { font-size: var(--text-13); }
.expected-label span { color: var(--danger-text); }
.feedback-float-attachment video { max-width: 100%; width: 160px; max-height: 120px; }
.feedback-float-attachment { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-height: 34px; }
.feedback-float-attachment img { width: 44px; height: 44px; object-fit: cover; border-radius: 5px; border: 1px solid var(--line); }
.feedback-float-error, .feedback-float-success { margin: 0; font-size: var(--text-13); }
.feedback-float-error { color: var(--danger, #b42318); }
.feedback-float-success { color: var(--accent); }
.feedback-float-submit { justify-content: center; }
.spin { animation: feedback-spin .8s linear infinite; }
@keyframes feedback-spin { to { transform: rotate(360deg); } }
@media (max-height: 480px) {
  .feedback-float-panel { padding: 12px; }
  .feedback-float-panel header { margin-bottom: 6px; }
}
</style>
