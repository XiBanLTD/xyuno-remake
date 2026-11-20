<script setup lang="ts">
import { VoiceStream } from '../services/voice-stream';
import InnerOsSupplement from './InnerOsSupplement.vue';
import { parseInnerOs } from '../../shared/inner-os.mjs';
import {
  computed,
  inject,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue';
import {
  app,
  sessionFor,
  sendMessage,
  report,
  notify,
  notifyMemoryDiscard,
  persist,
  rollback,
  generateCandidates,
  selectCandidate,
  navigate,
  cancelGeneration,
  askAssistant,
  recoverSession,
  uid,
  businessClient,
  ensureSessionMemories,
} from '../store';
import { TASK_BUSY_GRACE_MS, type Message } from '../types';
import { media, prepareSound } from '../media';
import Icon from './Icon.vue';
import Prose from './Prose.vue';
import ConversationComposerBar from './ConversationComposerBar.vue';
import ConversationMessages from './ConversationMessages.vue';
import ThinkingIndicator from './ThinkingIndicator.vue';
import ConversationAuthorNote from './ConversationAuthorNote.vue';
import ConversationUpdateNotice from './ConversationUpdateNotice.vue';
import ConversationBackground from './ConversationBackground.vue';
import { plainProse } from '../../shared/semantic-prose.mjs';
import { useXyunoAnchors } from '../services/xyuno-context';
const anchor = useXyunoAnchors();
import { productRequest } from '../services/product';
import { dialogueTexts } from '../services/message-interaction';
import { protagonistVoiceEnabled } from '../services/authoring-features';
import { stripInnerOs } from '../../shared/inner-os.mjs';
import { readInnerOsOpen, writeInnerOsOpen } from '../services/inner-os-ui';
import { startSessionRecovery } from '../services/session-recovery';
import '../styles/conversation-composer.css';
import { conversationAppearanceKey } from '../services/conversation-appearance';
const conversationAppearance = inject(conversationAppearanceKey, undefined);
const props = withDefaults(
  defineProps<{ sessionId: string; embedded?: boolean; visible?: boolean; backgroundInParent?: boolean; entry?: 'top' | 'latest' }>(),
  { embedded: false, visible: true },
);
const session = computed(() => sessionFor(props.sessionId));
watch(() => [session.value?.memoryNoticeId, session.value?.compressionNoticeId, props.sessionId, props.visible, app.key, app.connecting], () => {
  if (props.visible && session.value) notifyMemoryDiscard(session.value);
}, { immediate: true });
const recoveryIssue = ref('');
const historyLoading = ref(false), historyIssue = ref('');
const openingForEntry = ref<Message>();
const floatingDock = ref<HTMLElement>();
const floatingDockHeight = ref(0);
watch(floatingDock, (el, _, cleanup) => {
  if (!el || props.embedded) return;
  const observer = new ResizeObserver(() => { floatingDockHeight.value = el.offsetHeight + 14; });
  observer.observe(el); cleanup(() => observer.disconnect());
});
let historyEpoch = 0;
async function loadHistory(older = false, signal?: AbortSignal) {
  const s = session.value, client = businessClient(), key = app.key;
  if (!s || !client || historyLoading.value) return;
  const epoch = ++historyEpoch;
  historyLoading.value = true;
  historyIssue.value = '';
  const container = history.value, height = container?.scrollHeight || 0, top = container?.scrollTop || 0;
  if (older) readHistory();
  try {
    if (older) await client.loadOlder(s, signal);
    else {
      if (!s.historyLoaded) await client.refresh(s, signal);
      // Fetch one opening instead of draining every older page on entry.
      if (!props.embedded && props.entry !== 'latest' && s.historyBefore) {
        const opening = await client.openingMessage(s, signal);
        if (!signal?.aborted && s === session.value && key === app.key) openingForEntry.value = opening;
      }
    }
    await nextTick();
    if (older && container && key === app.key && s === session.value)
      container.scrollTop = top + container.scrollHeight - height;
  } catch (error) {
    if (!signal?.aborted && key === app.key && s === session.value)
      historyIssue.value = (error as Error).message || '对话记录暂未加载，请重试。';
  } finally { if (epoch === historyEpoch) historyLoading.value = false; }
}
watch([
  session, () => app.key,
  () => !!(app.authenticated && app.businessMode && !app.connecting && props.visible &&
    (session.value?.pending || session.value?.pendingRequestId) &&
    !(app.busy && app.currentSessionId === props.sessionId)),
], ([s, key, enabled], _, cleanup) => {
  recoveryIssue.value = '';
  if (!s || !enabled) return;
  cleanup(startSessionRecovery(key, () => s.pendingRequestId || s.lastTask?.request_id,
    async signal => {
      await recoverSession(s, signal);
      if (!signal.aborted) recoveryIssue.value = '';
      return !!(s.pending || s.pendingRequestId);
    }, error => {
      s.status = 'uncertain';
      const status = Number((error as { status?: number })?.status);
      recoveryIssue.value = [401, 403, 404].includes(status)
        ? '暂时无法确认任务，请检查登录状态后查询结果。'
        : '连接暂时中断，正在自动恢复；请勿重复发送。';
    }));
}, { immediate: true });
const reading = ref(false),
  readingStatus = ref(''),
  spokenUrl = ref('');
const spokenAudio = ref<HTMLAudioElement>();
const spokenMessageId = ref(''), spokenIndex = ref(-1), spokenPlaying = ref(false);
let speechEpoch = 0, disposed = false;
let speechStream: VoiceStream | undefined;
async function readSentence(message: Message, index: number) {
  const s = session.value,
    key = app.key;
  const voiceConfigurationId = s?.roleSnapshot?.voiceConfigurationId?.trim();
  if (!protagonistVoiceEnabled || !s || !app.businessMode || !voiceConfigurationId || message.role !== 'assistant' || app.busy) return;
  if (reading.value && spokenMessageId.value === message.id && spokenIndex.value === index) {
    speechEpoch++; speechStream?.close(); speechStream = undefined; reading.value = false;
    spokenPlaying.value = false; readingStatus.value = ''; return;
  }
  const text = dialogueTexts(stripInnerOs(message.text), s.roleSnapshot?.characterName || s.roleSnapshot?.name || '', true, true, !!s.chatOptions?.enabled)[index];
  if (!text || !Number.isInteger(index)) return;
  if (spokenMessageId.value === message.id && spokenIndex.value === index && spokenPlaying.value) {
    speechStream?.close(); speechStream = undefined; spokenAudio.value?.pause(); spokenPlaying.value = false; return;
  }
  if (spokenMessageId.value === message.id && spokenIndex.value === index && spokenUrl.value) {
    try { await spokenAudio.value?.play(); }
    catch { readingStatus.value = '浏览器阻止了播放，请点击下方播放按钮。'; }
    return;
  }
  spokenAudio.value?.pause(); spokenPlaying.value = false;
  if (spokenUrl.value) URL.revokeObjectURL(spokenUrl.value);
  spokenUrl.value = '';
  spokenMessageId.value = message.id; spokenIndex.value = index;
  const epoch = ++speechEpoch;
  const valid = () => !disposed && epoch === speechEpoch && key === app.key && s.id === session.value?.id && voiceConfigurationId === session.value?.roleSnapshot?.voiceConfigurationId?.trim();
  reading.value = true;
  readingStatus.value = '';
  speechStream?.close();
  const stream = speechStream = new VoiceStream(playing => { if(valid()) { spokenPlaying.value = playing; if(playing) readingStatus.value = ''; } });
  try {
    await stream.prepare();
    stream.setMuted(!!conversationAppearance?.value?.muted);
    const list = await productRequest('/voices');
    if (!valid()) return;
    const voice =
      list.items.find(
        (v: any) => (v.configuration_id === voiceConfigurationId || v.configuration_aliases?.includes(voiceConfigurationId)) && v.available,
      );
    if (!voice) throw new Error('该角色所选音色暂不可用，请在复杂创建中重新选择。');
    const job = await stream.start('/voices/tts', {
      voice_id: voice.id,
      text,
    });
    if (!valid()) return;
    const audioUrl = await stream.play(job.id);
    if (!valid()) { URL.revokeObjectURL(audioUrl); return; }
    if (spokenUrl.value) URL.revokeObjectURL(spokenUrl.value);
    spokenUrl.value = audioUrl;
    readingStatus.value = '';

  } catch (e) {
    if (valid()) {
      readingStatus.value = e instanceof DOMException && e.name === 'NotAllowedError' ? '浏览器阻止了播放，请点击下方播放按钮。' : (e as Error).message;
    }
  } finally {
    if (valid()) reading.value = false;
  }
}
watch(
  () => [props.sessionId, app.key, session.value?.roleSnapshot?.voiceConfigurationId],
  () => {
    speechEpoch++;
    speechStream?.close(); speechStream = undefined;
    spokenAudio.value?.pause();
    if (spokenUrl.value) URL.revokeObjectURL(spokenUrl.value);
    spokenUrl.value = '';
    reading.value = false;
    readingStatus.value = '';
    spokenMessageId.value = ''; spokenIndex.value = -1; spokenPlaying.value = false;
  },
);
// Preparation is independent of text chat and never changes the selected voice.
watch(
  () => [props.sessionId, app.key, session.value?.roleSnapshot?.voiceConfigurationId],
  async (_value, _old, onCleanup) => {
    const configuration = session.value?.roleSnapshot?.voiceConfigurationId?.trim();
    if (!protagonistVoiceEnabled || !app.businessMode || !app.key || !configuration) return;
    let stale = false;
    onCleanup(() => { stale = true; });
    try {
      const list = await productRequest('/voices');
      if (stale) return;
      const voice = list.items.find((item: any) => (item.configuration_id === configuration || item.configuration_aliases?.includes(configuration)) && item.available);
      if (voice) await productRequest(`/voices/${encodeURIComponent(voice.id)}/prepare`, 'POST', {});
    } catch { /* Playback retries preparation and presents any actionable error. */ }
  },
  { immediate: true },
);
watch(() => conversationAppearance?.value?.muted, muted => speechStream?.setMuted(!!muted));
let lastRead = '';
const pageVisible = ref(document.visibilityState !== 'hidden');
const updatePageVisibility = () => {
  pageVisible.value = document.visibilityState !== 'hidden';
};
onMounted(() =>
  document.addEventListener('visibilitychange', updatePageVisibility),
);
onBeforeUnmount(() =>
  document.removeEventListener('visibilitychange', updatePageVisibility),
);
watch(
  () => [
    session.value?.messages.at(-1)?.id,
    props.sessionId,
    app.key,
    props.visible,
    pageVisible.value,
  ],
  () => {
    const s = session.value,
      key = app.key,
      last = s?.messages.at(-1);
    if (
      !app.businessMode ||
      !props.visible ||
      !pageVisible.value ||
      !s?.conversationId ||
      !last ||
      lastRead === key + last.id
    )
      return;
    void productRequest(
      '/conversations/' + s.conversationId + '/read',
      'POST',
      { message_id: last.id },
    )
      .then(() => {
        if (key === app.key) {
          lastRead = key + last.id;
          if (s.messages.at(-1)?.id === last.id) s.unread = false;
        }
      })
      .catch(() => {});
  },
  { flush: 'post', immediate: true },
);
onBeforeUnmount(() => {
  disposed = true; speechStream?.close(); speechStream = undefined; speechEpoch++;
  spokenAudio.value?.pause();
  if (spokenUrl.value) URL.revokeObjectURL(spokenUrl.value);
});
const roleDisplay = computed(() => session.value?.roleSnapshot);
const compactHistoryOpen = ref(false);
const openingGap = computed(() => !!openingForEntry.value && !!session.value?.historyBefore && !session.value.messages.some(m => m.id === openingForEntry.value!.id));
const compactMessages = computed(() => {
  const messages = session.value?.messages || [];
  if (!props.embedded) return openingGap.value ? [openingForEntry.value!, ...messages] : messages;
  if (compactHistoryOpen.value) return messages;
  const userIndexes = messages.map((message, index) => message.role === 'user' ? index : -1).filter(index => index >= 0);
  if (userIndexes.length <= 3) return messages;
  const start = Math.max(0, userIndexes.at(-3) || 0);
  return messages.slice(start);
});
const compactHiddenCount = computed(() => (session.value?.messages.length || 0) - compactMessages.value.length);
const innerOsAccount = () => String(businessClient()?.account?.account_id || '');
const innerOsOpen = ref<Set<string>>(new Set());
function restoreInnerOsOpen() {
  innerOsOpen.value = readInnerOsOpen(app.key, props.sessionId, innerOsAccount());
}
const innerOsPending = ref<Set<string>>(new Set());
// Only a completed reply after a player turn can be generated from the dock.
const innerOsTarget = computed(() => {
  const messages = session.value?.messages || [], last = messages.at(-1);
  if (!roleDisplay.value || roleDisplay.value.innerOs === false || !last || last.role !== 'assistant' || last.seq === 1) return;
  if (!messages.some(m => m.role === 'user' || (m.role === 'assistant' && (m.seq || 0) > 1))) return;
  // Once generated, the reply's dot owns reading; the dock only starts generation.
  if (last.innerOs || last.stateSnapshot?.inner_os || parseInnerOs(last.text, true).innerOs) return;
  return last;
});
async function toggleInnerOs(messageId: string) {
  const s = session.value, client = businessClient(), owner = app.key;
  const message = s?.messages.find(m => m.id === messageId);
  if (!s || !message || innerOsPending.value.has(messageId)) return;
  const originalText = message.text;
  const legacyOs = parseInnerOs(originalText, true).innerOs;
  if (!message.innerOs && !message.stateSnapshot?.inner_os && !legacyOs) {
    if (app.busy || active.value || s.pending || s.pendingRequestId) return;
    if (!client) { notify('请连接服务后生成内心OS。'); return; }
    innerOsPending.value = new Set([...innerOsPending.value, messageId]);
    try {
      const result = await client.requestInnerOs(s, messageId);
      if (owner !== app.key || client !== businessClient() || s !== session.value) return;
      const current = s.messages.find(m => m.id === messageId);
      if (!current || current.text !== originalText) return;
      current.innerOs = String(result.inner_os || '');
      current.stateSnapshot = { ...current.stateSnapshot, inner_os: current.innerOs };
      if (!current.innerOs) { notify('本轮没有需要补充的内心OS。'); return; }
      // Generation makes the reply's dot available; reading is a separate click.
      innerOsOpen.value = new Set([...innerOsOpen.value].filter(id => id !== messageId));
      writeInnerOsOpen(app.key, props.sessionId, innerOsAccount(), innerOsOpen.value);
      return;
    } catch (error) {
      if (owner === app.key && client === businessClient() && s === session.value) report(error);
      return;
    } finally {
      const pending = new Set(innerOsPending.value); pending.delete(messageId); innerOsPending.value = pending;
    }
  }
  readHistory();
  const next = new Set(innerOsOpen.value);
  if (next.has(messageId)) next.delete(messageId);
  else next.add(messageId);
  innerOsOpen.value = next;
  writeInnerOsOpen(app.key, props.sessionId, innerOsAccount(), next);
}
watch(() => [props.sessionId, app.key], () => { compactHistoryOpen.value = false; restoreInnerOsOpen(); }, { immediate: true });
const semanticReplies = computed(
  () => roleDisplay.value?.presentation?.version === 2,
);
const draft = computed({
  get: () => app.drafts[props.sessionId] || '',
  set: (v) => (app.drafts[props.sessionId] = v),
});
const composerInput = ref<HTMLTextAreaElement>(),
  inspirationSheet = ref<HTMLElement>(),
  inspirationButton = ref<HTMLButtonElement>(),
  inspirationOpen = ref(false),
  inspirationLoading = ref(false),
  inspirationError = ref(''),
  inspirationEdit = ref<number | null>(null),
  inspirationText = ref('');
const composerBar = ref<InstanceType<typeof ConversationComposerBar>>();
watch(composerBar, value => { composerInput.value = value?.composerInput; inspirationButton.value = value?.inspirationButton; }, { flush: 'post' });
let inspirationEpoch = 0, polishEpoch = 0;
const active = computed(
    () =>
      ((app.busy && app.currentSessionId === props.sessionId) ||
        !!session.value?.pending ||
        !!session.value?.pendingRequestId) &&
      !media.recording &&
      !media.preparing &&
      !inspirationLoading.value &&
      !polishing.value,
  ),
  history = ref<HTMLElement>(),
  entries = ref<HTMLElement>(),
  stick = ref(true),
  unseenReply = ref(false),
  menu = ref<Message>(),
  mode = ref(''),
  rewrite = ref(''),
  quick = ref(false),
  toolsOpen = ref(false),
  commandsOpen = ref(false),
  sharing = ref(false),
  polishing = ref(false);
const canResay = computed(
  () =>
    !session.value?.pending &&
    menu.value?.role === 'assistant' &&
    session.value?.messages.at(-1)?.id === menu.value.id,
);
const clock = ref(Date.now());
let waitingTicker: ReturnType<typeof setInterval> | undefined;
const waitingAge = computed(() => {
  if (!active.value) return 0;
  const started = session.value?.pendingStartedAt;
  if (!started)
    return session.value?.pendingNotice === '正忙' ? TASK_BUSY_GRACE_MS : 0;
  return Math.max(0, clock.value - started);
});
const waitingLabel = computed(() => {
  if (session.value?.pendingNotice === '超时') return '超时';
  if (waitingAge.value >= TASK_BUSY_GRACE_MS) return '正忙';
  return '···';
});
const recoveryLabel = computed(() =>
  recoveryIssue.value || (session.value?.pendingNotice === '超时'
    ? '等待较久，正在自动查询原任务的结果。'
    : '正在恢复上次请求，确认结果后会自动显示。'),
);
const templates = [
  '（继续）',
  '推进剧情',
  '描写周围环境',
  '我想了想，',
  '（轻声说）',
  '先观察一下',
  '放慢一些节奏',
  '询问对方的想法',
  '解释刚才的误会',
  '换一个话题',
  '回顾目前的线索',
  '（OOC：）',
];
const emojis = [
  '😊',
  '🥰',
  '😂',
  '🥹',
  '🤔',
  '😮',
  '🙌',
  '❤️',
  '✨',
  '🌙',
  '🍵',
  '👋',
  '😎', '😭', '😴', '😳', '👍', '🎉',
];
async function inspire() {
  const s = session.value,
    key = app.key;
  if (
    !s ||
    app.busy ||
    s.pending ||
    s.pendingRequestId ||
    inspirationLoading.value
  )
    return;
  if (!app.authenticated) {
    app.authOpen = true;
    return;
  }
  const attempt = ++inspirationEpoch;
  const restorePanelFocus = inspirationSheet.value?.contains(
    document.activeElement,
  );
  const current = () =>
    attempt === inspirationEpoch &&
    key === app.key &&
    s.id === session.value?.id;
  inspirationOpen.value = true;
  inspirationLoading.value = true;
  inspirationError.value = '';
  inspirationEdit.value = null;
  quick.value = false;
  toolsOpen.value = false;
  try {
    const answer = await askAssistant(
      '根据对话末尾，给用户三个不同的简短回复灵感。每条不超过50字符，仅返回JSON字符串数组，不替用户发送。',
      s.messages
        .slice(-6)
        .map(
          (message) =>
            `${message.role === 'user' ? '用户' : '角色'}：${plainProse(message.text)}`,
        )
        .join('\n\n')
        .slice(-2800) || s.title,
      s.configurationId || app.defaultConfiguration,
    );
    if (!current()) return;
    let values: unknown;
    try {
      values = JSON.parse(
        answer.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''),
      );
    } catch {
      throw new Error('未获得有效的回复灵感，请重试。');
    }
    if (
      !Array.isArray(values) ||
      values.length !== 3 ||
      values.some(
        (value) =>
          typeof value !== 'string' || !value.trim() || value.length > 50,
      )
    )
      throw new Error('未获得有效的回复灵感，请重试。');
    s.choices = values.map((value: string) => value.trim());
  } catch (e) {
    if (current())
      inspirationError.value = (e as Error).message || '生成失败，请重试。';
  } finally {
    if (current()) {
      inspirationLoading.value = false;
      await nextTick();
      // The retry button disappears on success. Keep keyboard focus inside the
      // still-open sheet, without stealing it from a different control.
      if (
        current() &&
        inspirationOpen.value &&
        restorePanelFocus &&
        document.activeElement === document.body
      )
        inspirationSheet.value?.focus({ preventScroll: true });
    }
  }
}
async function openInspiration() {
  if (inspirationOpen.value) {
    closeInspiration();
    return;
  }
  inspirationOpen.value = true;
  quick.value = false;
  toolsOpen.value = false;
  const needsHints = !session.value?.choices.length && !inspirationLoading.value;
  // Set loading before the first render, so a new sheet never flashes empty.
  const generation = needsHints ? inspire() : Promise.resolve();
  await nextTick();
  inspirationSheet.value?.focus({ preventScroll: true });
  await generation;
}
function closeInspiration(restoreFocus = true) {
  inspirationOpen.value = false;
  inspirationEdit.value = null;
  composerBar.value?.resetAssist();
  // Closing invalidates only this polish result; the existing task can finish.
  polishEpoch++;
  polishing.value = false;
  if (restoreFocus)
    void nextTick(() =>
      inspirationButton.value?.focus({ preventScroll: true }),
    );
}
function cancelInspirationEdit(event: MouseEvent) {
  if ((event.target as HTMLElement).closest('button, textarea, input')) return;
  inspirationEdit.value = null;
  (event.currentTarget as HTMLElement).focus({ preventScroll: true });
}
function toggleQuick() {
  closeInspiration(false);
  toolsOpen.value = false;
  quick.value = !quick.value;
  focusSheet('.composer-quick-sheet');
}
function focusSheet(selector: string) {
  void nextTick(() => history.value?.parentElement?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true }));
}
function toggleTools() {
  closeInspiration(false);
  quick.value = false;
  toolsOpen.value = !toolsOpen.value;
  commandsOpen.value = false;
  focusSheet('.composer-tools-sheet');
}
async function shareConversation() {
  const s = session.value, owner = app.key;
  if (!app.businessMode || !s?.conversationId || sharing.value) return;
  sharing.value = true;
  try {
    const result = await productRequest('/conversations/' + s.conversationId + '/shares', 'POST', { title: s.title, message_ids: s.messages.slice(-100).map(m => m.id) });
    if (owner === app.key && s.id === session.value?.id) navigate('historyShare', result.id);
  } catch (e) { if (owner === app.key && s.id === session.value?.id) report(e); }
  finally { if (owner === app.key && s.id === session.value?.id) sharing.value = false; }
}
async function editInspiration(index: number) {
  inspirationEdit.value = index;
  inspirationText.value = session.value?.choices[index] || '';
  await nextTick();
  inspirationSheet.value
    ?.querySelector('textarea')
    ?.focus({ preventScroll: true });
}
async function sendInspiration(index: number) {
  const text =
    inspirationEdit.value === index
      ? inspirationText.value
      : session.value?.choices[index];
  if (
    !text?.trim() ||
    app.busy ||
    session.value?.pending ||
    session.value?.pendingRequestId
  )
    return;
  closeInspiration(false);
  await submitText(text, false);
}
function insertQuick(text: string, replace = false) {
  draft.value = replace ? text : draft.value + text;
  quick.value = false;
  toolsOpen.value = false;
  void nextTick(() => composerInput.value?.focus({ preventScroll: true }));
}
function dismissComposer(event: KeyboardEvent) {
  if (event.key !== 'Escape' || (!inspirationOpen.value && !quick.value && !toolsOpen.value))
    return;
  event.stopPropagation();
  if (inspirationOpen.value) closeInspiration();
  else {
    quick.value = false;
    toolsOpen.value = false;
    composerInput.value?.focus({ preventScroll: true });
  }
}
watch(
  () => [props.sessionId, app.key],
  () => {
    inspirationEpoch++;
    polishEpoch++;
    inspirationOpen.value = false;
    inspirationLoading.value = false;
    inspirationError.value = '';
    inspirationEdit.value = null;
    quick.value = false;
    toolsOpen.value = false;
    commandsOpen.value = false;
    sharing.value = false;
    polishing.value = false;
  },
);
onBeforeUnmount(() => {
  inspirationEpoch++;
});
watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      closeInspiration(false);
      quick.value = false;
      toolsOpen.value = false;
    }
  },
);
defineExpose({ openInspiration });
let entryPositioning = !props.embedded;
function readHistory() {
  entryPositioning = false;
  stick.value = false;
}
function track() {
  const element = history.value;
  if (!element) return;
  const atEnd =
    element.scrollHeight - element.scrollTop - element.clientHeight < 90;
  // Only user gestures suspend following. Removing a pending bubble or sizing
  // a static iframe may also move scrollTop; those changes are not user intent.
  if (atEnd && !entryPositioning) { stick.value = true; unseenReply.value = false; }
}
async function scroll() {
  await nextTick();
  const container = history.value;
  if (entryPositioning && container) {
    const last = Array.from(entries.value?.querySelectorAll<HTMLElement>('article[data-message-id]') || []).at(-1);
    const top = props.entry === 'latest' && last
      ? last.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - parseFloat(getComputedStyle(container).paddingTop || '0')
      : 0;
    container.scrollTo({ top: Math.max(0, Math.min(top, container.scrollHeight - container.clientHeight)), behavior: 'instant' });
    return;
  }
  if (stick.value && history.value) {
    history.value.scrollTop = history.value.scrollHeight;
    unseenReply.value = false;
  }
}
function showLatestReply() {
  entryPositioning = false;
  stick.value = true;
  void scroll();
}
watch(() => session.value?.messages.at(-1)?.id, (id, previous) => {
  if (id && previous && id !== previous && session.value?.messages.at(-1)?.role === 'assistant' && !stick.value)
    unseenReply.value = true;
}, { flush: 'post' });
// Observe the actual host layout: iframe load events can arrive before the
// browser applies their final height. Also handles fonts and composer resizing.
watch([history, entries], ([container, content], _previous, cleanup) => {
  if (!container || !content) return;
  const observer = new ResizeObserver(() => void scroll());
  observer.observe(container);
  observer.observe(content);
  cleanup(() => observer.disconnect());
}, { flush: 'post' });
watch(
  () => [session.value?.messages.length, app.partial, active.value],
  () => void scroll(),
);
watch(
  () => [props.sessionId, props.entry],
  () => {
    openingForEntry.value = undefined;
    entryPositioning = !props.embedded;
    stick.value = true;
    unseenReply.value = false;
    menu.value = undefined;
    void scroll();
  },
  { immediate: true },
);
watch(
  active,
  (isActive) => {
    if (isActive) {
      if (!waitingTicker)
        waitingTicker = setInterval(() => {
          clock.value = Date.now();
        }, 250);
    } else if (waitingTicker) {
      clearInterval(waitingTicker);
      waitingTicker = undefined;
    }
  },
  { immediate: true },
);
async function send() {
  await submitText(draft.value, true);
}
async function submitText(text: string, clearDraft: boolean) {
  const s = session.value;
  if (!s || !text.trim() || app.busy || s.pending || s.pendingRequestId || (historyLoading.value && !s.historyLoaded)) return;
  if (!app.authenticated) {
    app.authOpen = true;
    return;
  }
  if (s.audio) await prepareSound();
  if (clearDraft) draft.value = '';
  s.choices = [];
  closeInspiration(false);
  quick.value = false;
  toolsOpen.value = false;
  entryPositioning = false;
  stick.value = true;
  const owner = app.key, previousAnswer = s.messages.filter(m => m.role === 'assistant').at(-1)?.id;
  await sendMessage(s, text);
  if (!disposed && owner === app.key && s.id === props.sessionId &&
      s.messages.filter(m => m.role === 'assistant').at(-1)?.id !== previousAnswer)
    composerBar.value?.resetAssist();
}
function enter(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    send();
  }
}
async function openMenu(m: Message) {
  if (app.busy) {
    notify('生成中，请稍候或先停止。');
    return;
  }
  menu.value = menu.value?.id === m.id && mode.value === 'menu' ? undefined : m;
  mode.value = 'menu';
  if (!menu.value) return;
  // Expanding actions is a reading interaction, including keyboard/frame
  // activation. Reveal only the toolbar, never jump to the latest reply.
  stick.value = false;
  await nextTick();
  if (menu.value?.id !== m.id || mode.value !== 'menu') return;
  const container = history.value;
  const toolbar = container?.querySelector<HTMLElement>('.message-inline-actions');
  if (!container || !toolbar) return;
  const viewport = container.getBoundingClientRect();
  const bounds = toolbar.getBoundingClientRect();
  const inset = 14;
  if (bounds.bottom > viewport.bottom - inset)
    container.scrollTop += bounds.bottom - viewport.bottom + inset;
  else if (bounds.top < viewport.top + inset)
    container.scrollTop += bounds.top - viewport.top - inset;
}
function dismissMessageActions(event: Event) {
  if (mode.value !== 'menu' || !menu.value) return;
  const target = event.target as Element | null;
  if (!target?.closest('[data-message-id],.message-dialog')) menu.value = undefined;
}
onMounted(() => document.addEventListener('pointerdown', dismissMessageActions));
onBeforeUnmount(() => document.removeEventListener('pointerdown', dismissMessageActions));
async function copy() {
  try {
    const text = menu.value?.text || '';
    await navigator.clipboard.writeText(
      semanticReplies.value && menu.value?.role !== 'user'
        ? plainProse(text)
        : text,
    );
    notify('已复制');
  } catch {
    notify('浏览器未允许复制，可选中文字复制。');
  }
  menu.value = undefined;
}
async function undo() {
  if (!session.value || !menu.value) return;
  try {
    await rollback(session.value, menu.value.id);
    menu.value = undefined;
  } catch (e) {
    report(e);
  }
}
let regenerationOperation = 0;
const regenerationPhase = ref<'confirm' | 'generating' | 'saving' | 'complete'>('confirm');
const regenerating = computed(() => ['generating', 'saving'].includes(regenerationPhase.value));
const regenerateError = ref('');
type RegenerationCandidate = { id?: string; index: number; text: string };
const candidatePreview = ref<RegenerationCandidate>();
const regenerationCandidates = ref<RegenerationCandidate[]>([]);
const originalAnswer = ref('');
const previewingOriginal = ref(true);
const previewText = computed(() => previewingOriginal.value ? originalAnswer.value : candidatePreview.value?.text || '');
function previewCandidate(candidate: RegenerationCandidate) {
  if (regenerationPhase.value === 'saving') return;
  candidatePreview.value = candidate; previewingOriginal.value = false;
}

