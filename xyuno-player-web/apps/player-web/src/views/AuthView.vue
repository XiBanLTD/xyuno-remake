<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { Eye, EyeOff, Mail, LockKeyhole, ShieldCheck, Ticket, X } from '@lucide/vue';
import BackButton from '../../../../packages/web-shared/src/components/BackButton.vue';
import { app, back, navigate, connect } from '../../../../packages/web-shared/src/store';
import { emailAuthRequest } from '../../../../packages/web-shared/src/services/email-auth';
import { startGuideSession } from '../services/registration-guide';
import { authFailure, authRequestId } from '../../../../packages/web-shared/src/services/auth-diagnostics';
import { installBrowserSession, clearBrowserSession, type BrowserSession } from '../../../../packages/web-shared/src/services/browser-session';
import FeedbackFloat from '../components/FeedbackFloat.vue';
import AccountAppeal from '../components/AccountAppeal.vue';
import { ApiError } from '../../../../packages/web-shared/src/services/api';
import { playerFetch } from '../../../../packages/web-shared/src/services/player-platform';
import { appPath } from '../../../../packages/web-shared/src/paths';
import AuthBrand from '../components/AuthBrand.vue';
import AuthSplash from '../components/AuthSplash.vue';
import GuestWelcome from '../components/GuestWelcome.vue';
import { platformTheme } from '../../../../packages/web-shared/src/services/platform-theme';
import '../styles/auth.css';

type Field = 'email' | 'code' | 'password' | 'confirm' | 'friend_code';
const mode = computed(() => app.route.page);
// Authentication shares the global palette, including saved custom choices.
const authTheme = computed(() => platformTheme(app.data.preferences));
const register = computed(() => mode.value === 'register');
const forgot = computed(() => mode.value === 'forgot');
const settingPassword = computed(() => register.value || forgot.value);
const codeDigits = computed(() => forgot.value ? 6 : 4);
const resetAvailable = ref(false);
const title = computed(() => register.value ? '注册' : mode.value === 'forgot' ? '找回密码' : '登录');
const values = reactive<Record<Field, string>>({ email: '', code: '', password: '', confirm: '', friend_code: '' });
// null means ordinary registration. Even a malformed invitation must not
// silently become an editable field or submit a registration without a code.
const linkedCode = computed(() => register.value && app.route.id?.startsWith('friend-') ? app.route.id.slice(7) : null);
const friendCode = computed(() => linkedCode.value ?? values.friend_code);
const linkRejected = ref(false);
// Switching links invalidates invitation feedback, not a successful registration.
let invitationEntry = 0;
const appealAvailable = ref(false), appealKey = ref('');
const touched = reactive<Partial<Record<Field, boolean>>>({});
const revealed = reactive({ password: false, confirm: false });
const consent = ref(false), consentError = ref(false), notice = ref('');
const copiedNotice = ref('');
const availabilityError = ref('');
const submitting = ref(false), sending = ref(false), availabilityChecked = ref(false);
const emailAvailable = ref(false), registrationAvailable = ref(true), accountDebug = ref(false);
const available = computed(() => emailAvailable.value && (!register.value || registrationAvailable.value) &&
  (!forgot.value || resetAvailable.value));
