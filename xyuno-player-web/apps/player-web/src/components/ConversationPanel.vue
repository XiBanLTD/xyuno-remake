<script setup lang="ts">
import { markReply, tracingReply } from '../../../../packages/web-shared/src/services/reply-timing';
import { rememberBlock } from '../services/blocked-inputs';
import { inputModerator } from '../services/input-moderation';
import { generationErrors } from '../../../../packages/web-shared/src/services/user-messages';
import { VoiceStream } from '../../../../packages/web-shared/src/services/voice-stream';
import ReplyTextEditor from './ReplyTextEditor.vue';
import { replyTextParts } from '../../../../packages/contracts/runtime/reply-edit.mjs';
import {
  computed,
  inject,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue';
import {
  app,
  livePanel,
  sessionFor,
  sessionWriteBlocked,
  sendMessage,
  report,
  reportReply,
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
} from '../../../../packages/web-shared/src/store';
import { TASK_BUSY_GRACE_MS, type Message } from '../../../../packages/contracts/types';
import type { BusinessWorkspace } from '../../../../packages/web-shared/src/services/business';
import { media, prepareSound } from '../media';
import Icon from '../../../../packages/web-shared/src/components/Icon.vue';
import Prose from '../../../../packages/web-shared/src/components/Prose.vue';
import { chatBillNotice, quoteLabel, loadChatQuotes, confirmedQuote, needsModelSwitch } from '../../../../packages/web-shared/src/store';
import ConversationComposerBar from '../../../../packages/web-shared/src/components/ConversationComposerBar.vue';
import ReaderCommands from './ReaderCommands.vue';
import ConversationMessages from '../../../../packages/web-shared/src/components/ConversationMessages.vue';
import ConversationNavigation from '../../../../packages/web-shared/src/components/ConversationNavigation.vue';
import ConversationMusicPlayer from '../../../../packages/web-shared/src/components/ConversationMusicPlayer.vue';
import ConversationIsland from '../../../../packages/web-shared/src/components/ConversationIsland.vue';
import ConversationSessionWidget from '../../../../packages/web-shared/src/components/ConversationSessionWidget.vue';
import { useConversationPlayer } from '../../../../packages/web-shared/src/services/conversation-player';
import { useFloatingComposer } from '../../../../packages/web-shared/src/services/floating-composer';
import { opusBase64 } from '../../../../packages/web-shared/src/services/business-events';
import { CHAT_INPUT_LIMIT } from '../../../../packages/contracts/runtime/context-policy.mjs';
import { encodeChatImages, splitChatImages } from '../../../../packages/contracts/runtime/chat-images.mjs';
import { conversationAudioFocus } from '../../../../packages/web-shared/src/services/conversation-audio-focus';
import ThinkingIndicator from './ThinkingIndicator.vue';
import ConversationAuthorNote from '../../../../packages/web-shared/src/components/ConversationAuthorNote.vue';
import ConversationUpdateNotice from './ConversationUpdateNotice.vue';
import ConversationBackground from '../../../../packages/web-shared/src/components/ConversationBackground.vue';
import { plainProse } from '../../../../packages/contracts/runtime/semantic-prose.mjs';
import { useXyunoAnchors } from '../../../../packages/web-shared/src/services/xyuno-context';
const anchor = useXyunoAnchors();
import { productRequest } from '../../../../packages/web-shared/src/services/product';
import { dialogueLines } from '../../../../packages/web-shared/src/services/message-interaction';
import { normalizePureChat } from '../../../../packages/contracts/runtime/pure-chat.mjs';
import { protagonistVoiceEnabled } from '../../../../packages/web-shared/src/services/authoring-features';
import { stripInnerOs } from '../../../../packages/contracts/runtime/inner-os.mjs';
import { readInnerOsOpen, writeInnerOsOpen } from '../services/inner-os-ui';
import { startSessionRecovery } from '../services/session-recovery';
import '../../../../packages/web-shared/src/styles/conversation-composer.css';
import { conversationAppearanceKey } from '../../../../packages/web-shared/src/services/conversation-appearance';
const conversationAppearance = inject(conversationAppearanceKey, undefined);
const props = withDefaults(
  defineProps<{ sessionId: string; embedded?: boolean; visible?: boolean; backgroundInParent?: boolean; entry?: 'top' | 'latest' | 'reload' }>(),
  { embedded: false, visible: true, entry: 'top' },
);
const session = computed(() => sessionFor(props.sessionId));
const writeBlocked = computed(() => sessionWriteBlocked(session.value));
const emit = defineEmits<{ switchModel: [] }>();
const modelWarning = computed(() => session.value && needsModelSwitch(session.value));
watch(()=>[app.key,app.authenticated,props.visible,session.value?.configurationId || app.defaultConfiguration,session.value?.id],()=>{
  if (props.visible && app.authenticated && session.value)
    void loadChatQuotes(session.value.configurationId || app.defaultConfiguration);
},{immediate:true});
watch(() => [session.value?.memoryNoticeId, session.value?.compressionNoticeId, props.sessionId, props.visible, app.key, app.connecting], () => {
  if (props.visible && session.value) notifyMemoryDiscard(session.value);
}, { immediate: true });
const historyLoading = ref(false), historyIssue = ref('');
const restoringKey = computed(() => {
  const s = session.value;
  return s?.detailLoaded === false && !s.historyLoaded && businessClient()?.device
    ? s.pendingRequestId : undefined;
});
const restored = shallowRef<Awaited<ReturnType<BusinessWorkspace['pendingDisplay']>>>();
const openingForEntry = ref<Message>();
const { floatingDock, dockClearance } = useFloatingComposer(() => !props.embedded);
let historyEpoch = 0;
async function loadHistory(older = false, signal?: AbortSignal) {
  const s = session.value, client = businessClient(), key = app.key;
  if (!s || !client || historyLoading.value) return;
  const epoch = ++historyEpoch;
  historyLoading.value = true;
  historyIssue.value = '';
  const container = history.value, height = container?.scrollHeight || 0, top = container?.scrollTop || 0;
  const request = restoringKey.value;
  if (older) readHistory();
  try {
    if (request) {
      const room = s.conversationId, revision = s.revision;
      const display = await client.pendingDisplay(s, request);
      if (signal?.aborted || epoch !== historyEpoch || client !== businessClient() ||
          key !== app.key || s !== session.value || room !== s.conversationId ||
          revision !== s.revision || request !== restoringKey.value) return;
      restored.value = display;
      if (!display) historyIssue.value = 'failed';
      return;
    }
    if (older) await client.loadOlder(s, signal);
    else {
      if (!s.historyLoaded) await client.refresh(s, signal);
      // Fetch one opening instead of draining every older page on entry.
      if (!props.embedded && props.entry === 'top' && s.historyBefore) {
        const opening = await client.openingMessage(s, signal);
        if (!signal?.aborted && s === session.value && key === app.key) openingForEntry.value = opening;
      }
    }
    await nextTick();
    if (older && container && key === app.key && s === session.value)
      container.scrollTop = top + container.scrollHeight - height;
  } catch (error) {
    if (!signal?.aborted && epoch === historyEpoch && key === app.key && s === session.value) {
      historyIssue.value = 'failed';
      if (!request) reportReply(error);
    }
  } finally { if (epoch === historyEpoch) historyLoading.value = false; }
}
watch([
  session, () => app.key,
  () => !!(app.authenticated && !app.connecting && props.visible &&
    (session.value?.pending || session.value?.pendingRequestId) &&
    !(app.busy && (app.deviceGeneration?.sessionId || app.currentSessionId) === props.sessionId)),
], ([s, key, enabled], _, cleanup) => {
  if (!s || !enabled) return;
  if (!app.businessMode) {
    const controller = new AbortController();
    cleanup(() => controller.abort());
    void recoverSession(s, controller.signal).catch(error => {
      if (!controller.signal.aborted) reportReply(error, undefined, true);
    });
    return;
  }
  cleanup(startSessionRecovery(key, () => businessClient()?.device ? undefined : s.pendingRequestId || s.lastTask?.request_id,
    async signal => {
      await recoverSession(s, signal);
      return !!(s.pending || s.pendingRequestId);
    }, error => {
      s.status = 'uncertain';
      if ([401,403,404].includes(Number((error as {status?:number})?.status))) reportReply(error, undefined, true);
    }));
}, { immediate: true });
const reading = ref(false),
  readingStatus = ref(''),
  spokenUrl = ref('');
const spokenAudio = ref<HTMLAudioElement>();
const spokenMessageId = ref(''), spokenIndex = ref(-1), spokenPlaying = ref(false);
let speechEpoch = 0, disposed = false;
let speechStream: VoiceStream | undefined;
const sentenceSpeech = computed<false | 'all'>(() => false);
let cachedText = '';
const speechFocus = conversationAudioFocus(() => {
  if (!spokenPlaying.value && !reading.value) return;
  speechEpoch++; speechStream?.close(); speechStream = undefined;
  spokenAudio.value?.pause(); spokenPlaying.value = false; reading.value = false;
});
watch(spokenPlaying, playing => { if (playing) speechFocus.playing(); });
async function readSentence(message: Message, index: number) {
  const s = session.value,
    key = app.key;
  const voiceConfigurationId = s?.roleSnapshot?.voiceConfigurationId?.trim();
  if (!sentenceSpeech.value || !s || message.role !== 'assistant') return;
  if (reading.value && spokenMessageId.value === message.id && spokenIndex.value === index) {
    speechEpoch++; speechStream?.close(); speechStream = undefined; spokenAudio.value?.pause(); reading.value = false;
    spokenPlaying.value = false; readingStatus.value = ''; return;
  }
  const opening = message.seq === 1 || (!message.seq && !message.requestId && message === s.messages[0]);
  const line = dialogueLines(stripInnerOs(message.text), s.roleSnapshot?.characterName || s.roleSnapshot?.name || '', true,
    normalizePureChat(message.stateSnapshot?.dialogueMode).enabled && !opening, s.roleSnapshot?.multiCharacter, sentenceSpeech.value === 'all')
    .filter(item => /[\p{L}\p{N}]/u.test(item.text))[index];
  if (!line || !Number.isInteger(index)) return;
  const { text } = line;
  if (spokenMessageId.value === message.id && spokenIndex.value === index && spokenPlaying.value) {
    speechStream?.close(); speechStream = undefined; spokenAudio.value?.pause(); spokenPlaying.value = false; return;
  }
  if (spokenMessageId.value === message.id && spokenIndex.value === index && cachedText === text && spokenUrl.value) {
    try { await spokenAudio.value?.play(); }
    catch { notify('语音未能播放，请再点一次小喇叭。'); }
    return;
  }
  spokenAudio.value?.pause(); spokenPlaying.value = false;
  if (spokenUrl.value) URL.revokeObjectURL(spokenUrl.value);
  spokenUrl.value = '';
  cachedText = text;
  spokenMessageId.value = message.id; spokenIndex.value = index;
  const epoch = ++speechEpoch;
  const valid = () => !disposed && epoch === speechEpoch && key === app.key && s.id === session.value?.id && voiceConfigurationId === session.value?.roleSnapshot?.voiceConfigurationId?.trim();
  reading.value = true;
  readingStatus.value = '';
  speechStream?.close();
  speechStream = undefined;
  try {
    if (sentenceSpeech.value === 'all' && (!voiceConfigurationId || !line.protagonist)) {
      const audio = await productRequest('/tts', 'POST', { text, voice: 'longanhuan_v3.1' });
      if (!valid()) return;
      spokenUrl.value = audio.url;
      await nextTick();
      if (valid()) await spokenAudio.value?.play();
      return;
    }
    const stream = speechStream = new VoiceStream(playing => { if(valid()) { spokenPlaying.value = playing; if(playing) readingStatus.value = ''; } });
    await stream.prepare();
    stream.setMuted(!!conversationAppearance?.value?.muted);
    const list = await productRequest('/voices');
    if (!valid()) return;
    const voice =
      list.items.find(
        (v: any) => (v.configuration_id === voiceConfigurationId || v.configuration_aliases?.includes(voiceConfigurationId)) && v.available,
      );
    if (!voice) throw new Error('这个角色的声音暂时用不了，文字聊天不受影响。');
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
      readingStatus.value = e instanceof DOMException && e.name === 'NotAllowedError' ? '浏览器不允许自动出声，点一下播放键就行，不影响聊天。' : (e as Error).message;
      if (sentenceSpeech.value === 'all') notify(e instanceof DOMException && e.name === 'NotAllowedError' ? '语音已就绪，请再点一次小喇叭播放。' : '语音播放失败：' + readingStatus.value);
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
function sentenceAudioFailed() {
  const url = spokenUrl.value;
  spokenPlaying.value = false;
  readingStatus.value = '这句没播出来，再点一次试试。';
  if (url.startsWith('blob:')) URL.revokeObjectURL(url);
  spokenUrl.value = '';
  notify(readingStatus.value);
}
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
      !last || last.id.startsWith('pending-') ||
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
  speechFocus.dispose();
  disposed = true; speechStream?.close(); speechStream = undefined; speechEpoch++;
  spokenAudio.value?.pause();
  if (spokenUrl.value) URL.revokeObjectURL(spokenUrl.value);
});
const roleDisplay = computed(() => restored.value?.roleSnapshot ?? session.value?.roleSnapshot);
const freeNoticeDismissed = ref(false);
watch([() => app.key, () => props.sessionId], () => { freeNoticeDismissed.value = false; });
const showFreeNotice = computed(() => !props.embedded && !modelWarning.value && !freeNoticeDismissed.value &&
  session.value?.kind === 'role' && (session.value.model || 'bluecatfree') === 'bluecatfree' &&
  roleDisplay.value?.freeRoleWarning);
watch([showFreeNotice, dockClearance, () => props.visible], ([shown, height, visible], _, cleanup) => {
  if (!shown || !visible || !height) return;
  const style = document.documentElement.style;
  style.setProperty('--free-notice-clearance', height + 'px');
  cleanup(() => style.removeProperty('--free-notice-clearance'));
}, { immediate: true, flush: 'post' });
const widgetScope = computed(() => (businessClient()?.account?.account_id || 'local') + ':' + props.sessionId);
const { role: messageRole, island, player: playerSource, widgets, navigation, deferShowcase, settled } =
  useConversationPlayer(() => roleDisplay.value, () => !props.embedded, () => widgetScope.value);
const compactHistoryOpen = ref(false);
const openingGap = computed(() => !!openingForEntry.value && !!session.value?.historyBefore && !session.value.messages.some(m => m.id === openingForEntry.value!.id));
const historyMessages = computed(() => restoringKey.value ? restored.value?.messages : session.value?.messages);
const compactMessages = computed(() => {
  const messages = (historyMessages.value || []).filter(m => m.role !== 'user' || m.text.trim());
  if (!props.embedded) return openingGap.value ? [openingForEntry.value!, ...messages] : messages;
  if (compactHistoryOpen.value) return messages;
  const userIndexes = messages.map((message, index) => message.role === 'user' ? index : -1).filter(index => index >= 0);
  if (userIndexes.length <= 3) return messages;
  const start = Math.max(0, userIndexes.at(-3) || 0);
  return messages.slice(start);
});
const compactHiddenCount = computed(() => (historyMessages.value?.length || 0) - compactMessages.value.length);
const innerOsAccount = () => String(businessClient()?.account?.account_id || '');
const innerOsOpen = ref<Set<string>>(new Set());
function restoreInnerOsOpen() {
  innerOsOpen.value = readInnerOsOpen(app.key, props.sessionId, innerOsAccount());
}
function toggleInnerOs(messageId: string) {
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
const pendingReply = computed<Message | undefined>(() => {
  const s = session.value;
  const rid = s?.pendingRequestId || s?.pending;
  if (!s || !rid || !active.value || app.currentSessionId !== s.id ||
      s.messages.some(m => m.role === 'assistant' && m.requestId === rid)) return;
  const progress = livePanel.value?.requestId === rid ? livePanel.value : undefined;
  if (!app.partial && !progress) return;
  const last = s.messages.slice().reverse().find(m => m.role === 'assistant');
  return { id: 'live-' + rid, requestId: rid, role: 'assistant', at: '', text: app.partial,
    stateSnapshot: { dialogueMode: s.pendingDialogueMode, variables: progress?.variables || last?.stateSnapshot?.variables,
      ...(progress?.panels.before || progress?.panels.after ? { agentPanelOutput: true,
        agentPanels: { before: progress.panels.before ?? '', after: progress.panels.after ?? '' } } : {}) } };
});
const displayMessages = computed(() => pendingReply.value ? [...compactMessages.value, pendingReply.value] : compactMessages.value);
const readableId = ref<string>();
function replyReadable(message:Message, sessionId?:string) {
  if (sessionId!==props.sessionId || !message.requestId || message.requestId!==pendingReply.value?.requestId ||
      message.id!==pendingReply.value.id || !active.value) return;
  readableId.value=message.id;
  markReply(message.requestId,'layout',message.text.length);
  if (tracingReply(message.requestId)) {
    const box=entries.value?.querySelector('article.pending')?.getBoundingClientRect();
    const view=history.value?.getBoundingClientRect();
    if (view && box && box.bottom>view.top && box.top<view.bottom) markReply(message.requestId,'visible',message.text.length);
  }
}
const showThinking = computed(() => {
  const s = session.value;
  const readable = pendingReply.value && pendingReply.value.id === readableId.value;
  return active.value && s?.pendingStartedAt && !readable &&
    !s.messages.some(m => m.role === 'assistant' && m.requestId === (s.pendingRequestId || s.pending));
});
const draftParts = computed(() => splitChatImages(app.drafts[props.sessionId] || ''));
const draft = computed({
  get: () => draftParts.value.text,
  set: (v) => { app.drafts[props.sessionId] = v; },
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
      ((app.busy && (app.deviceGeneration?.sessionId || app.currentSessionId) === props.sessionId) ||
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
    !session.value?.pending && !session.value?.pendingRequestId &&
    menu.value?.role === 'assistant' &&
    session.value?.messages.at(-1)?.id === menu.value.id,
);
const clock = ref(Date.now());
watch(() => pendingReply.value?.id, () => { readableId.value=undefined; }, {flush:'sync'});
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
const playerRewrite = ref('');
const rewriteImages = computed(() => splitChatImages(menu.value?.role === 'user' ? menu.value.text : '').imageIds);
const playerActionsAbove = ref(false);
const playerInput = ref<HTMLTextAreaElement>();
async function editPlayer() {
  if (menu.value?.role !== 'user') return;
  playerRewrite.value = splitChatImages(menu.value.text).text;
  mode.value = 'edit-player';
  await nextTick();
  playerInput.value?.focus();
}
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
      throw new Error(generationErrors.inspiration);
    }
    if (
      !Array.isArray(values) ||
      values.length !== 3 ||
      values.some(
        (value) =>
          typeof value !== 'string' || !value.trim() || value.length > 50,
      )
    )
      throw new Error(generationErrors.inspiration);
    s.choices = values.map((value: string) => value.trim());
  } catch (e) {
    if (current()) {
      inspirationError.value = (e as {code?:string})?.code === 'content_rejected' ? '' : generationErrors.inspiration;
      reportReply(e, generationErrors.inspiration);
    }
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
const shareIds=ref<string[]>([]), choosingShare=ref(false);
const shareable=computed(()=>session.value?.messages.filter(m=>!m.id.startsWith('pending-')).slice(-100) || []);
function chooseShare(){
  toolsOpen.value=false;
  shareIds.value=[];
  choosingShare.value=true;
}
async function shareConversation() {
  const s = session.value, owner = app.key;
  if (!app.businessMode || !s?.conversationId || sharing.value || !shareIds.value.length) return;
  sharing.value = true;
  try {
    const result = await productRequest('/conversations/' + s.conversationId + '/shares', 'POST', { title: s.title, message_ids: shareIds.value.slice() });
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
    sharing.value = choosingShare.value = false;
    shareIds.value=[];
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
const entryPending = computed(() => (historyLoading.value && !restoringKey.value) ||
  (app.connecting && session.value?.detailLoaded === false));
defineExpose({ openInspiration, entryPending, roleDisplay });
let entryPositioning = !props.embedded;
function readHistory() {
  entryPositioning = false;
  stick.value = false;
}
// Preserve the first visible message when an offscreen presentation frame
// resolves its real height. Bottom-following conversations keep their normal
// behavior and do not need an anchor.
let anchoring = false;
function preserveReadingPosition() {
  const container = history.value, rows = entries.value?.querySelectorAll<HTMLElement>('article[data-message-id]');
  if (anchoring || stick.value || entryPositioning || !container || !rows || !container.clientHeight) return;
  const viewport = container.getBoundingClientRect();
  let low = 0, high = rows.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (rows[mid].getBoundingClientRect().bottom <= viewport.top) low = mid + 1;
    else high = mid;
  }
  const row = rows[low];
  if (!row || !row.matches('article[data-message-id]')) return;
  const top = row.getBoundingClientRect().top - viewport.top;
  if (top >= container.clientHeight) return;
  anchoring = true;
  void nextTick(() => {
    anchoring = false;
    if (stick.value || history.value !== container || !container.contains(row)) return;
    const delta = row.getBoundingClientRect().top - container.getBoundingClientRect().top - top;
    if (Math.abs(delta) > 0.5) container.scrollTop += delta;
  });
}
function track() {
  const element = history.value;
  if (!element) return;
  const atEnd =
    element.scrollHeight - element.scrollTop - element.clientHeight <= 2;
  // Only user gestures suspend following. Removing a pending bubble or sizing
  // a static iframe may also move scrollTop; those changes are not user intent.
  if (atEnd && !entryPositioning) { stick.value = true; unseenReply.value = false; }
}
async function scroll() {
  await nextTick();
  if (menu.value?.role === 'user' && (mode.value === 'menu' || mode.value === 'edit-player')) return;
  const container = history.value;
  if (entryPositioning && container) {
    // The saved window ends before the pending turn. Follow its waiting
    // indicator until the final answer replaces it or the reader scrolls.
    if (restoringKey.value && props.entry !== 'top') {
      container.scrollTop = container.scrollHeight;
      return;
    }
    const tail = historyMessages.value?.at(-1);
    const resume = props.entry === 'reload' && (session.value?.historyBefore ||
      (historyMessages.value?.length || 0) > 1 || tail?.role === 'user' || tail?.requestId || (tail?.seq || 0) > 1);
    const last = Array.from(entries.value?.querySelectorAll<HTMLElement>('article[data-message-id]') || []).at(-1);
    const top = (props.entry === 'latest' || resume) && last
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
  menu.value = undefined;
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
  () => [session.value?.messages.at(-1)?.id, session.value?.messages.length, active.value, dockClearance.value],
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
const transcribing = ref(false);
let transcription: AbortController | undefined;
function stopTranscription() {
  transcription?.abort();
  transcription = undefined;
  transcribing.value = false;
}
watch(() => [props.sessionId, props.visible, app.key], stopTranscription, { flush: 'sync' });
onBeforeUnmount(stopTranscription);
async function sendRecording(audio: Uint8Array) {
  const s = session.value, client = businessClient(), owner = app.key;
  if (!s || !client || !props.visible || transcribing.value) return;
  const controller = transcription = new AbortController();
  transcribing.value = true;
  try {
    if (!s.conversationId) await persist();
    if (controller.signal.aborted) return;
    const result = await client.api.request<{ text: string }>(
      '/api/v1/conversations/' + encodeURIComponent(client.conversation(s).id) + '/transcribe',
      'POST', { audio: opusBase64(audio) }, uid(), controller.signal,
    );
    if (controller.signal.aborted) return;
    const text = typeof result?.text === 'string' ? result.text.trim() : '';
    if (!text) throw new Error('没有识别到语音，请再试一次。');
    const previous = splitChatImages(app.drafts[s.id] || '');
    const recovered = encodeChatImages(previous.text && previous.text !== text ? previous.text + '\n' + text : text, previous.imageIds);
    if (app.busy || s.pending || s.pendingRequestId || app.connecting || !navigator.onLine || text.length > CHAT_INPUT_LIMIT) {
      app.drafts[s.id] = recovered;
      notify(text.length > CHAT_INPUT_LIMIT ? '录音文字超过 800 字，已放入输入框，请分段发送。' : '录音已转为文字，已放入输入框。');
      return;
    }
    transcribing.value = false;
    if (await submitText(text, false) === false && owner === app.key) app.drafts[s.id] = recovered;
    // A rejected text turn restores its input. Keep the separate typed draft alongside it.
    if (owner === app.key && app.drafts[s.id] === text) app.drafts[s.id] = recovered;
  } catch (error) {
    if (!controller.signal.aborted) report(error);
  } finally {
    if (transcription === controller) {
      transcription = undefined;
      transcribing.value = false;
    }
  }
}
let moderator: ReturnType<typeof inputModerator> | undefined;
let checkingInput = false;
function resetModerator() { moderator?.stop(); moderator = undefined; }
watch(() => app.key, resetModerator, { flush:'sync' });
onBeforeUnmount(resetModerator);
function moderationClient() {
  const client = businessClient();
  if (!client) throw new Error('内容检测暂时不可用，请稍后重新发送。');
  const checker = moderator ??= inputModerator(() => client.read('/moderation/token'), data =>
    client.api.request('/api/v1/moderation/report','POST',data));
  const conversation = session.value?.conversationId;
  return {
    async check(...args: Parameters<typeof checker.check>) {
      try { return await checker.check(...args); }
      catch (error) {
        if ((error as {code?:string})?.code==='content_rejected' && conversation && client===businessClient())
          rememberBlock(client.account.account_id,conversation);
        throw error;
      }
    },
  };
}
async function submitText(text: string, clearDraft: boolean, options: { promptHint?: string; replaceId?: string; moderated?: boolean | string[] } = {}) {
  const s = session.value;
  if (clearDraft) text = splitChatImages(text).text.trim();
  if (!s || (!text.trim() && !options.promptHint) || transcribing.value || app.busy || s.pending || s.pendingRequestId || (historyLoading.value && !s.historyLoaded)) return;
  if (!app.authenticated) {
    app.authOpen = true;
    return;
  }
  if (app.connecting) return;
  if (!navigator.onLine) {
    app.currentSessionId = s.id;
    notify('连接断了，这次没发出去，内容还在输入框。');
    app.drafts[s.id] = text;
    return;
  }
  const quote = confirmedQuote(s);
  if (!quote) return false;
  if (app.capabilities.input_moderation && text.trim()) {
    const client = businessClient(), owner = app.key, originalDraft = draft.value;
    if (!client || checkingInput) return;
    checkingInput = true;
    const checker = moderationClient();
    try {
      const {text:plain,imageIds} = splitChatImages(text);
      text = encodeChatImages(await checker.check(plain, hits => { options = {...options, moderated:hits}; }),imageIds);
    } catch (error) {
      if (!disposed && owner === app.key && s === session.value)
        notify((error as {code?:string})?.code === 'content_rejected'
          ? '哎呀被拒绝了~建议老师换种说法哟~' : '内容检测暂时不可用，请稍后重新发送。');
      return;
    } finally { checkingInput = false; }
    if (disposed || owner !== app.key || s !== session.value || app.busy || s.pending || s.pendingRequestId || (clearDraft && draft.value !== originalDraft)) return;
  }
  if (s.audio) {
    const owner = app.key;
    await prepareSound();
    if (disposed || owner !== app.key || s !== session.value || app.busy || s.pending || s.pendingRequestId) return;
  }
  const owner = app.key, previousAnswer = s.messages.filter(m => m.role === 'assistant').at(-1)?.id;
  const original = app.drafts[s.id];
  let submitted = false;
  await sendMessage(s, text, undefined, {...options, quote, onReady() {
    if (disposed || owner !== app.key || s !== session.value || !props.visible ||
        (clearDraft && original !== app.drafts[s.id])) return false;
    submitted = true;
    if (clearDraft) app.drafts[s.id] = '';
    s.choices = [];
    closeInspiration(false);
    quick.value = false;
    toolsOpen.value = false;
    entryPositioning = false;
    menu.value = undefined;
    stick.value = true;
  }});
  if (!submitted) return false;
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
  const row = entries.value?.querySelector<HTMLElement>(`article[data-message-id="${CSS.escape(m.id)}"]`);
  const oldTop = row?.getBoundingClientRect().top;
  menu.value = menu.value?.id === m.id && mode.value === 'menu' ? undefined : m;
  mode.value = 'menu';
  if (!menu.value) return;
  // Expanding actions is a reading interaction, including keyboard/frame
  // activation. Reveal only the toolbar, never jump to the latest reply.
  readHistory();
  await nextTick();
  if (menu.value?.id !== m.id || mode.value !== 'menu') return;
  const container = history.value;
  const toolbar = container?.querySelector<HTMLElement>('.message-inline-actions');
  if (!container || !toolbar) return;
  const viewport = container.getBoundingClientRect();
  const bounds = toolbar.getBoundingClientRect();
  const inset = 14;
  const availableBottom = viewport.bottom - (props.embedded ? 0 : dockClearance.value);
  if (m.role === 'user' && row && oldTop !== undefined) {
    playerActionsAbove.value = (row.querySelector('.xyuno-prose') || row).getBoundingClientRect().bottom + toolbar.offsetHeight + 2 > availableBottom;
    await nextTick();
    if (menu.value?.id === m.id) container.scrollTop += row.getBoundingClientRect().top - oldTop;
    return;
  }
  if (bounds.bottom > availableBottom - inset)
    container.scrollTop += bounds.bottom - availableBottom + inset;
  else if (bounds.top < viewport.top + inset)
    container.scrollTop += bounds.top - viewport.top - inset;
}
async function presentationResized(reason?: 'after-toggle' | 'layout', messageId?: string) {
  if (reason !== 'after-toggle') preserveReadingPosition();
  await scroll();
  if (reason !== 'after-toggle' || !messageId) return;
  await nextTick();
  const container = history.value;
  const message = entries.value?.querySelector<HTMLElement>(`article[data-message-id="${CSS.escape(messageId)}"]`);
  if (!container || !message) return;
  const viewport = container.getBoundingClientRect();
  const bounds = message.getBoundingClientRect();
  const inset = 14;
  const availableBottom = viewport.bottom - (props.embedded ? 0 : dockClearance.value);
  if (bounds.bottom > availableBottom - inset) {
    container.scrollTop = Math.min(container.scrollHeight - container.clientHeight,
      container.scrollTop + bounds.bottom - availableBottom + inset);
  }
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
        : menu.value?.role === 'user' ? splitChatImages(text).text : text,
    );
  } catch {
    notify('浏览器未允许复制，可选中文字复制哦～');
  }
  menu.value = undefined;
}
async function submitRewrite() {
  const target = menu.value;
  if (target?.role !== 'user' || (!playerRewrite.value.trim() && !rewriteImages.value.length) || app.busy) return;
  const text = encodeChatImages(playerRewrite.value.trim(), rewriteImages.value);
  await submitText(text, false, { replaceId: target.id });
}
async function undo() {
  if (!session.value || !menu.value || writeBlocked.value) return;
  try {
    await rollback(session.value, menu.value.id);
    menu.value = undefined;
  } catch (e) {
    report(e);
  }
}
let regenerationOperation = 0;
let candidateStop: { sessionId:string; key:string } | undefined;
const regenerationPhase = ref<'confirm' | 'generating' | 'saving' | 'complete'>('confirm');
const regenerating = computed(() => ['generating', 'saving'].includes(regenerationPhase.value));
type RegenerationCandidate = { id?: string; index: number; text: string; edits: string[] };
const candidatePreview = ref<RegenerationCandidate>();
const regenerationCandidates = ref<RegenerationCandidate[]>([]);
const originalAnswer = ref<RegenerationCandidate>({ index: -1, text: '', edits: [] });
const previewingOriginal = ref(true);
const selectedVersion = computed(() => previewingOriginal.value ? originalAnswer.value : candidatePreview.value);
const originalTexts = computed(() => replyTextParts(selectedVersion.value?.text || '').map(part => part.text));
const edited = computed(() => {
  const version = selectedVersion.value;
  return !!version && originalTexts.value.some((text, index) => text !== version.edits[index]);
});
const canAdopt = computed(() => !!selectedVersion.value && (!previewingOriginal.value || edited.value)
  && (!edited.value || selectedVersion.value.edits.some(text => text.trim())));
function editableVersion(text: string, index: number, id?: string): RegenerationCandidate {
  return { id, index, text, edits: replyTextParts(text).map(part => part.text) };
}
function previewCandidate(candidate: RegenerationCandidate) {
  if (regenerationPhase.value === 'saving') return;
  candidatePreview.value = candidate; previewingOriginal.value = false;
}

function candidates() {
  if (!session.value || !menu.value || !canResay.value) return;
  regenerationOperation++;
  regenerationPhase.value = 'confirm';
  mode.value = 'candidates';
  rewrite.value = ''; candidatePreview.value = undefined;
  regenerationCandidates.value = []; originalAnswer.value = editableVersion(menu.value.text, -1); previewingOriginal.value = true;
  // Touch users choose which text to edit; opening a preview must not summon
  // the software keyboard or select the rewrite field ahead of the reply.
  if (matchMedia('(hover: hover) and (pointer: fine)').matches)
    void nextTick(() => document.querySelector<HTMLInputElement>('.message-dialog input')?.focus());
}
async function rewriteCandidate() {
  if (!session.value || !menu.value || !canResay.value || regenerating.value || app.busy)
    return;
  const operation = regenerationOperation;
  const message = menu.value, sessionId = props.sessionId, owner = app.key;
  const valid = () => !disposed && operation === regenerationOperation && owner === app.key && props.sessionId === sessionId && menu.value === message && mode.value === 'candidates';
  const quote = confirmedQuote(session.value, true);
  if (!quote) return;
  regenerationPhase.value = 'generating';
  try {
    let instruction = rewrite.value.trim(), moderated: boolean | string[] = false;
    if (instruction && app.capabilities.input_moderation) {
      instruction = await moderationClient().check(instruction, hits => { moderated = hits; });
      if (!valid()) return;
      if (app.busy) { regenerationPhase.value='confirm'; return; }
    }
    const key=uid();
    candidateStop={sessionId,key};
    const candidateId = await generateCandidates(session.value, message, instruction, moderated, quote, key);
    if (valid()) {
      if (candidateId === false) { regenerationPhase.value='confirm'; return; }
      const index = candidateId ? message.candidateIds?.indexOf(candidateId) ?? -1 : (message.candidates?.length || 0) - 1;
      const text = message.candidates?.[index];
      if (index < 0 || !text?.trim()) throw new Error(generationErrors.version);
      const candidate = editableVersion(text, index, candidateId);
      regenerationCandidates.value.push(candidate); previewCandidate(candidate);
      regenerationPhase.value = 'confirm';
    }
  } catch (e) {
    if (valid()) {
      reportReply(e);
      regenerationPhase.value = 'confirm';
    }
  } finally {
    if (operation===regenerationOperation) candidateStop=undefined;
  }
}
async function adoptCandidate() {
  const preview = selectedVersion.value, target = session.value, message = menu.value;
  if (!canAdopt.value || !preview || !target || !message || regenerating.value || app.busy) return;
  const operation = regenerationOperation, owner = app.key;
  regenerationPhase.value = 'saving';
  try {
    const index = preview.id ? message.candidateIds?.indexOf(preview.id) ?? -1 : preview.index;
    if (preview.id && index < 0) throw new Error(generationErrors.version);
    const edits = edited.value ? preview.edits.slice() : undefined;
    if (edits && app.capabilities.input_moderation) {
      const checker = moderationClient();
      for (const [i, part] of edits.entries()) {
        edits[i] = await checker.check(part);
        if (disposed || operation !== regenerationOperation || owner !== app.key ||
            session.value !== target || menu.value !== message) return;
      }
    }
    await selectCandidate(target, message, index, edits);
    if (!disposed && operation === regenerationOperation && owner === app.key) { regenerationPhase.value = 'complete'; menu.value = undefined; }
  } catch (error) {
    if (!disposed && operation === regenerationOperation && owner === app.key) { reportReply(error); regenerationPhase.value = 'confirm'; }
  }
}
const stopPrompt = shallowRef<{ sessionId: string; key?: string; candidate: boolean }>();
const replyKey = computed(() => session.value?.pendingRequestId ||
  (app.deviceGeneration?.sessionId === props.sessionId ? app.deviceGeneration.key : undefined));
function requestStop() {
  if (active.value) stopPrompt.value = { sessionId: props.sessionId, key: replyKey.value, candidate: false };
}
// A completion, room switch or new request invalidates the open decision.
watch([() => props.sessionId, () => props.visible, () => app.key, active, replyKey, regenerationPhase],
  () => { stopPrompt.value = undefined; }, { flush: 'sync' });
function confirmStop() {
  const target = stopPrompt.value;
  stopPrompt.value = undefined;
  if (!target || target.sessionId !== props.sessionId) return;
  if (target.candidate) {
    if (candidateStop?.key === target.key && regenerationPhase.value === 'generating') finishMessageDialog();
  } else if (active.value && target.key === replyKey.value) {
    cancelGeneration(target.sessionId, target.key);
  }
}
function closeMessageDialog() {
  if (regenerationPhase.value === 'generating' && candidateStop) {
    stopPrompt.value = { ...candidateStop, candidate: true };
    return;
  }
  finishMessageDialog();
}
function finishMessageDialog() {
  if (regenerationPhase.value === 'saving') return;
  const generating = regenerationPhase.value === 'generating';
  regenerationOperation++;
  menu.value = undefined;
  regenerationPhase.value = 'confirm';
  if (generating && candidateStop) cancelGeneration(candidateStop.sessionId,candidateStop.key);
  candidateStop=undefined;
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
    if (current()) reportReply(e, generationErrors.polish);
  } finally {
    if (current()) polishing.value = false;
  }
}
async function remember() {
  const s = session.value;
  if (!s || !menu.value || writeBlocked.value) return;
  const m = menu.value, owner = app.key;
  try { await ensureSessionMemories(s); } catch (e) { report(e); return; }
  if (owner !== app.key || s !== session.value || writeBlocked.value) return;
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
watch([session, () => props.sessionId, () => app.key, () => props.visible, () => app.connecting, restoringKey], (_, __, cleanup) => {
  historyEpoch++;
  restored.value = undefined;
  historyLoading.value = false;
  historyIssue.value = '';
  const s = session.value;
  const needsBeginning = !props.embedded && props.entry === 'top' && !!s?.historyBefore;
  if (!s || !app.businessMode || app.connecting || !props.visible || (s.historyLoaded && !needsBeginning)) return;
  if ((s.pending || s.pendingRequestId) && !restoringKey.value) return;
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
    <template v-if="visible">
      <ConversationIsland v-if="island" :key="widgetScope" :presentation="island" />
      <ConversationSessionWidget v-for="widget in widgets" :key="widgetScope + ':' + widget.kind"
        :scope="widgetScope" :widget="widget" @settled="settled(widget.kind)" />
    </template>
    <ConversationNavigation v-if="visible && navigation" :key="widgetScope" :history="history" :messages="compactMessages" @reading="readHistory" />
    <ConversationMusicPlayer v-if="visible && playerSource" :key="app.key + ':' + session.id + ':legacy'"
      :source="playerSource" :css="roleDisplay?.presentation?.css" :clearance="dockClearance"/>
    <div
      ref="history"
      class="conversation-history"
      :style="!embedded ? { paddingBottom: dockClearance + 'px' } : undefined"
      :class="{ 'has-pending': active }"
      role="log"
      aria-label="对话记录"
      @scroll="track"
      @wheel.passive="event => { if (event.deltaY) readHistory(); }"
      @touchmove.passive="readHistory"
      @keydown.up="readHistory" @keydown.page-up="readHistory" @keydown.home="readHistory"
    >
      <div ref="entries" v-bind="anchor('list')" class="conversation-entries">
      <div v-if="!embedded" class="conversation-ai-disclosure"><Icon name="sparkles" :size="13" /><span>该内容由 AI 生成</span></div>
      <ConversationAuthorNote v-if="!embedded" :text="roleDisplay?.authorNote" />
      <button v-if="historyIssue" class="quiet" @click="loadHistory(!!session.historyLoaded)">重新加载聊天记录</button>
      <button v-if="session.historyLoaded && session.historyBefore && !openingGap" class="quiet compact-history-more" :disabled="historyLoading" @click="loadHistory(true)">{{ historyLoading ? '正在加载…' : '查看更早消息' }}</button>
      <p v-else-if="historyLoading" role="status">正在加载对话记录…</p>
      <button v-if="embedded && compactHiddenCount > 0 && !compactHistoryOpen" class="quiet compact-history-more" @click="compactHistoryOpen = true">查看更多 · 之前 {{ compactHiddenCount }} 条</button>
      <ConversationMessages
        :session-id="session.id"
        :visible="visible"
        :defer-showcase="visible && deferShowcase"
        :collapsible-showcase="widgets.length > 0"
        :key="app.key + ':' + session.id"
        @readable="replyReadable" :messages="displayMessages" :live-id="pendingReply?.id" :role="messageRole" :title="session.title" :user-name="restored?.playerDisplayName || session.playerDisplayName || app.data.profile.name || '你'" :player="app.data.masks.find(mask => mask.id === session?.maskId)"
        :gap-before-id="openingGap ? session.messages[0]?.id : undefined"
        :pure-chat="restored?.chatOptions ?? session.chatOptions"
        :inner-os-enabled="(restored?.innerOs ?? session.innerOs) !== false"
        :busy="app.busy" :inner-os-open="innerOsOpen" :selected-id="mode === 'menu' ? menu?.id : undefined"
        :editing-id="mode === 'edit-player' ? menu?.id : undefined"
        :speech="sentenceSpeech" :speech-message-id="spokenMessageId" :speech-index="spokenIndex" :speech-state="spokenPlaying ? 'playing' : reading ? 'loading' : ''"
        @speak="readSentence"
        @menu="openMenu" @resized="presentationResized" @reading="readHistory" @toggle-os="toggleInnerOs"
      >
        <template #history-gap><button class="quiet compact-history-more" :disabled="historyLoading" @click="loadHistory(true)">{{ historyLoading ? '正在加载…' : '查看更早消息' }}</button></template>
        <template #player-editor>
          <form class="player-message-editor" @click.stop @keydown.esc.stop.prevent="menu = undefined" @submit.prevent="submitRewrite">
            <Prose v-if="rewriteImages.length" :text="encodeChatImages('', rewriteImages)" semantic />
            <small v-if="quoteLabel(session.model,{operation:'replace',showPrice:false})">{{ quoteLabel(session.model,{operation:'replace',showPrice:false}) }}</small>
            <textarea ref="playerInput" v-model="playerRewrite" aria-label="玩家消息" maxlength="800" rows="3" :required="!rewriteImages.length" />
            <div class="player-edit-footer">
              <small>发送后会从这条消息重新开始对话。</small>
              <button type="button" class="button quiet" @click="menu = undefined">取消</button>
              <button type="submit" class="button primary" :disabled="(!playerRewrite.trim() && !rewriteImages.length) || app.busy">发送</button>
            </div>
          </form>
        </template>
        <template #actions>
          <div class="message-inline-actions" :class="{ 'above-player': menu?.role === 'user' && playerActionsAbove }" role="toolbar" aria-label="消息操作" @click.stop>
            <button v-if="menu?.role === 'user'" type="button" class="xyuno-message-edit" aria-label="改写消息" title="改写消息" :disabled="app.busy || !!session.pendingRequestId" @click="editPlayer"><Icon name="edit" :size="18" /></button>
            <button v-else type="button" class="xyuno-message-regenerate" aria-label="重说" title="重说" :disabled="app.busy || !canResay" @click="candidates"><Icon name="retry" :size="18" /></button>
            <button type="button" aria-label="回溯" title="回溯" :disabled="writeBlocked" @click="mode = 'rollback'"><Icon name="history" :size="18" /></button>
            <button type="button" aria-label="复制" title="复制" @click="copy"><Icon name="copy" :size="18" /></button>
            <button type="button" aria-label="记住这件事" title="记住这件事" :disabled="writeBlocked" @click="remember"><Icon name="brain" :size="18" /></button>
          </div>
        </template>
      </ConversationMessages>
      <article v-if="showThinking" class="message assistant pending" data-xyuno-role="assistant">
        <ThinkingIndicator :key="session.pendingRequestId || session.id" :phrases="roleDisplay?.thinkingPhrases" :timeout="waitingAge >= 30000 || waitingLabel === '超时'" :reduced="app.data.preferences.reducedMotion" />
      </article>
      <p v-if="session.replyStopped && !active" class="recovery-notice" role="status">已停止</p>
      </div>
    </div>
    <button v-if="unseenReply" type="button" class="new-reply-notice button" :style="!embedded ? { position: 'absolute', bottom: dockClearance + 'px', zIndex: 2 } : undefined" @click="showLatestReply">有新回复 · 查看<Icon name="down" :size="18" /></button>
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
      <div v-if="modelWarning" class="chat-quote" role="status">
        <span>原模型已下架或暂不可用，切换模型即可继续对话。</span>
        <button v-if="!embedded" type="button" :disabled="session.detailLoaded === false" @click="emit('switchModel')">切换模型</button>
        <button v-else type="button" @click="navigate(session.kind === 'role' ? 'chatRoom' : 'reader', session.id)">打开会话</button>
      </div>
      <div v-if="showFreeNotice" class="free-role-notice">
        <p role="status">该角色卡设定丰富，<strong>蓝色猫猫 Free</strong> 可能会遗失细节、影响风味哦～<small>（其他模型不受影响）</small></p>
        <button type="button" aria-label="关闭免费模型提示" @click="freeNoticeDismissed = true"><Icon name="close" :size="16" /></button>
      </div>
      <ConversationComposerBar ref="composerBar" :connecting="app.connecting || !app.authenticated" @truncated="notify('字数超了（最多 800 字），拆成两段发哦～')" v-model="draft" :quick-input="!embedded || app.data.preferences.quickInput" :quick="quick" :tools-open="toolsOpen" :inspiration-open="inspirationOpen" :active="active" :polishing="polishing" :embedded="embedded" :busy="transcribing || app.busy || (historyLoading && !session.historyLoaded)" :pending="!!session.pending || !!session.pendingRequestId"
        :voice-input="false" :transcribing="transcribing" @recorded="sendRecording" @feedback="notify"
        @send="send" @enter="enter" @quick="toggleQuick" @tools="toggleTools" @inspire="openInspiration" @polish="polish" :context-id="app.key + sessionId" @stop="requestStop">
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
          >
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
          class="composer-quick-sheet reader-tools-surface glass"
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
        <section v-if="toolsOpen" class="composer-tools-sheet composer-quick-sheet reader-tools-surface glass" :class="{ 'reader-command-sheet': commandsOpen }" aria-label="快捷工具栏面板" tabindex="-1">
          <header class="inspiration-heading"><strong>{{ commandsOpen ? '指令助手' : '快捷工具栏' }}</strong><button type="button" class="icon-button" aria-label="关闭快捷工具栏" @click="toolsOpen = false"><Icon name="close" :size="17" /></button></header>
          <ReaderCommands v-if="commandsOpen" :disabled="app.busy || !!session.pending || !!session.pendingRequestId" @use="promptHint => submitText(draft, true, { promptHint })" />
          <div v-else class="composer-tool-grid conversation-tool-grid">
            <button type="button" @click="commandsOpen = true"><span><Icon name="feather" :size="14" />指令助手</span></button>
            <button type="button" :disabled="!app.businessMode || !session.conversationId || !shareable.length || !!session.pending || !!session.pendingRequestId || sharing" @click="chooseShare"><span><Icon name="external" :size="14" />{{ sharing ? '分享中…' : '分享' }}</span></button>
          </div>
        </section>
      </Transition>
    </div>
    </div>
    <audio v-if="spokenUrl" ref="spokenAudio" :src="spokenUrl" :muted="conversationAppearance?.muted" :controls="!!readingStatus && !reading" :hidden="!readingStatus || reading" aria-label="单句台词语音" @playing="spokenPlaying = true; readingStatus = ''" @pause="spokenPlaying = false" @ended="spokenPlaying = false" @error="sentenceAudioFailed" />
    <Teleport to="body">
      <div v-if="choosingShare" class="modal-scrim" @click.self="!sharing && (choosingShare=false)" @keydown.esc="!sharing && (choosingShare=false)">
        <section role="dialog" aria-modal="true" aria-label="分享对话片段" class="dialog glass stack share-choices">
          <h2>分享对话片段</h2>
          <p class="muted">仅将选中的消息和标题保存到服务器。持有链接的玩家可以查看，撤回后链接失效。</p>
          <div class="toolbar"><button class="quiet" :disabled="sharing" @click="shareIds=shareable.map(m=>m.id)">全选</button>
            <button class="quiet" :disabled="sharing" @click="shareIds=[]">清空</button></div>
          <div class="stack share-choices-list">
            <label v-for="message in shareable" :key="message.id">
              <input v-model="shareIds" type="checkbox" :disabled="sharing" :value="message.id">
              <span><b>{{message.role==='user'?'我':'角色'}}</b> {{ plainProse(message.text) }}</span>
            </label>
          </div>
          <div class="toolbar">
            <button class="button quiet" :disabled="sharing" @click="choosingShare=false">取消</button>
            <button class="button primary" :disabled="sharing || !shareIds.length" @click="shareConversation">分享 {{ shareIds.length }} 条</button>
          </div>
        </section>
      </div>
    </Teleport>
    <Teleport to="body"
      ><div
        v-if="menu && mode !== 'menu' && mode !== 'edit-player'"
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
              ><button class="button danger" :disabled="writeBlocked" @click="undo">确认回溯</button>
            </div></template
          ><template v-else>
            <div class="regeneration-body">
            <div class="candidate-versions" role="group" aria-label="本次回答版本">
              <button type="button" :aria-pressed="previewingOriginal" :disabled="regenerationPhase === 'saving'" @click="previewingOriginal = true">上一版本</button>
              <button v-for="(candidate, index) in regenerationCandidates" :key="candidate.id || candidate.index" type="button" :aria-pressed="!previewingOriginal && candidatePreview === candidate" :disabled="regenerationPhase === 'saving'" @click="previewCandidate(candidate)">候选 {{ index + 1 }}</button>
            </div>
            <section class="candidate-preview" aria-label="回复编辑" :aria-busy="regenerationPhase === 'generating'">
              <div class="candidate-preview-text">
                <ReplyTextEditor v-if="selectedVersion" v-model="selectedVersion.edits" :disabled="regenerating" />
              </div>
            </section>
            <form v-validate class="regeneration-controls" @submit.prevent="rewriteCandidate">
              <div class="regeneration-input-row"><input v-model="rewrite" aria-label="改写要求" maxlength="100" :disabled="regenerating" placeholder="希望它更温柔一点，或换种表达…" /><button type="submit" class="regeneration-rewrite" :disabled="regenerating || app.busy || !canResay || !app.authenticated">改写</button></div>
              <small v-if="quoteLabel(session.model,{operation:rewrite.trim()?'rewrite':'candidate'})">{{ quoteLabel(session.model,{operation:rewrite.trim()?'rewrite':'candidate'}) }}。切换和采用已有候选不扣电。{{ chatBillNotice.session===sessionId ? chatBillNotice.message : '' }}</small>
              <button type="submit" class="button regeneration-again" :disabled="regenerating || app.busy || !canResay || !app.authenticated">{{ regenerationPhase === 'generating' ? '正在生成' : '再生成候选' }}</button>
            </form>
            </div>
            <div class="regeneration-actions"><button type="button" class="button" :disabled="regenerationPhase === 'saving'" @click="closeMessageDialog">取消</button><button type="button" class="button primary" :disabled="!canAdopt || regenerating || app.busy || !app.authenticated" @click="adoptCandidate">{{ regenerationPhase === 'saving' ? '正在保存' : '采用' }}</button></div>
          </template
          >
        </section>
      </div></Teleport
    >
    <Teleport to="body">
      <div v-if="stopPrompt" class="modal-scrim stop-scrim" @keydown.esc.stop.prevent="stopPrompt = undefined">
        <section class="dialog glass stop-dialog" role="dialog" aria-modal="true" aria-label="主动终止" aria-describedby="stop-generation-warning">
          <header>
            <h2>主动终止</h2>
            <button type="button" class="icon-button" aria-label="关闭终止提示" @click="stopPrompt = undefined"><Icon name="close" :size="18" /></button>
          </header>
          <p id="stop-generation-warning">老师请三思，请求已发出，现在终止生成仍可能扣费，建议稍等。</p>
          <div class="stop-actions">
            <button type="button" class="button" @click="confirmStop">确认终止</button>
            <button type="button" class="button primary" @click="stopPrompt = undefined">我再等等</button>
          </div>
        </section>
      </div>
    </Teleport>
  </section>
</template>
<style scoped>
.modal-scrim.stop-scrim { z-index: calc(var(--z-modal) + 2); padding: 22px; }
.dialog.glass.stop-dialog { width: min(100%, 400px); padding: 20px; border-radius: 26px; }
.stop-dialog header { display: flex; align-items: center; justify-content: space-between; }
.stop-dialog h2 { margin: 0; font: 600 var(--text-20, 20px)/1.4 var(--serif); }
.stop-dialog .icon-button { margin: -6px -10px -6px 0; color: var(--muted); }
.stop-dialog p { margin: 14px 0 22px; font: 400 var(--text-15, 15px)/1.8 var(--serif); color: var(--muted); }
.stop-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.stop-actions .button { min-height: 46px; padding: 8px 4px; font: 600 var(--text-16, 16px)/1.4 var(--serif); }
.free-role-notice {
  display: flex; align-items: center; gap: 4px; max-width: 900px; margin: 0 auto 7px;
  padding: 7px 0 7px 12px; border-radius: 14px; border: 1px solid var(--line);
  background: color-mix(in srgb, var(--paper) 90%, transparent);
  color: var(--ink); backdrop-filter: blur(14px);
}
.free-role-notice p { flex: 1; margin: 0; font: 400 13px/1.55 var(--serif); }
.free-role-notice strong { color: var(--accent); font-weight: 600; white-space: nowrap; }
.free-role-notice small { display: inline-block; font-size: 11px; color: var(--muted); }
.free-role-notice button {
  display: grid; place-items: center; flex: none; width: 44px; min-height: 44px;
  border: 0; background: transparent; color: inherit; cursor: pointer;
}
.chat-quote button{flex:none;font:inherit;font-weight:600;color:inherit;border:1px solid currentColor;border-radius:16px;padding:7px 10px;background:transparent;cursor:pointer}
.chat-quote{display:flex;align-items:center;gap:10px;justify-content:space-between;font-size:13px;line-height:1.45;padding:6px 10px;background:var(--surface-solid,#fff);color:var(--ink,inherit);border-radius:10px}
.has-story-background { position: relative; isolation: isolate; }
.share-choices-list { max-height:42dvh; overflow:auto; overscroll-behavior:contain; }
.share-choices-list label { display:flex; gap:10px; align-items:flex-start; line-height:1.6; overflow-wrap:anywhere; }
.share-choices-list input { flex:none; width:18px; height:18px; accent-color:var(--accent); }
.share-choices-list b { color:var(--accent); }
</style>

<style scoped>
.modal-scrim.regeneration-scrim { padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px); align-items: center; }
/* Failure notifications must remain readable while the original answer stays
   open in the regeneration dialog. They must not block its controls. */
:global(body:has(.regeneration-scrim) .universe-shell .toast-message) { z-index: calc(var(--z-modal) + 1); pointer-events: none; }
.dialog.message-dialog.regeneration-dialog { align-self: center; margin: 0; width: min(92%, 420px); max-height: min(82dvh, calc(var(--app-viewport-height, 100dvh) - 24px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))); padding: 16px; border-radius: 23px; display: flex; flex-direction: column; gap: 12px; overflow: hidden; }
.regeneration-dialog > .toolbar { flex: none; justify-content: space-between; gap: 8px; }
.regeneration-dialog > .toolbar .icon-button { width: 44px; height: 44px; }
.regeneration-dialog h2 { margin: 0; font-size: var(--text-17); font-weight: 500; }
.regeneration-body { display: grid; grid-template-rows: auto minmax(6em, 1fr) auto; gap: 12px; flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 4px 0; }
.candidate-versions { display: flex; flex-wrap: wrap; flex: none; gap: 8px; max-height: 20dvh; overflow-y: auto; }
.candidate-versions button { flex: none; min-height: 36px; border: 0; border-radius: 0; background: transparent; color: var(--muted); padding: 0 8px; font: 500 var(--text-13)/1.5 var(--serif); }
.candidate-versions button[aria-pressed='true'] { color: var(--ink); box-shadow: inset 0 -1px var(--accent); }
.candidate-preview { display: flex; flex-direction: column; min-height: 0; flex: 0 1 auto; border: 1px solid var(--line); border-radius: 13px; background: var(--soft); overflow: hidden; }
.candidate-preview-text { min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 10px 12px; font-size: var(--text-13); line-height: 1.9; }
.regeneration-controls { display: grid; gap: 8px; flex: none; min-width: 0; }
.regeneration-input-row { display: flex; align-items: center; min-width: 0; min-height: 44px; border: 1px solid var(--line); border-radius: 11px; background: var(--surface); padding: 0 12px; }
.regeneration-input-row input { flex: 1; min-width: 0; border: 0; background: transparent; box-shadow: none; padding: 0; font-size: var(--text-13); }
.regeneration-rewrite { flex: none; min-width: 44px; min-height: 44px; padding: 0 0 0 8px; color: var(--accent); background: transparent; border: 0; border-radius: 0; font-size: var(--text-13); font-weight: 500; }
.regeneration-dialog .button { height: 36px; min-height: 36px; padding-block: 0; border-radius: 11px; font-size: var(--text-13); font-weight: 500; }
.regeneration-dialog .button:not(.primary) { background: transparent; border: 1px solid var(--line); box-shadow: none; color: var(--ink); }
.regeneration-actions { display: flex; flex: none; gap: 8px; padding-block: 4px; }
.regeneration-actions .button { flex: 1; }
.regeneration-controls .form-error { margin: 0; font-size: var(--text-13); max-height: 4em; overflow: auto; }
</style>