function candidates() {
  if (!session.value || !menu.value || !canResay.value) return;
  regenerationOperation++;
  regenerationPhase.value = 'confirm';
  mode.value = 'candidates';
  rewrite.value = ''; regenerateError.value = ''; candidatePreview.value = undefined;
  regenerationCandidates.value = []; originalAnswer.value = menu.value.text; previewingOriginal.value = true;
  void nextTick(() => document.querySelector<HTMLInputElement>('.message-dialog input')?.focus());
}
async function rewriteCandidate() {
  if (!session.value || !menu.value || !canResay.value || regenerating.value || app.busy)
    return;
  const operation = regenerationOperation;
  const message = menu.value, sessionId = props.sessionId, owner = app.key;
  const valid = () => !disposed && operation === regenerationOperation && owner === app.key && props.sessionId === sessionId && menu.value === message && mode.value === 'candidates';
  regenerationPhase.value = 'generating'; regenerateError.value = '';
  try {
    const candidateId = await generateCandidates(session.value, message, rewrite.value.trim());
    if (valid()) {
      const index = candidateId ? message.candidateIds?.indexOf(candidateId) ?? -1 : (message.candidates?.length || 0) - 1;
      const text = message.candidates?.[index];
      if (index < 0 || !text?.trim()) throw new Error('未得到新的回答，原回复已保留。');
      const candidate = { id: candidateId, index, text };
      regenerationCandidates.value.push(candidate); previewCandidate(candidate);
      regenerationPhase.value = 'confirm';
    }
  } catch (e) {
    if (valid()) { regenerateError.value = (e as Error).message; regenerationPhase.value = 'confirm'; }
  }
}
async function adoptCandidate() {
  const preview = candidatePreview.value, target = session.value, message = menu.value;
  if (previewingOriginal.value || !preview || !target || !message || regenerating.value || app.busy) return;
  const operation = regenerationOperation, owner = app.key;
  regenerationPhase.value = 'saving'; regenerateError.value = '';
  try {
    const index = preview.id ? message.candidateIds?.indexOf(preview.id) ?? -1 : preview.index;
    await selectCandidate(target, message, index);
    if (!disposed && operation === regenerationOperation && owner === app.key) { regenerationPhase.value = 'complete'; menu.value = undefined; }
  } catch (error) {
    if (!disposed && operation === regenerationOperation && owner === app.key) { regenerateError.value = (error as Error).message; regenerationPhase.value = 'confirm'; }
  }
}
function closeMessageDialog() {
  if (regenerationPhase.value === 'saving') return;
  const generating = regenerationPhase.value === 'generating';
  regenerationOperation++;
  menu.value = undefined;
  regenerationPhase.value = 'confirm';
  if (generating) cancelGeneration();
}
async function polish() {
  if (!draft.value.trim() || app.busy || polishing.value) return;
  const original = draft.value, owner = app.key, sessionId = props.sessionId;
  const epoch = ++polishEpoch;
  const current = () => !disposed && epoch === polishEpoch && owner === app.key && sessionId === props.sessionId;
  polishing.value = true;
  try {
    const text = await askAssistant(
      '润色用户输入，保留原意、人称和长度。只输出润色后的文字，不增加角色设定、不回答内容。',
      original,
    );
    if (!current()) return;
    if (draft.value === original) draft.value = text;
    else notify('输入已修改，本次润色未覆盖。');
  } catch (e) {
    if (current()) report(e);
  } finally {
    if (current()) polishing.value = false;
  }
}
async function remember() {
  const s = session.value;
  if (!s || !menu.value) return;
  const m = menu.value, owner = app.key;
  try { await ensureSessionMemories(s); } catch (e) { report(e); return; }
  if (owner !== app.key || s !== session.value) return;
  app.data.memories.push({
    id: uid(),
    roleId: s.contentId,
    text: (semanticReplies.value && m.role !== 'user'
      ? plainProse(m.text)
      : m.text
    ).slice(0, 400),
    category: '事件',
    enabled: true,
    sourceSessionId: s.id,
    sourceMessageIds: [m.id],
    updatedAt: new Date().toISOString(),
  });
  try { await persist(); }
  catch (e) { report(e); menu.value = undefined; return; }
  notify('已加入本会话记忆，可在记忆页面编辑。');
  menu.value = undefined;
}
onBeforeUnmount(() => {
  if (waitingTicker) clearInterval(waitingTicker);
  if (session.value && history.value) session.value.scroll = history.value.scrollTop;
});
watch(
  () => app.route.page,
  (page) => {
    if (props.embedded) return;
    const last = session.value?.messages.at(-1);
    if (page === 'chatPlus') toolsOpen.value = true;
    else if (last && ['crMenu', 'crResay', 'crRollback'].includes(page)) {
      menu.value = last;
      mode.value =
        page === 'crMenu'
          ? 'menu'
          : page === 'crRollback'
            ? 'rollback'
            : 'candidates';
      if (mode.value === 'candidates') candidates();
    }
  },
  { immediate: true },
);
watch(() => [props.sessionId, app.key, props.visible, app.connecting], (_, __, cleanup) => {
  historyEpoch++;
  historyLoading.value = false;
  historyIssue.value = '';
  const s = session.value;
  const needsBeginning = !props.embedded && props.entry !== 'latest' && !!s?.historyBefore;
  if (!s || !app.businessMode || app.connecting || !props.visible || (s.historyLoaded && !needsBeginning) || s.pending || s.pendingRequestId) return;
  const controller = new AbortController();
  cleanup(() => controller.abort());
  void loadHistory(false, controller.signal);
}, { immediate: true });
</script>
<template>
  <section
    v-if="session"
    class="conversation-panel composer-panel"
    :class="{ embedded, 'has-story-background': !!roleDisplay?.backgroundImageId }"
    @keydown="dismissComposer"
    @keydown.esc="mode === 'menu' && (menu = undefined)"
  >
    <ConversationBackground v-if="!backgroundInParent" :image-id="roleDisplay?.backgroundImageId" />
    <div
      ref="history"
      class="conversation-history"
      :style="!embedded ? { paddingBottom: floatingDockHeight + 'px' } : undefined"
      :class="{ 'has-pending': active }"
      role="log"
      aria-label="对话记录"
      @scroll="track"
      @wheel.passive="readHistory"
      @pointerdown="readHistory"
      @keydown="readHistory"
    >
      <div ref="entries" v-bind="anchor('list')" class="conversation-entries">
      <div v-if="!embedded" class="conversation-ai-disclosure"><Icon name="sparkles" :size="13" /><span>该内容由 AI 生成</span></div>
      <ConversationAuthorNote v-if="!embedded" :text="roleDisplay?.authorNote" />
      <p v-if="historyIssue" class="status-banner" role="alert">{{ historyIssue }} <button class="quiet" @click="loadHistory(!!session.historyLoaded)">重试</button></p>
      <button v-if="session.historyLoaded && session.historyBefore && !openingGap" class="quiet compact-history-more" :disabled="historyLoading" @click="loadHistory(true)">{{ historyLoading ? '正在加载…' : '查看更早消息' }}</button>
      <p v-else-if="historyLoading" role="status">正在加载对话记录…</p>
      <button v-if="embedded && compactHiddenCount > 0 && !compactHistoryOpen" class="quiet compact-history-more" @click="compactHistoryOpen = true">查看更多 · 之前 {{ compactHiddenCount }} 条</button>
      <ConversationMessages
        :key="app.key + ':' + session.id"
        :messages="compactMessages" :role="roleDisplay" :title="session.title" :user-name="app.data.profile.name" :player="app.data.masks.find(mask => mask.id === session?.maskId)"
        :gap-before-id="openingGap ? session.messages[0]?.id : undefined"
        :pure-chat="session.chatOptions"
        :busy="app.busy" :inner-os-open="innerOsOpen" :inner-os-pending="innerOsPending" :selected-id="mode === 'menu' ? menu?.id : undefined"
        :speech="protagonistVoiceEnabled && app.businessMode && !!roleDisplay?.voiceConfigurationId?.trim()" :speech-message-id="spokenMessageId" :speech-index="spokenIndex" :speech-state="spokenPlaying ? 'playing' : reading ? 'loading' : ''"
        @speak="readSentence"
        @menu="openMenu" @resized="scroll" @reading="readHistory" @toggle-os="toggleInnerOs"
      >
        <template #history-gap><button class="quiet compact-history-more" :disabled="historyLoading" @click="loadHistory(true)">{{ historyLoading ? '正在加载…' : '查看更早消息' }}</button></template>
        <template #actions>
          <div class="message-inline-actions" role="toolbar" aria-label="消息操作" @click.stop>
            <button type="button" aria-label="重说" title="重说" :disabled="app.busy || !canResay" @click="candidates"><Icon name="retry" :size="18" /></button>
            <button type="button" aria-label="回溯" title="回溯" :disabled="app.busy" @click="mode = 'rollback'"><Icon name="history" :size="18" /></button>
            <button type="button" aria-label="复制" title="复制" @click="copy"><Icon name="copy" :size="18" /></button>
            <button type="button" aria-label="记住这件事" title="记住这件事" :disabled="app.busy" @click="remember"><Icon name="brain" :size="18" /></button>
          </div>
        </template>
      </ConversationMessages>
      <article v-if="active && (session.pendingStartedAt || app.partial)" class="message assistant pending" data-xyuno-role="assistant">
        <ThinkingIndicator v-if="!app.partial" :key="session.pendingRequestId || session.id" :phrases="roleDisplay?.thinkingPhrases" :timeout="waitingAge >= 30000 || waitingLabel === '超时'" :reduced="app.data.preferences.reducedMotion" />
        <Prose
          v-if="app.partial"
          :text="app.partial"
          :semantic="semanticReplies"
          live
        />
      </article>
      <div
        v-if="
          session.status === 'uncertain' && !app.busy && waitingLabel !== '···'
        "
        class="recovery-notice"
      >
        <p>{{ recoveryLabel }}</p>
        <button
          class="button quiet"
          @click="recoverSession(session).catch(report)"
        >
          <Icon name="retry" :size="15" />查询结果
        </button>
      </div>
      </div>
    </div>
    <button v-if="unseenReply" type="button" class="new-reply-notice button" @click="showLatestReply">有新回复 · 查看<Icon name="down" :size="18" /></button>
    <button
      v-if="inspirationOpen || quick || toolsOpen"
      class="composer-backdrop"
      type="button"
      aria-label="收起输入辅助面板"
      tabindex="-1"
      @click="
        closeInspiration(false);
        quick = false;
        toolsOpen = false;
      "
    />
    <div
      ref="floatingDock"
      class="conversation-dock"
      v-bind="anchor('composer')"
      :class="{ 'has-sheet': inspirationOpen || quick || toolsOpen }"
    >
      <ConversationUpdateNotice v-if="!embedded" :session="session" :visible="visible" />
      <InnerOsSupplement v-if="innerOsTarget && (!active || innerOsPending.has(innerOsTarget.id))" :data-message-id="innerOsTarget.id" :pending="innerOsPending.has(innerOsTarget.id)" :disabled="app.busy" :expanded="innerOsOpen.has(innerOsTarget.id)" :reduced="app.data.preferences.reducedMotion" @toggle="toggleInnerOs(innerOsTarget.id)" />
      <ConversationComposerBar ref="composerBar" v-model="draft" :quick-input="!embedded || app.data.preferences.quickInput" :quick="quick" :tools-open="toolsOpen" :inspiration-open="inspirationOpen" :active="active" :polishing="polishing" :embedded="embedded" :busy="app.busy || (historyLoading && !session.historyLoaded)" :pending="!!session.pending || !!session.pendingRequestId"
        @send="send" @enter="enter" @quick="toggleQuick" @tools="toggleTools" @inspire="openInspiration" @polish="polish" :context-id="app.key + sessionId" @stop="cancelGeneration">
        <template v-if="$slots['composer-leading']" #composer-leading><slot name="composer-leading" /></template>
      </ConversationComposerBar>
      <div v-bind="anchor('panel')" class="xyuno-panel">
      <Transition name="composer-sheet">
        <section
          v-if="inspirationOpen"
          ref="inspirationSheet"
          class="inspiration-sheet glass"
          role="region"
          aria-label="回复灵感面板"
          tabindex="-1"
          :aria-busy="inspirationLoading"
          @click="cancelInspirationEdit"
        >
          <header class="inspiration-heading">
            <strong>灵感回复</strong>
            <button
              type="button"
              class="icon-button"
              aria-label="换一批回复灵感"
              :disabled="app.busy || inspirationLoading"
              @click="inspire"
            >
              <Icon name="retry" :size="17" />
            </button>
          </header>
          <div
            v-if="inspirationLoading"
            class="inspiration-feedback"
            role="status"
          >
            <span class="loading-dots" aria-hidden="true"
              ><i>·</i><i>·</i><i>·</i></span
            >
            <span>正在寻找回复灵感</span>
          </div>
          <div
            v-else-if="inspirationError"
            class="inspiration-feedback inspiration-error"
            role="alert"
          >
            <span>{{ inspirationError }}</span>
            <button
              type="button"
              class="quiet"
              :disabled="app.busy"
              @click="inspire"
            >
              重新生成
            </button>
          </div>
          <div v-else-if="session.choices.length" class="inspiration-options">
            <div
              v-for="(text, index) in session.choices.slice(0, 3)"
              :key="index"
              class="inspiration-option"
            >
              <template v-if="inspirationEdit === index">
                <textarea
                  v-model="inspirationText"
                  class="inspiration-editor"
                  :aria-label="`编辑第 ${index + 1} 条灵感`"
                  rows="2"
                  maxlength="50"
                  @keydown.enter.exact="
                    !$event.isComposing &&
                    ($event.preventDefault(), sendInspiration(index))
                  "
                />
                <button
                  type="button"
                  class="icon-button"
                  aria-label="发送编辑后的灵感"
                  :disabled="app.busy || !inspirationText.trim()"
                  @click="sendInspiration(index)"
                >
                  <Icon name="send" :size="17" />
                </button>
              </template>
              <template v-else>
                <button
                  type="button"
                  class="inspiration-send"
                  :disabled="app.busy"
                  @click="sendInspiration(index)"
                >
                  {{ text }}
                </button>
                <button
                  type="button"
                  class="icon-button inspiration-edit"
                  :aria-label="`编辑第 ${index + 1} 条灵感`"
                  :disabled="app.busy"
                  @click="editInspiration(index)"
                >
                  <Icon name="edit" :size="17" />
                </button>
              </template>
            </div>
          </div>
          <p v-else class="inspiration-feedback">
            暂时没有回复灵感，点击换一批生成。
          </p>
        </section>
      </Transition>
      <Transition name="composer-sheet">
        <section
          v-if="quick"
          v-bind="anchor('emote-panel')"
          class="composer-quick-sheet glass"
          aria-label="表情面板"
          tabindex="-1"
        >
          <header class="inspiration-heading">
            <strong>表情</strong>
            <button
              type="button"
              class="icon-button"
              aria-label="关闭表情"
              @click="quick = false"
            >
              <Icon name="close" :size="17" />
            </button>
          </header>
          <div class="emoji-grid">
            <button
              v-for="emoji in emojis"
              :key="emoji"
              type="button"
              :aria-label="'插入表情 ' + emoji"
              @click="insertQuick(emoji)"
            >
              {{ emoji }}
            </button>
          </div>
        </section>
      </Transition>
      <Transition name="composer-sheet">
        <section v-if="toolsOpen" class="composer-tools-sheet composer-quick-sheet glass" aria-label="快捷工具栏面板" tabindex="-1">
          <header class="inspiration-heading"><strong>{{ commandsOpen ? '指令助手' : '快捷工具栏' }}</strong><button v-if="commandsOpen" type="button" class="quiet" @click="commandsOpen = false">返回工具栏</button><button type="button" class="icon-button" aria-label="关闭快捷工具栏" @click="toolsOpen = false"><Icon name="close" :size="20" /></button></header>
          <div v-if="commandsOpen" class="quick-input command-grid">
            <button v-for="text in templates" :key="text" type="button" @click="insertQuick(text)">{{ text }}</button>
          </div>
          <div v-else class="composer-tool-grid conversation-tool-grid">
            <button type="button" @click="commandsOpen = true"><Icon name="feather" /><span>指令助手</span></button>
            <button type="button" :disabled="!app.businessMode || !session.conversationId || !session.messages.length || sharing" @click="shareConversation"><Icon name="external" /><span>{{ sharing ? '分享中…' : '分享' }}</span></button>
          </div>
        </section>
      </Transition>
    </div>
    </div>
    <audio v-if="spokenUrl" ref="spokenAudio" :src="spokenUrl" :muted="conversationAppearance?.muted" :controls="!!readingStatus && !reading" :hidden="!readingStatus || reading" aria-label="单句台词语音" @playing="spokenPlaying = true; readingStatus = ''" @pause="spokenPlaying = false" @ended="spokenPlaying = false" @error="spokenPlaying = false; readingStatus = '语音播放失败，请重新选择台词后重试。'" />
    <Teleport to="body"
      ><div
        v-if="menu && mode !== 'menu'"
        class="modal-scrim"
        :class="{ 'regeneration-scrim': mode === 'candidates' }"
        @click.self="closeMessageDialog"
        @keydown.esc.stop.prevent="closeMessageDialog"
      >
        <section
          class="dialog message-dialog glass"
          :class="{ 'regeneration-dialog': mode === 'candidates' }"
          role="dialog"
          aria-modal="true"
          :aria-label="
            mode === 'candidates'
              ? '重新生成'
              : mode === 'rollback'
                ? '确认回溯'
                : '消息操作'
          "
        >
          <div class="toolbar">
            <h2>
              {{
                mode === 'candidates'
                  ? '换一种可能'
                  : mode === 'rollback'
                    ? '回到这一刻之前'
                    : '这段对话'
              }}
            </h2>
            <button
              class="icon-button"
              aria-label="关闭消息操作"
              :disabled="regenerationPhase === 'saving'"
              @click="closeMessageDialog"
            >
              <Icon name="close" />
            </button>
          </div>
          <template v-if="mode === 'rollback'"
            ><p>
              将移除这条消息及后面的
              {{
                session.messages.length -
                session.messages.findIndex((m) => m.id === menu?.id)
              }}
              条消息，并撤销由这些消息提取的记忆。
            </p>
            <p class="fine-print">
              回溯只改变当前对话的进度，不等同于删除账户数据。
            </p>
            <div class="toolbar">
              <button class="button quiet" @click="mode = 'menu'">再想想</button
              ><button class="button danger" @click="undo">确认回溯</button>
            </div></template
          ><template v-else>
            <div class="candidate-versions" role="group" aria-label="本次回答版本">
              <button type="button" :aria-pressed="previewingOriginal" :disabled="regenerationPhase === 'saving'" @click="previewingOriginal = true">上一版本</button>
              <button v-for="(candidate, index) in regenerationCandidates" :key="candidate.id || candidate.index" type="button" :aria-pressed="!previewingOriginal && candidatePreview === candidate" :disabled="regenerationPhase === 'saving'" @click="previewCandidate(candidate)">候选 {{ index + 1 }}</button>
            </div>
            <section class="candidate-preview" aria-label="新回答预览" :aria-busy="regenerationPhase === 'generating'">
              <header>{{ previewingOriginal ? '上一版本' : '候选 ' + (regenerationCandidates.indexOf(candidatePreview!) + 1) }}</header>
              <div class="candidate-preview-text" tabindex="0" aria-label="新回答正文">
                <Prose :text="previewText" semantic />
              </div>
            </section>
            <form v-validate class="regeneration-controls" @submit.prevent="rewriteCandidate">
              <div class="regeneration-input-row"><input v-model="rewrite" aria-label="改写要求" maxlength="100" :disabled="regenerating" placeholder="希望它更温柔一点，或换种表达…" /><button type="submit" class="regeneration-rewrite" :disabled="regenerating || app.busy || !canResay || !app.authenticated">改写</button></div>
              <button type="submit" class="button regeneration-again" :disabled="regenerating || app.busy || !canResay || !app.authenticated">{{ regenerationPhase === 'generating' ? '正在生成' : '再生成候选' }}</button>
              <p v-if="regenerateError" class="form-error" role="alert">{{ regenerateError }}</p>
              <div class="regeneration-actions"><button type="button" class="button" :disabled="regenerationPhase === 'saving'" @click="closeMessageDialog">取消</button><button type="button" class="button primary" :disabled="previewingOriginal || !candidatePreview || regenerating || app.busy || !app.authenticated" @click="adoptCandidate">{{ regenerationPhase === 'saving' ? '正在保存' : '采用' }}</button></div>
            </form>
          </template
          >
        </section>
      </div></Teleport
    >
  </section>