const legalVersion = ref(''), clock = ref(Date.now());
const resendAt = reactive<Record<string, number>>({});
const normalizedEmail = computed(() => values.email.trim().toLowerCase());
const resendKey = computed(() => mode.value + ':' + normalizedEmail.value);
const cooldown = computed(() => Math.max(0, Math.ceil(((resendAt[resendKey.value] || 0) - clock.value) / 1000)));
let clockTimer: ReturnType<typeof setInterval> | undefined;
let disposed = false, operation = 0;
type LegalKind = '用户协议' | '隐私政策';
const legalKinds: LegalKind[] = ['用户协议', '隐私政策'];
const legalRead = reactive<Record<LegalKind, boolean>>({ 用户协议: false, 隐私政策: false });
const legalAccepted = reactive<Record<LegalKind, boolean>>({ 用户协议: false, 隐私政策: false });
const allLegalRead = computed(() => legalKinds.every(kind => legalRead[kind]));
const combinedAgreement = computed({
  get: () => legalKinds.every(kind => legalAccepted[kind]),
  set: (value: boolean) => { for (const kind of legalKinds) legalAccepted[kind] = value && allLegalRead.value; },
});
const agreementsComplete = computed(() => legalKinds.every(kind => legalRead[kind] && legalAccepted[kind]));
const form = ref<HTMLFormElement>(), noticeElement = ref<HTMLElement>();
const fields = computed(() => [
  { key: 'email' as Field, label: forgot.value ? '绑定邮箱' : '邮箱', placeholder: settingPassword.value ? '请输入 QQ 邮箱' : '请输入邮箱', icon: Mail, autocomplete: 'username', max: 254 },
  ...(forgot.value || (register.value && !accountDebug.value) ? [{ key: 'code' as Field, label: '验证码', placeholder: `${codeDigits.value} 位验证码`, icon: ShieldCheck, autocomplete: 'one-time-code', max: codeDigits.value }] : []),
  { key: 'password' as Field, label: forgot.value ? '新密码' : '密码', placeholder: settingPassword.value ? '请设置至少 8 位密码' : '请输入密码', icon: LockKeyhole, autocomplete: settingPassword.value ? 'new-password' : 'current-password', max: 128 },
  ...(settingPassword.value ? [
    { key: 'confirm' as Field, label: forgot.value ? '确认新密码' : '确认密码', placeholder: '请再次输入密码', icon: LockKeyhole, autocomplete: 'new-password', max: 128 },
  ] : []),
  ...(register.value ? [
    { key: 'friend_code' as Field, label: linkedCode.value === null ? '好友邀请码（选填）' : '好友邀请码（不可修改）', placeholder: '注册后不能补填', icon: Ticket, autocomplete: 'off', max: 12 },
  ] : []),
]);
function error(key: Field) {
  const value = key === 'friend_code' ? friendCode.value : values[key];
  if (key === 'email') {
    if (!value.trim()) return '请输入邮箱。';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) return '请输入正确的邮箱地址。';
    if (register.value && !/^[a-z0-9._-]+@qq\.com$/i.test(value.trim())) return '目前仅支持 QQ 邮箱注册。';
    if (forgot.value && !/^[a-z0-9][a-z0-9._-]{0,63}@qq\.com$/i.test(value.trim())) return '请输入绑定的 QQ 邮箱。';
  }
  if (key === 'code' && (value.length !== codeDigits.value || !/^\d+$/.test(value))) return `请输入 ${codeDigits.value} 位数字验证码。`;
  if (key === 'password' && (!value || (settingPassword.value && value.length < 8))) return settingPassword.value ? '密码至少需要 8 位。' : '请输入密码。';
  if (key === 'confirm' && (!value || value !== values.password)) return '两次输入的密码不一致。';
  if (key === 'friend_code' && (value || linkedCode.value !== null) && !/^[a-f0-9]{12}$/i.test(value))
    return linkedCode.value !== null ? '邀请链接无效，请使用普通注册。' : '好友邀请码应为 12 位，请更正或清除。';
  return '';
}
// One shared feedback location, ordered by the form rather than by event timing.
const firstInvalidField = computed(() => fields.value.find(field => touched[field.key] && error(field.key))?.key);
const agreementInvalid = computed(() => !firstInvalidField.value && consentError.value && !agreementsComplete.value);
const adultInvalid = computed(() => !firstInvalidField.value && !agreementInvalid.value && consentError.value && !consent.value);
const validationMessage = computed(() => firstInvalidField.value ? error(firstInvalidField.value)
  : agreementInvalid.value ? '请完整阅读并勾选同意《用户协议》和《隐私政策》。'
  : adultInvalid.value ? '请确认已年满 18 周岁。' : '');
const unavailableMessage = computed(() => availabilityChecked.value && !available.value
  ? availabilityError.value || (register.value && emailAvailable.value && !registrationAvailable.value
    ? '此环境仅支持已有账号登录，暂不开放注册。' : '暂时无法登录，请稍后重试。') : '');