</template>
<style scoped>
.has-story-background { position: relative; isolation: isolate; }
</style>

<style scoped>
.modal-scrim.regeneration-scrim { padding: 0; align-items: center; }
.dialog.message-dialog.regeneration-dialog { align-self: center; margin: 0; width: min(92%, 420px); max-height: 82dvh; padding: 16px; border-radius: 23px; display: flex; flex-direction: column; gap: 12px; overflow: hidden; }
.regeneration-dialog > .toolbar { flex: none; justify-content: space-between; gap: 8px; }
.regeneration-dialog h2 { margin: 0; font-size: var(--text-17); font-weight: 500; }
.candidate-versions { display: flex; flex-wrap: wrap; flex: none; gap: 8px; max-height: 20dvh; overflow-y: auto; }
.candidate-versions button { flex: none; min-height: 36px; border: 0; border-radius: 0; background: transparent; color: var(--muted); padding: 0 8px; font: 500 var(--text-13)/1.5 var(--serif); }
.candidate-versions button[aria-pressed='true'] { color: var(--ink); box-shadow: inset 0 -1px var(--accent); }
.candidate-preview { display: flex; flex-direction: column; min-height: 0; flex: 0 1 auto; border: 1px solid var(--line); border-radius: 13px; background: var(--soft); overflow: hidden; }
.candidate-preview header { flex: none; display: flex; justify-content: space-between; gap: 8px; padding: 8px 12px 6px; color: var(--ink); font-size: var(--text-12); font-weight: 500; }
.candidate-preview-text { min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 0 12px 12px; font-size: var(--text-13); line-height: 1.9; }
.candidate-preview-text :deep(.xyuno-prose) { font-size: inherit; line-height: inherit; }
.candidate-preview-text :deep(:is(.xyuno-message,.xyuno-narration,.xyuno-dialogue)) { background: transparent; border: 0; box-shadow: none; padding: 0; color: inherit; font-size: inherit; line-height: inherit; max-width: 100%; }
.regeneration-controls { display: grid; gap: 8px; flex: none; min-width: 0; }
.regeneration-input-row { display: flex; align-items: center; min-width: 0; height: 40px; border: 1px solid var(--line); border-radius: 11px; background: var(--surface); padding: 0 12px; }
.regeneration-input-row input { flex: 1; min-width: 0; border: 0; background: transparent; box-shadow: none; padding: 0; font-size: var(--text-13); }
.regeneration-rewrite { flex: none; min-height: 36px; padding: 0 0 0 8px; color: var(--accent); background: transparent; border: 0; border-radius: 0; font-size: var(--text-13); font-weight: 500; }
.regeneration-controls .button { height: 36px; min-height: 36px; padding-block: 0; border-radius: 11px; font-size: var(--text-13); font-weight: 500; }
.regeneration-controls .button:not(.primary) { background: transparent; border: 1px solid var(--line); box-shadow: none; color: var(--ink); }
.regeneration-actions { display: flex; gap: 8px; }
.regeneration-actions .button { flex: 1; }
.regeneration-controls .form-error { margin: 0; font-size: var(--text-13); max-height: 4em; overflow: auto; }
</style>