const feedbackText = computed(() => unavailableMessage.value || validationMessage.value || notice.value);
// Editing or a new validation failure retires previous request feedback permanently.
watch([values, combinedAgreement, consent], () => { notice.value = ''; }, { flush: 'sync' });
watch(validationMessage, message => { if (message) notice.value = ''; }, { flush: 'sync' });
function inputType(key: Field) {
  if (key === 'password' || key === 'confirm') return revealed[key] ? 'text' : 'password';
  return key === 'email' ? 'email' : 'text';
}
async function showNotice(text: string) {
  notice.value = text; copiedNotice.value = '';
  await nextTick();
  if (feedbackText.value === text) noticeElement.value?.focus();
}
async function copyDiagnostic() {
  try { await navigator.clipboard.writeText(feedbackText.value); copiedNotice.value = '已复制诊断信息'; }
  catch { copiedNotice.value = '请长按或选中提示文字复制'; }
}
async function sendCode() {
  if ((!forgot.value && accountDebug.value) || sending.value || submitting.value || cooldown.value || !available.value) return;
  notice.value = '';
  touched.email = true;
  if (error('email')) { form.value?.querySelector<HTMLInputElement>('#auth-email')?.focus(); return; }
  const email = normalizedEmail.value, epoch = operation, key = resendKey.value;
  sending.value = true; notice.value = '';
  try {
    const result = await emailAuthRequest<{ retry_after: number; message: string }>(forgot.value ? 'reset-code' : 'email-code', { email });
    resendAt[key] = Date.now() + result.retry_after * 1000;
    clock.value = Date.now();
    if (!disposed && epoch === operation && email === normalizedEmail.value) await showNotice(result.message);
  } catch (error) {
    if (error instanceof ApiError && typeof error.details.retry_after === 'number')
      resendAt[key] = Date.now() + error.details.retry_after * 1000;
    if (!disposed && epoch === operation && email === normalizedEmail.value)
      await showNotice(error instanceof Error ? error.message : '发送失败，请稍后重试。');
  } finally { sending.value = false; }
}
async function submit() {
  if (submitting.value || sending.value || !available.value) return;
  notice.value = '';
  fields.value.forEach(field => { touched[field.key] = true; });
  const invalid = fields.value.find(field => error(field.key));
  consentError.value = !forgot.value && (!consent.value || !agreementsComplete.value);
  if (invalid) { await nextTick(); const input = form.value?.querySelector<HTMLInputElement>(`#auth-${invalid.key}`); input?.focus({ preventScroll: true }); input?.scrollIntoView({ block: 'center' }); return; }
  if (forgot.value) {
    const epoch = ++operation;
    submitting.value = true;
    try {
      await emailAuthRequest('reset-password', { email: normalizedEmail.value, code: values.code, password: values.password });
      if (disposed || epoch !== operation) return;
      navigate('login');
      await nextTick();
      if (!disposed && mode.value === 'login') await showNotice('密码已重置，请使用新密码登录。');
    } catch (error) {
      if (!disposed && epoch === operation) await showNotice(error instanceof Error ? error.message : '密码重置失败，请重试。');
    } finally { submitting.value = false; }
    return;
  }
  if (!agreementsComplete.value) {
    const kind = legalKinds.find(kind => !legalRead[kind]);
    form.value?.querySelector<HTMLElement>(kind ? `[data-legal="${kind}"]` : '#auth-agreement')?.focus();
    return;
  }
  if (!consent.value) { form.value?.querySelector<HTMLInputElement>('#auth-consent')?.focus(); return; }
  const epoch = ++operation, creating = register.value;
  const submittedEntry = invitationEntry;
  const action = creating ? 'register' : 'login', requestId = authRequestId();
  submitting.value = true; notice.value = ''; appealAvailable.value = false;
  let authenticated = false;
  try {
    const result = await emailAuthRequest<BrowserSession>(action, {
      email: normalizedEmail.value, password: values.password,
      ...(creating ? { ...(accountDebug.value ? {} : { code: values.code }), ...(friendCode.value ? { friend_code: friendCode.value } : {}),
        consent: { terms: true, privacy: true, adult: true, version: legalVersion.value } } : {}),
    }, requestId);
    authenticated = true;
    if (disposed || epoch !== operation) return;
    if (creating && linkedCode.value !== null) leaveInvitation();
    await connect(result, true);
    startGuideSession(result.account_id);
    if (disposed || epoch !== operation) return;
    values.password = ''; values.confirm = ''; values.code = '';
    navigate('discover');
  } catch (caught) {
    if (creating && !authenticated && submittedEntry !== invitationEntry && caught instanceof ApiError &&
        ['invalid_friend_code', 'invite_closed', 'invalid_inviter', 'invite_registration_only',
          'invite_unavailable', 'contact_unavailable'].includes(caught.code)) return;
    const error = authenticated ? authFailure(action, 'initialize', requestId, caught instanceof ApiError
      ? caught : new ApiError('login_initialization_failed', caught instanceof Error ? caught.message : '登录后的页面初始化未完成，请重试。')) : caught;
    if (!disposed && epoch === operation) appealAvailable.value = error instanceof ApiError && error.details.appeal_available === true;
    if (!disposed && epoch === operation && !authenticated && linkedCode.value !== null && error instanceof ApiError &&
        ['invite_closed', 'invalid_friend_code'].includes(error.code)) {
      linkRejected.value = true;
      const reason = error.code === 'invite_closed' ? '邀请活动未开放' : '邀请链接无效';
      await showNotice(`${reason}，可转到普通注册，不填好友码继续。注册后不能补填。\n诊断码：${error.details.diagnostic_code}；请求号：${requestId}`);
      return;
    }
    if (!disposed && epoch === operation) await showNotice((authenticated && creating ? '账号已创建，请稍后使用邮箱登录。' : '') +
      (error instanceof Error ? error.message : '操作失败，请重试。'));
  } finally { submitting.value = false; }
}
async function openAppeal() {
  if (submitting.value) return;
  submitting.value = true;
  const epoch = operation;
  try {
    const session = await emailAuthRequest<BrowserSession>('appeal', { email: normalizedEmail.value, password: values.password });
    if (!disposed && epoch === operation) { appealKey.value = installBrowserSession(session); values.password = ''; }
  } catch (e) { if (!disposed && epoch === operation) await showNotice((e as Error).message); }
  finally { submitting.value = false; }
}
async function closeAppeal() {
  if (!appealKey.value) return;
  const key = appealKey.value;
  appealKey.value = ''; appealAvailable.value = false;
  try { await emailAuthRequest('logout', {}); } catch { /* Restricted cookie expires in 30 minutes. */ }
  clearBrowserSession(key);
}
// Keep the link across refresh until registration succeeds or the player
// explicitly exits an unavailable invitation. Never copy it to the manual field.
function leaveInvitation() {
  app.route.id = undefined;
  history.replaceState(history.state, '', '#register');
}
watch(linkedCode, () => {
  invitationEntry++;
  values.friend_code = '';
  linkRejected.value = false;
  notice.value = '';
  delete touched.friend_code;
});
watch(mode, () => {
  operation++;
  void closeAppeal();
  closeLegal();
  void nextTick(syncDialog);
  notice.value = ''; consentError.value = false;
  values.friend_code = '';
  values.password = ''; values.confirm = ''; values.code = '';
  revealed.password = false; revealed.confirm = false;
  for (const key of Object.keys(touched) as Field[]) delete touched[key];
});

type LegalDocument = { id: string; title: string; blocks: { text: string }[] };
const authDialog = ref<HTMLDialogElement>(), legalPanel = ref<HTMLElement>(), legalHeading = ref<HTMLElement>();
const readingLegal = ref(false), legalReachedEnd = ref(false);
const legalTitle = ref(''), legalBlocks = ref<{ text: string }[]>([]);
const legalKind = ref<LegalKind>('用户协议');
const legalBusy = ref(false), legalError = ref('');
let legalRequest: AbortController | undefined;
let legalTrigger: HTMLElement | null = null;
let oldOverflow: string | undefined;
let resizeObserver: ResizeObserver | undefined;
function syncDialog() {
  if (mode.value === 'splash') { authDialog.value?.close(); unlockBody(); return; }
  if (oldOverflow === undefined) oldOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  if (authDialog.value && !authDialog.value.open) authDialog.value.showModal();
}
function unlockBody() {
  if (oldOverflow !== undefined) { document.body.style.overflow = oldOverflow; oldOverflow = undefined; }
}
function dismiss() { if (readingLegal.value) closeLegal(); else back(); }
function nextLegalPage() {
  const el = legalPanel.value;
  if (!el || legalBusy.value || legalError.value) return;
  el.scrollTop += Math.max(1, el.clientHeight - 32);
  checkReadEnd();
}
function checkReadEnd() {
  const el = legalPanel.value;
  if (readingLegal.value && !legalBusy.value && !legalError.value && legalBlocks.value.length && el && el.clientHeight > 0 &&
      el.scrollTop + el.clientHeight >= el.scrollHeight - 2) legalReachedEnd.value = true;
}
async function openLegal(kind: LegalKind) {
  if (!readingLegal.value) legalTrigger = document.activeElement as HTMLElement;
  readingLegal.value = true;
  legalRead[kind] = false; legalAccepted[kind] = false; legalReachedEnd.value = false;
  legalKind.value = kind; legalTitle.value = kind; legalBlocks.value = []; legalError.value = ''; legalBusy.value = true;
  await nextTick();
  if (authDialog.value) authDialog.value.scrollTop = 0;
  legalHeading.value?.focus({ preventScroll: true });
  legalRequest?.abort();
  const controller = new AbortController(); legalRequest = controller;
  const timeout = window.setTimeout(() => controller.abort(), 10000);
  try {
    const response = await playerFetch(appPath('/app2-api/legal'), { signal: controller.signal });
    if (!response.ok) throw new Error('unavailable');
    const data = await response.json();
    const documents: LegalDocument[] = Array.isArray(data.documents) ? data.documents : [];
    // The live service names terms “内测协议”; resolve its stable ID first.
    const doc = documents.find(item => item.id === (kind === '隐私政策' ? 'privacy' : 'terms'))
      || documents.find(item => kind === '隐私政策' ? /隐私/.test(item.title) : /用户|服务|使用|内测/.test(item.title));
    if (!doc?.blocks?.length) throw new Error('unavailable');
    if (typeof data.version !== 'string' || !data.version) throw new Error('unavailable');
    if (legalRequest === controller && readingLegal.value) {
      if (legalVersion.value && legalVersion.value !== data.version)
        for (const kind of legalKinds) { legalRead[kind] = false; legalAccepted[kind] = false; }
      legalVersion.value = data.version;
      legalTitle.value = doc.title;
      legalBlocks.value = doc.blocks;
    }
  } catch {
    if (legalRequest === controller && readingLegal.value) legalError.value = '协议暂时无法加载，请稍后重试。';
  } finally {
    clearTimeout(timeout);
    if (legalRequest === controller) {
      legalBusy.value = false;
      await nextTick();
      if (legalPanel.value) legalPanel.value.scrollTop = 0;
      checkReadEnd();
    }
  }
}
function closeLegal() {
  if (!readingLegal.value) return;
  legalRequest?.abort(); readingLegal.value = false;
  void nextTick(() => legalTrigger?.isConnected && legalTrigger.focus());
}
function confirmReading() {
  if (!legalReachedEnd.value || legalBusy.value || legalError.value) return;
  legalRead[legalKind.value] = true;
  closeLegal();
}
onMounted(() => {
  syncDialog();
  clockTimer = setInterval(() => { clock.value = Date.now(); }, 1000);
  const loadCapabilities = async () => {
    let last: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try { return await emailAuthRequest<{ email: boolean; registration?: boolean; account_debug?: boolean; password_reset?: boolean }>('capabilities'); }
      catch (error) {
        last = error;
        const status = error instanceof ApiError ? error.status : 0;
        if (attempt === 1 || (status >= 400 && status < 500)) throw error;
        await new Promise(resolve => setTimeout(resolve, 350));
      }
    }
    throw last;
  };
  void loadCapabilities().then(result => {
    if (!disposed) {
      emailAvailable.value = result.email;
      registrationAvailable.value = result.registration !== false;
      accountDebug.value = result.account_debug === true;
      resetAvailable.value = result.email && result.password_reset === true;
      availabilityError.value = '';
    }
  }).catch(error => {
    if (!disposed) availabilityError.value = error instanceof Error ? error.message : '暂时无法登录，请稍后重试。';
  }).finally(() => { if (!disposed) availabilityChecked.value = true; });
  resizeObserver = new ResizeObserver(checkReadEnd);
  if (legalPanel.value) resizeObserver.observe(legalPanel.value);
});
watch(legalPanel, el => { resizeObserver?.disconnect(); if (el) resizeObserver?.observe(el); });
onBeforeUnmount(() => {
  disposed = true; operation++; clearInterval(clockTimer); void closeAppeal();
  legalRequest?.abort(); resizeObserver?.disconnect(); authDialog.value?.close(); unlockBody();
});
</script>
<template>
  <AuthSplash v-if="mode === 'splash'" />
  <section v-else class="auth-page auth-modal-page" :style="authTheme">
    <div inert class="auth-underlay"><GuestWelcome :actions="false" /></div>
    <dialog ref="authDialog" class="auth-dialog" :aria-labelledby="readingLegal ? 'auth-legal-title' : 'auth-page-title'" @cancel.prevent="dismiss">
    <div v-show="!readingLegal" class="auth-form-view">
    <FeedbackFloat v-if="(mode === 'login' || mode === 'register') && !appealKey" :key="mode" :auth-page="mode" />
    <header class="auth-header">
      <BackButton class="auth-icon" aria-label="返回上一页" @click="back()" />
      <h1 id="auth-page-title">{{ title }}</h1>
    </header>
    <div class="auth-content">
      <div class="auth-intro">
        <AuthBrand sizes="46.08px" />
        <span class="eyebrow page-ornament" lang="en" aria-hidden="true">{{ mode === 'register' ? 'A NEW CHAPTER' : 'WELCOME HOME' }}</span>
      </div>
      <template v-if="forgot && !resetAvailable">
        <p role="status">{{ availabilityChecked ? availabilityError || '暂时无法找回密码。' : '正在连接…' }}</p>
        <button class="button primary" @click="navigate('login')">返回登录</button>
      </template>
      <form v-else-if="!appealKey" ref="form" class="auth-form" novalidate @submit.prevent="submit">
        <div v-for="field in fields" :key="field.key" class="auth-field">
          <label :for="`auth-${field.key}`">{{ field.label }}</label>
          <div class="auth-field-row">
            <div class="auth-input-wrap">
              <component :is="field.icon" :size="17" :stroke-width="1.6" aria-hidden="true" />
              <input v-if="field.key === 'friend_code' && linkedCode !== null" id="auth-friend_code" name="friend_code"
                type="text" :value="linkedCode" readonly autocomplete="off" :aria-invalid="!!error('friend_code')" />
              <input v-else :id="`auth-${field.key}`" v-model="values[field.key]" :name="field.key" :type="inputType(field.key)"
                :placeholder="field.placeholder" :autocomplete="field.autocomplete" :maxlength="field.max" :disabled="submitting"
                :inputmode="field.key === 'code' ? 'numeric' : field.key === 'email' ? 'email' : 'text'"
                :required="field.key !== 'friend_code'" autocapitalize="off" :spellcheck="false"
                :aria-invalid="firstInvalidField === field.key"
                :aria-describedby="firstInvalidField === field.key ? 'auth-feedback' : undefined"
                @input="touched[field.key] = true" @blur="touched[field.key] = true" />
              <button v-if="field.key === 'password' || field.key === 'confirm'" type="button" class="auth-icon"
                :aria-label="`${revealed[field.key] ? '隐藏' : '显示'}${field.label}`" :aria-pressed="revealed[field.key]"
                @click="revealed[field.key] = !revealed[field.key]">
                <component :is="revealed[field.key] ? EyeOff : Eye" :size="17" :stroke-width="1.6" />
              </button>
            </div>
            <button v-if="field.key === 'code'" class="auth-code" type="button" :disabled="!available || sending || submitting || cooldown > 0" @click="sendCode">{{ sending ? '发送中…' : cooldown ? `${cooldown} 秒后重发` : '发送验证码' }}</button>
          </div>
          <small v-if="field.key === 'email' && register && accountDebug">测试环境免验证码，不会发送邮件。</small>
          <small v-if="field.key === 'friend_code'">注册后不能补填或更换好友码。
            <template v-if="linkedCode !== null">
              <span v-if="error('friend_code')">邀请链接无效。</span>
              <button v-if="linkRejected || error('friend_code')" type="button" class="quiet" :disabled="submitting" @click="leaveInvitation">转到普通注册</button>
            </template>
            <button v-else-if="values.friend_code" type="button" class="quiet" :disabled="submitting" @click="values.friend_code = ''">清除好友码</button>
          </small>
        </div>
        <button v-if="mode === 'login' && resetAvailable" type="button" class="auth-link auth-forgot" :disabled="submitting" @click="navigate('forgot')">忘记密码？</button>
        <div v-if="!forgot" class="auth-agreements">
          <div class="auth-agreement-row">
            <input id="auth-agreement" v-model="combinedAgreement" type="checkbox" :disabled="!allLegalRead" aria-label="同意用户协议和隐私政策" :aria-invalid="agreementInvalid" :aria-describedby="agreementInvalid ? 'auth-feedback' : undefined" />
            <div class="auth-agreement-copy">
              <label for="auth-agreement">{{ allLegalRead ? '阅读并同意' : '阅读后勾选' }}</label>
              <span class="auth-legal-links"><button type="button" class="auth-link" data-legal="用户协议" @click="openLegal('用户协议')">《用户协议》</button><span>和</span><button type="button" class="auth-link" data-legal="隐私政策" @click="openLegal('隐私政策')">《隐私政策》</button></span>
            </div>
          </div>
        <div class="auth-consent">
          <input id="auth-consent" v-model="consent" type="checkbox" :aria-invalid="adultInvalid" :aria-describedby="adultInvalid ? 'auth-feedback' : undefined" />
          <div>
            <label for="auth-consent">我已年满 18 周岁。</label>
          </div>
        </div>
        </div>
        <button v-if="appealAvailable" type="button" class="button" :disabled="submitting" @click="openAppeal">通过客服工单申诉</button>
        <p v-if="feedbackText" id="auth-feedback" ref="noticeElement" class="status-banner auth-feedback" :class="{ 'auth-error': !!validationMessage || !!unavailableMessage }" role="status" aria-live="polite" aria-atomic="true" tabindex="-1">{{ feedbackText }}</p>
        <button v-if="feedbackText.includes('诊断码：0x')" type="button" class="auth-link" @click="copyDiagnostic">{{ copiedNotice || '复制诊断信息' }}</button>
        <button class="button primary" type="submit" :disabled="!available || submitting || sending" :aria-busy="submitting">{{ submitting ? '处理中…' : forgot ? '重置密码' : register ? '注册' : '登录' }}</button>
        <button v-if="forgot" class="auth-link" type="button" :disabled="submitting" @click="navigate('login')">返回登录</button>
        <p v-else class="auth-switch">{{ register ? '已有账户？' : '还没有账户？' }}<button type="button" class="auth-link" @click="navigate(register ? 'login' : 'register')">{{ register ? '立即登录' : '立即注册' }}</button></p>
      </form>
      <template v-if="appealKey"><AccountAppeal :credential="appealKey" /><button class="button quiet" @click="closeAppeal">返回登录</button></template>
    </div>
    </div>
      <div v-if="readingLegal" class="auth-legal-body">
        <header><h2 id="auth-legal-title" ref="legalHeading" tabindex="-1">{{ legalTitle }}</h2><button class="auth-icon" aria-label="关闭协议" @click="closeLegal"><X :size="21" :stroke-width="1.6" /></button></header>
        <div ref="legalPanel" class="auth-legal-text" tabindex="0" aria-label="协议正文，滚动到底部后可确认已读" @scroll="checkReadEnd">
          <p v-if="legalBusy" role="status">正在读取协议…</p>
          <p v-if="legalError" role="alert">{{ legalError }}</p>
          <p v-for="(block, index) in legalBlocks" :key="index">{{ block.text }}</p>
        </div>
        <button v-if="legalError" class="auth-link" @click="openLegal(legalKind)">重新加载协议</button>
        <p class="auth-reading-status" role="status">{{ legalReachedEnd ? '已到达正文末尾，确认后请在表单中勾选同意。' : '请滑动或点击“下一页”读到末尾。' }}</p>
        <div class="auth-legal-actions">
          <button v-if="!legalBusy && !legalError" :disabled="legalReachedEnd" type="button" class="auth-link" @click="nextLegalPage">下一页</button>
          <button class="button primary" :disabled="!legalReachedEnd || legalBusy || !!legalError" @click="confirmReading">已读完，返回</button>
        </div>
      </div>
    </dialog>
  </section>
</template>
