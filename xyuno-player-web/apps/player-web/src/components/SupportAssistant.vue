<script setup lang="ts">
import { ticketRefreshPath } from '../services/visible-refresh';
import { v1Features } from '../services/v1-availability';
import { refreshMessageUnread, watchSocialPage } from '../services/message-unread';
import { browserSessionHeaders, usesBrowserSession, sessionRevoked } from '../../../../packages/web-shared/src/services/browser-session';
import BackButton from '../../../../packages/web-shared/src/components/BackButton.vue';
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue';
import {
  Plus,
  X,
  Image,
  BookOpen,
  Ticket,
  Trash2,
  Pencil,
  Clock,
  Diamond,
  CircleAlert,
  LoaderCircle,
} from '@lucide/vue';
import {
  app,
  back,
  navigate,
  businessClient,
  uploadPortrait,
  uid,
} from '../../../../packages/web-shared/src/store';
import {
  productRequest,
  type ProductRow,
} from '../../../../packages/web-shared/src/services/product';
import logo from '../../../../packages/web-shared/src/assets/brand/standard-logo-128.webp?inline';
import Icon from '../../../../packages/web-shared/src/components/Icon.vue';
import Prose from '../../../../packages/web-shared/src/components/Prose.vue';
import { playerFetch } from '../../../../packages/web-shared/src/services/player-platform';
import { appPath } from '../../../../packages/web-shared/src/paths';
import { assistantReply, awaitAssistantReply, supportHistory } from '../services/support-assistant';
import { supportReplyText } from '../../../../packages/contracts/runtime/support-reply.mjs';
import '../../../../packages/web-shared/src/styles/conversation-composer.css';
import '../styles/support-chat.css';

const root = ref<HTMLElement>();
const messageMenu = ref<string>(''),
  copyStatus = ref('');
async function copyMessage(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    copyStatus.value = '已复制';
  } catch {
    copyStatus.value = '复制不可用，请选中文字复制。';
  }
}
function enterMessage(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    send();
  }
}
type Attachment = { id: string; url: string; dedicated?:boolean; ticket?:string; message?:string; expires?:string };
const videos = new Set<string>();
const blobs = new Set<string>();
const uploadingKeys = new WeakMap<File,string>();
function release(url:string) {
  videos.delete(url);
  if (blobs.delete(url)) URL.revokeObjectURL(url);
}
function savedAttachment(asset:Attachment) {
  return { id:asset.id,url:'',dedicated:asset.dedicated,ticket:asset.ticket,message:asset.message,expires:asset.expires };
}
const pageImages = new AbortController();
let ticketImages = new AbortController();
async function attachmentUrl(asset: Attachment, ticketView = false) {
  if (!valid()) throw new Error('登录状态已变化。');
  const signal = AbortSignal.any([AbortSignal.timeout(30000), pageImages.signal,
    ...(ticketView ? [ticketImages.signal] : [])]);
  const params = new URLSearchParams({content:'1'});
  if (asset.ticket && asset.message) {
    params.set('ticket_id',asset.ticket);
    params.set('message_id',asset.message);
  }
  // Resolve old uploads through the authenticated media route too. A signed
  // preview URL may have expired by the time a WebView reopens the thread.
  const id = encodeURIComponent(asset.id);
  const path = asset.dedicated
    ? '/api/v1/support/attachments/' + id + '?' + params
    : '/api/v1/assets/' + id + '/content';
  const response=await playerFetch(appPath(path), {
    headers: usesBrowserSession(identity) ? browserSessionHeaders(identity) : {Authorization:'Bearer '+identity},
    credentials:'same-origin',cache:'no-store',signal,
  });
  const mime = response.headers.get('content-type')?.split(';')[0];
  const video = ticketView && asset.dedicated && mime === 'video/mp4';
  if (!response.ok || (!video && mime !== 'image/webp')) {
    if (response.status === 401) {
      const result = await response.json().catch(() => undefined);
      if (result?.error?.code === 'session_expired') sessionRevoked(identity);
    } else await response.body?.cancel().catch(() => {});
    throw new Error('附件不可用，请重试或重新选择图片。');
  }
  const blob=await response.blob();
  if (signal.aborted || !valid() || !blob.size || blob.size>16*1024*1024) throw new Error('附件不可用。');
  const url=URL.createObjectURL(blob);
  if (video) videos.add(url);
  blobs.add(url);
  return url;
}
async function uploadAttachment(file:File, current:()=>boolean):Promise<Attachment> {
  const client=businessClient();
  if (!client?.account.support_attachments) return uploadPortrait(file);
  const key=uploadingKeys.get(file)||uid();
  uploadingKeys.set(file,key);
  const bytes=new Uint8Array(await file.arrayBuffer());
  let raw='';
  for(let i=0;i<bytes.length;i+=8192) raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
  if (!current()) throw new Error('附件目标已变更。');
  const result=await client.write('/support/attachments','POST',{data:btoa(raw)},key);
  if(!current())throw new Error('附件目标已变更。');
  const asset={id:result.id,url:'',dedicated:true,expires:result.expires_at};
  asset.url=await attachmentUrl(asset,uploadTarget.value === 'ticket');
  return asset;
}
type Message = {
  id: string;
  at: number;
  role: 'user' | 'assistant' | 'system';
  text: string;
  attachments: Attachment[];
  status?: 'sending' | 'failed' | 'queued' | 'sent';
  ticketId?: string;
  error?: string;
  faq?: boolean;
  configurationId?: string;
  submitted?: boolean;
  uncertain?: boolean;
  lookupUnavailable?: boolean;
  replyTo?: string;
  terminal?: boolean;
};
const messages = ref<Message[]>([]),
  draft = ref('');
const messageArea = ref<HTMLElement>(),
  composer = ref<HTMLTextAreaElement>();
const following = ref(true);
function trackScroll() {
  const area = messageArea.value;
  if (area)
    following.value =
      area.scrollHeight - area.scrollTop - area.clientHeight < 60;
}
async function scrollLatest(force = false) {
  await nextTick();
  if (force || following.value)
    messageArea.value?.scrollTo({
      top: messageArea.value.scrollHeight,
      behavior: 'instant',
    });
}
// 小助手关闭时只保留人工工单，对话区用来整理问题与截图，再整理为工单提交。
const human = !v1Features.supportAssistant;
const feedbackPrompt = '我要反馈一个问题';
const prompts = [
  { text: '怎么发布作品', icon: Pencil },
  { text: '审核要多久', icon: Clock },
  { text: '如何注册和登录', icon: Diamond },
  { text: feedbackPrompt, icon: CircleAlert },
].filter(prompt => !human || prompt.text === feedbackPrompt);
const feedback = ref(false);
const sending = ref(false),
  replying = ref(false),
  waited = ref(false);
let waitTimer: ReturnType<typeof setTimeout> | undefined;
let activeRequest: AbortController | undefined;
function stopWaiting() {
  activeRequest?.abort();
}
const unresolved = computed(() =>
  messages.value.some(
    (message) => message.role === 'user' && message.uncertain && !message.lookupUnavailable,
  ),
);
function toggleTools() { toolsOpen.value = !toolsOpen.value; }
async function assistantTurn(message: Message, lookup: boolean): Promise<string> {
  if (!identity || !app.authenticated || !valid()) throw new Error('请先登录。');
  const headers = usesBrowserSession(identity)
    ? browserSessionHeaders(identity)
    : { Authorization: 'Bearer ' + identity };
  if (!lookup) message.configurationId = app.defaultConfiguration || '';
  const configuration = message.configurationId;
  const body = lookup ? undefined : JSON.stringify({ history: supportHistory(messages.value, message.id) });
  activeRequest = new AbortController();
  // The synchronous storage watcher records the key before submitting. A page
  // closed from this point on may only look up the same request.
  message.submitted = true;
  const signal = AbortSignal.any([activeRequest.signal, AbortSignal.timeout(lookup ? 20000 : 195000)]);
  // The key reads the same task back: a lookup is one read; a submission registers the task once, then reads it until it ends.
  const read = () => playerFetch(appPath('/api/v1/requests/' + encodeURIComponent(message.id)), { method: 'GET', headers, cache: 'no-store', credentials: 'same-origin', signal });
  if (lookup) {
    const found = await read();
    if (usesBrowserSession(identity)) browserSessionHeaders(identity);
    return assistantReply(found, true);
  }
  const response = await playerFetch(appPath('/api/v1/support/assistant'), {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
      'Idempotency-Key': message.id,
      ...(configuration ? { 'X-Xinban-Configuration': configuration } : {}),
    },
    body,
    cache: 'no-store',
    credentials: 'same-origin',
    signal,
  });
  if (usesBrowserSession(identity)) browserSessionHeaders(identity);
  try { return await assistantReply(response, false); }
  catch (error) {
    if (!(error as { waiting?: boolean }).waiting) throw error;
  }
  return awaitAssistantReply(read, signal);
}
async function deliver(message: Message) {
  if (sending.value || replying.value || message.terminal) return;
  if (!online.value) {
    message.status = 'queued';
    return;
  }
  sending.value = true;
  message.status = 'sending';
  message.error = '';
  try {
    const pending = assistantTurn(message, !!(message.submitted || message.uncertain));
    replying.value = true;
    waited.value = false;
    waitTimer = setTimeout(() => {
      waited.value = true;
    }, 15000);
    const result = await pending;
    if (!valid()) return;
    message.status = 'sent';
    message.uncertain = false;
    messages.value.push({
      id: uid(),
      at: Date.now(),
      role: 'assistant',
      text: result,
      attachments: [],
      replyTo: message.id,
    });
  } catch (e) {
    if (valid()) {
      message.terminal = !!(e as { terminal?: boolean }).terminal;
      message.status = navigator.onLine || message.terminal ? 'failed' : 'queued';
      message.error =
        (e as Error).name === 'AbortError'
          ? '已停止等待，可查询本次回复结果。'
          : (e as Error).name === 'TimeoutError'
            ? '等待回复超时，可查询本次回复结果。'
            : e instanceof TypeError
              ? '网络连接中断，请恢复网络后查询本次回复结果。'
              : (e as Error).message;
      message.uncertain = !!message.submitted && !message.terminal;
      // A missing/unsupported lookup must not lock the composer indefinitely.
      // This message still only offers a read, never a new submission.
      message.lookupUnavailable = !!(e as { lookupUnavailable?: boolean }).lookupUnavailable;
    }
  } finally {
    if (valid()) {
      activeRequest = undefined;
      sending.value = false;
      replying.value = false;
      clearTimeout(waitTimer);
      void scrollLatest();
    }
  }
}
let offlineDraft = false;
function updateNetwork() {
  online.value = navigator.onLine;
  if (!online.value) {
    offlineDraft = !!draft.value.trim();
    return;
  }
  const queued = messages.value.find((message) => message.status === 'queued');
  if (queued) void deliver(queued);
  else if (offlineDraft && draft.value.trim()) send();
  offlineDraft = false;
}
watch(draft, (value) => {
  if (!online.value && value.trim()) offlineDraft = true;
});
type TicketConfirmation = {
  subject: string;
  text: string;
  attachments: Attachment[];
  requestId: string;
  editing: boolean;
  locked: boolean;
};
const confirmation = ref<TicketConfirmation>(),
  submitting = ref(false),
  submitError = ref('');
function prepareTicket() {
  const recent = messages.value
    .filter((message) => message.role !== 'system')
    .slice(-6);
  const images = new Map<string, Attachment>();
  for (const message of messages.value)
    for (const asset of message.attachments) images.set(asset.id, asset);
  if (!confirmation.value)
    confirmation.value = {
      subject: [
        ...(recent.filter((message) => message.role === 'user').at(-1)?.text ||
          '问题反馈'),
      ]
        .slice(0, 30)
        .join(''),
      text: recent
        .map(
          (message) =>
            `${message.role === 'user' ? '你' : '小助手'}：${message.text}`,
        )
        .join('\n')
        .slice(0, 4000),
      attachments: [...images.values()].slice(0, 6),
      requestId: uid(),
      editing: false,
      locked: false,
    };
  feedback.value = false;
  void scrollLatest(true);
}
async function submitTicket() {
  const card = confirmation.value;
  if (!card || submitting.value || !card.subject.trim() || !card.text.trim())
    return;
  card.locked = true;
  submitting.value = true;
  submitError.value = '';
  try {
    const result = await productRequest(
      '/support/tickets',
      'POST',
      {
        subject: card.subject,
        text: card.text,
        attachments: card.attachments.map((asset) => asset.id),
        ...(card.attachments.some(a=>a.ticket && a.message) ? {
          attachment_sources:card.attachments.filter(a=>a.ticket && a.message).map(({id,ticket,message})=>({id,ticket,message})),
        } : {}),
      },
      card.requestId,
    );
    if (!valid()) return;
    if (!result.id) throw new Error('提交回执缺少工单号，请重试核对。');
    if (result.attachment_message) {
      const sent = new Set(card.attachments.map(asset=>asset.id));
      for (const item of messages.value) for (const asset of item.attachments)
        if (sent.has(asset.id)) Object.assign(asset,{ticket:result.id,message:result.attachment_message,dedicated:true,expires:undefined});
    }
    messages.value.push({
      id: uid(),
      at: Date.now(),
      role: 'system',
      text: `工单已提交 · ${ticketStatus(result.status)}。在「我的工单」查看进度。`,
      ticketId: result.id,
      attachments: [],
    });
    confirmation.value = undefined;
    void loadTickets();
    void refreshMessageUnread();
    void scrollLatest(true);
  } catch (e) {
    if (valid()) {
      submitError.value = (e as Error).message;
      const status = Number((e as { status?: number }).status);
      if (
        (status >= 400 && status < 500 && ![408, 409, 429].includes(status)) ||
        !app.businessMode
      ) {
        card.locked = false;
        card.requestId = uid();
      }
    }
  } finally {
    if (valid()) submitting.value = false;
  }
}
// C1 clarification is handled by the assistant prompt; ticket creation still requires explicit confirmation.
// C2 currently extracts the user's last six messages locally, not an AI summary.
// TODO(api): C4 needs account-scoped similar_ticket_id / match_reason within 24h; do not guess semantic duplicates.
const clearConfirm = ref(false);
function insertQuestions() {
  messages.value.push({
    id: uid(),
    at: Date.now(),
    role: 'system',
    text: '常见问题',
    attachments: [],
    faq: true,
  });
  toolsOpen.value = false;
  void scrollLatest(true);
}
function clearConversation() {
  if (
    sending.value ||
    replying.value ||
    unresolved.value ||
    submitting.value ||
    confirmation.value?.locked
  )
    return;
  selection.value++;
  messages.value = [];
  draft.value = '';
  attachments.value = [];
  confirmation.value = undefined;
  submitError.value = '';
  uploadError.value = '';
  uploadRetry.value = [];
  feedback.value = false;
  clearConfirm.value = false;
  toolsOpen.value = false;
  void nextTick(() => {
    resizeInput();
    composer.value?.focus();
  });
}
const toolsOpen = ref(false),
  attachments = ref<Attachment[]>([]),
  uploading = ref(false),
  uploadError = ref('');
const fileInput = ref<HTMLInputElement>();
const uploadTarget = ref<'chat' | 'ticket'>('chat');
const replyAttachments = ref<Attachment[]>([]);
const uploadRetry = ref<File[]>([]);
let uploadNoticeTimer: ReturnType<typeof setTimeout> | undefined;
watch(
  uploadError,
  (error) => {
    clearTimeout(uploadNoticeTimer);
    if (error)
      uploadNoticeTimer = setTimeout(() => {
        uploadError.value = '';
      }, 6000);
  },
  { flush: 'sync' },
);
// Replacing the input invalidates outstanding system results even if the
// player leaves a ticket and comes back to that same ID before delivery.
const selection = ref(0);
const imageErrors = {
  picker:'未能读取图片，请重新点选图片并检查相册授权。',
  count:'最多6张附件。',
  size:'图片不能超过 5 MB。',
  format:'请选择 PNG、JPEG、WebP 或 GIF 图片。',
};
function invalidImage(event: Event) {
  if (!valid() || event.target !== fileInput.value) return;
  uploadTarget.value = drawer.value ? 'ticket' : 'chat';
  uploadRetry.value = [];
  uploadError.value = imageErrors[(event as CustomEvent<keyof typeof imageErrors>).detail];
}
function pickImage() {
  if (!valid() || uploading.value) return;
  uploadTarget.value = drawer.value ? 'ticket' : 'chat';
  uploadError.value = '';
  const input = fileInput.value;
  if (!input?.isConnected) { uploadError.value = imageErrors.picker; return; }
  input.value = '';
  input.click();
}
async function uploadFiles(files: File[]) {
  if (!valid() || uploading.value || !files.length) return;
  // Validate before uploading; invalid files cannot succeed by retrying unchanged.
  uploadError.value = '';
  uploadRetry.value = [];
  const target = uploadTarget.value;
  const bucket = target === 'chat' ? attachments : replyAttachments;
  const batch = selection.value;
  const current = () => valid() && batch === selection.value;
  if (target === 'ticket' && (!drawer.value || !selectedTicket.value)) return;
  if (bucket.value.length + files.length > 6) {
    uploadError.value = imageErrors.count;
    return;
  }
  if (files.some((file) => file.size > 5 * 1024 * 1024)) {
    uploadError.value = imageErrors.size;
    return;
  }
  if (
    files.some(
      (file) =>
        !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(
          file.type,
        ),
    )
  ) {
    uploadError.value = imageErrors.format;
    return;
  }
  uploading.value = true;
  uploadError.value = '';
  uploadRetry.value = [...files];
  try {
    for (const file of files) {
      const asset = await uploadAttachment(file, current);
      if (!current()) { release(asset.url); return; }
      bucket.value.push(asset);
      uploadRetry.value.shift();
    }
  } catch (e) {
    if (current()) uploadError.value = (e as Error).message;
  } finally {
    if (valid()) uploading.value = false;
  }
}
function chooseFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files || []);
  input.value = '';
  if (!valid() || input !== fileInput.value || !files.length || uploading.value) return;
  uploadTarget.value = drawer.value ? 'ticket' : 'chat';
  toolsOpen.value = false;
  void uploadFiles(files);
}
function resizeInput() {
  if (!composer.value) return;
  composer.value.style.height = 'auto';
  composer.value.style.height =
    Math.min(composer.value.scrollHeight, 116) + 'px';
}
function send(text = draft.value, clearDraft = true) {
  if (
    !text.trim() ||
    uploading.value ||
    unresolved.value ||
    !online.value ||
    sending.value ||
    replying.value
  )
    return;
  const message: Message = {
    id: uid(),
    at: Date.now(),
    role: 'user',
    text: text.trim(),
    attachments: [...attachments.value],
    status: 'sending',
  };
  messages.value.push(message);
  if (text === feedbackPrompt) feedback.value = human; // The actual assistant asks follow-up questions; without it the page shows the guidance itself.
  if (clearDraft) draft.value = '';
  attachments.value = [];
  toolsOpen.value = false;
  void nextTick(resizeInput);
  void scrollLatest(true);
  if (human) message.status = 'sent';
  else void deliver(messages.value[messages.value.length - 1]);
}
const owner = businessClient()?.account.account_id || '';
const identity = app.key;
let alive = true;
const valid = () => alive && identity === app.key;
const online = ref(navigator.onLine);
const tickets = ref<ProductRow[]>([]),
  selectedTicket = ref<ProductRow>();
const drawer = ref(false),
  ticketLoading = ref(false),
  ticketError = ref('');
const ticketScroll = ref<HTMLElement>();
let ticketListScroll = 0;
const ticketCursor = ref('');
// The API has no read receipt. Only actual operator message IDs count as unread;
// retain read IDs locally per account, independently of the chat's seven-day TTL.
const ticketReadKey = 'xinyuzhou:support-read:v1:' + owner;
const readReplies = ref<Record<string, string[]>>({});
const ticketReplies = ref<Record<string, string[]>>({});
const checkedTicketVersions = new Map<string, string>();
const ticketVersion = (ticket: ProductRow) =>
  ticket.updated_at ? `${ticket.status}|${ticket.updated_at}` : '';
const ticketUnread = (id: string) =>
  (ticketReplies.value[id] || []).some(
    (messageId) => !(readReplies.value[id] || []).includes(messageId),
  );
const hasUnreadReplies = computed(() =>
  Object.keys(ticketReplies.value).some(ticketUnread),
);
function observeTicketReplies(ticket: ProductRow) {
  if (!Array.isArray(ticket.messages)) return;
  const ids = ticket.messages
    .filter(
      (message: ProductRow) =>
        message.author_role === 'operator' && typeof message.id === 'string',
    )
    .map((message: ProductRow) => message.id);
  ticketReplies.value[ticket.id] = [
    ...new Set([...(ticketReplies.value[ticket.id] || []), ...ids]),
  ];
  checkedTicketVersions.set(ticket.id, ticketVersion(ticket));
}
function markDisplayedTicketRead() {
  const ticket = selectedTicket.value;
  if (
    !owner ||
    !drawer.value ||
    !ticket ||
    document.visibilityState !== 'visible' ||
    !Array.isArray(ticket.messages)
  )
    return;
  const ids = ticket.messages
    .filter(
      (message: ProductRow) =>
        message.author_role === 'operator' && typeof message.id === 'string',
    )
    .map((message: ProductRow) => message.id);
  if (
    !ids.length ||
    ids.every((id: string) => readReplies.value[ticket.id]?.includes(id))
  )
    return;
  readReplies.value[ticket.id] = [
    ...new Set([...(readReplies.value[ticket.id] || []), ...ids]),
  ];
  try {
    localStorage.setItem(ticketReadKey, JSON.stringify(readReplies.value));
  } catch {
    storageError.value = '本机存储不可用，已读状态暂时只能保留到本次页面关闭。';
  }
}
async function presentTicket(ticket: ProductRow) {
  const changed = selectedTicket.value?.id !== ticket.id;
  selectedTicket.value = ticket;
  const displayed = selectedTicket.value;
  observeTicketReplies(ticket);
  await nextTick();
  if (valid() && selectedTicket.value === displayed) {
    markDisplayedTicketRead();
    if (drawer.value && changed) {
      ticketScroll.value?.scrollTo({ top: 0 });
      root.value
        ?.querySelector<HTMLElement>('#support-tickets-title')
        ?.focus({ preventScroll: true });
    }
  }
}
async function checkTicketReplies(items: ProductRow[], sequence: number) {
  const queue = items.filter(
    (ticket) =>
      !ticketVersion(ticket) ||
      checkedTicketVersions.get(ticket.id) !== ticketVersion(ticket),
  );
  // Bounded reads of existing details, cached until the ticket changes. A list
  // refresh never marks anything read, and failures never clear known unread IDs.
  await Promise.all(
    Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length && !document.hidden && valid() && sequence === ticketSequence) {
        const ticket = queue.shift()!;
        try {
          const result = await productRequest(
            '/support/tickets/' + encodeURIComponent(ticket.id),
          );
          if (valid() && sequence === ticketSequence)
            observeTicketReplies(result);
        } catch {
          /* Retry on the next list refresh; never infer unread from status. */
        }
      }
    }),
  );
}
const ticketStatus = (status: string) =>
  ({ open: '待处理', pending: '待处理', answered: '已回复', closed: '已关闭' })[
    status
  ] || '待处理';
let ticketSequence = 0;
async function loadTickets(append = false, quiet = false) {
  if (!app.businessMode || !identity) return;
  const sequence = ++ticketSequence;
  if (!quiet) {
    ticketLoading.value = true;
    ticketError.value = '';
  }
  try {
    // Recheck the pages already on screen, without collapsing an expanded list.
    const depth = append ? 1 : Math.max(1, Math.ceil(tickets.value.length / 100));
    const rows = append ? [...tickets.value] : [];
    let cursor = append ? ticketCursor.value : '';
    for (let page = 0; page < depth; page++) {
      const result = await productRequest('/support/tickets?limit=100' +
        (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
      if (!valid() || sequence !== ticketSequence || document.hidden) return;
      rows.push(...result.items);
      cursor = result.next_cursor || '';
      if (!cursor) break;
    }
    tickets.value = rows;
    ticketCursor.value = cursor;
    if (!selectedTicket.value) ticketError.value = '';
    await checkTicketReplies(rows, sequence);
  } catch (e) {
    if (valid() && sequence === ticketSequence && (!quiet || !tickets.value.length))
      ticketError.value = (e as Error).message;
  } finally {
    if (!quiet && valid() && sequence === ticketSequence) ticketLoading.value = false;
  }
}
function openTickets() {
  const wasOpen = drawer.value;
  const previousId = selectedTicket.value?.id;
  detailSequence++;
  drawer.value = true;
  selectedTicket.value = undefined;
  void nextTick(() => {
    if (!drawer.value || selectedTicket.value) return;
    ticketScroll.value?.scrollTo({ top: ticketListScroll });
    if (previousId)
      Array.from(
        ticketScroll.value?.querySelectorAll<HTMLElement>('[data-ticket-id]') ||
          [],
      )
        .find((row) => row.dataset.ticketId === previousId)
        ?.focus({ preventScroll: true });
  });
  if (wasOpen) void loadTickets();
}
const reply = ref(''),
  ticketBusy = ref(false),
  assetUrls = ref<Record<string, string>>({});
let detailSequence = 0;
async function openTicket(id: string) {
  ticketSequence++;
  if (!selectedTicket.value)
    ticketListScroll = ticketScroll.value?.scrollTop || 0;
  drawer.value = true;
  selectedTicket.value = undefined;
  ticketError.value = '';
  reply.value = '';
  replyAttachments.value = [];
  const sequence = ++detailSequence;
  ticketLoading.value = true;
  try {
    const result = await productRequest(
      '/support/tickets/' + encodeURIComponent(id),
    );
    if (valid() && sequence === detailSequence) await presentTicket(result);
  } catch (e) {
    if (valid() && sequence === detailSequence)
      ticketError.value = (e as Error).message;
  } finally {
    if (valid() && sequence === detailSequence) ticketLoading.value = false;
  }
}
let pendingReply: {body:string; key:string} | undefined;
async function ticketAction(close = false) {
  const ticket = selectedTicket.value;
  if (
    !ticket ||
    ticketBusy.value ||
    uploading.value ||
    (!close && !reply.value.trim())
  )
    return;
  detailSequence++;
  ticketBusy.value = true;
  ticketError.value = '';
  try {
    const body=close ? {status:'closed'} : {
      text:reply.value,
      attachments:replyAttachments.value.map(asset=>asset.id),
    };
    const request=JSON.stringify([ticket.id,body]);
    if (pendingReply?.body!==request) pendingReply={body:request,key:uid()};
    await productRequest(
      '/support/tickets/' + encodeURIComponent(ticket.id) + (close ? '' : '/messages'),
      close ? 'PATCH' : 'POST',
      body,
      pendingReply.key,
    );
    pendingReply=undefined;
    if (!valid()) return;
    if (selectedTicket.value?.id === ticket.id) {
      reply.value = '';
      replyAttachments.value = [];
    }
    const updated = await productRequest(
      '/support/tickets/' + encodeURIComponent(ticket.id),
    );
    if (!valid()) return;
    if (selectedTicket.value?.id === ticket.id) {
      await presentTicket(updated);
      if (!close)
        ticketScroll.value?.scrollTo({ top: ticketScroll.value.scrollHeight });
    }
    void loadTickets();
    void refreshMessageUnread();
  } catch (e) {
    if (valid()) ticketError.value = (e as Error).message;
  } finally {
    if (valid()) ticketBusy.value = false;
  }
}
function forgetImage(key:string) {
  release(assetUrls.value[key]);
  delete assetUrls.value[key];
}
function clearTicketImages() {
  Object.values(assetUrls.value).forEach(release);
  assetUrls.value={};
}
watch([() => app.key, () => drawer.value && selectedTicket.value?.id], () => {
  selection.value++;
  ticketImages.abort();
  ticketImages = new AbortController();
  if (!valid()) pageImages.abort();
  clearTicketImages();
  if (uploadTarget.value === 'ticket' || uploading.value || !valid()) {
    uploadRetry.value = [];
    uploadError.value = '';
  }
  replyAttachments.value = [];
}, { flush:'sync' });
async function loadAsset(id:string,message:string) {
  const ticket=selectedTicket.value?.id, sequence=detailSequence;
  const current=()=>valid() && drawer.value && sequence===detailSequence && selectedTicket.value?.id===ticket;
  if (!ticket || !message || !current()) return;
  try {
    // v1 reads a ticket's attachment through the message that carries it (ticket and message are checked together).
    const url=await attachmentUrl({id,url:'',dedicated:true,ticket,message},true);
    if (!current()) return release(url);
    const key=message+':'+id;
    release(assetUrls.value[key]);
    assetUrls.value[key]=url;
  } catch (e) {
    if (current()) ticketError.value = (e as Error).message;
  }
}
function previewFailed(asset: Attachment) {
  const previous = asset.url;
  asset.url = '';
  // Retry a failed direct upload preview once. Never loop on corrupt blobs.
  if (previous && !previous.startsWith('blob:')) void refreshPreview(asset);
}
async function refreshPreview(asset: Attachment) {
  try {
    const url=await attachmentUrl(asset);
    if (!valid()) return release(url);
    release(asset.url);
    asset.url=url;
  } catch (e) {
    if (valid()) uploadError.value = (e as Error).message;
  }
}
const when = (value: string) => new Date(value).toLocaleString('zh-CN');
let stopEvents: (() => void) | undefined;
const storageKey = 'xinyuzhou:support-chat:v2:' + (owner || 'guest');
const storageError = ref('');
try {
  const cached: unknown = owner
    ? JSON.parse(localStorage.getItem(ticketReadKey) || '{}')
    : {};
  if (cached && typeof cached === 'object' && !Array.isArray(cached)) {
    for (const [id, values] of Object.entries(cached)) {
      if (Array.isArray(values))
        readReplies.value[id] = values.filter(
          (value): value is string => typeof value === 'string',
        );
    }
  }
} catch {
  /* Invalid local receipts cannot prove a reply was read. */
}
const week = 7 * 24 * 60 * 60 * 1000;
function prune() {
  messages.value = messages.value
    .filter((message) => Date.now() - message.at < week)
    .slice(-50);
}
function persistConversation() {
  if (!valid()) return;
  try {
    const recent = messages.value
      .filter((message) => Date.now() - message.at < week)
      .slice(-50);
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        version: 2,
        at: Date.now(),
        draft: draft.value,
        messages: recent.map(message=>({...message,attachments:message.attachments.map(savedAttachment)})),
        attachments: attachments.value.map(savedAttachment),
        confirmation: confirmation.value ? {...confirmation.value,attachments:confirmation.value.attachments.map(savedAttachment)} : undefined,
      }),
    );
    storageError.value = '';
  } catch {
    storageError.value = '本机存储不可用，请保持页面打开，避免丢失对话。';
  }
}
async function restoreImages() {
  const assets = [
    ...messages.value.flatMap((message) => message.attachments),
    ...attachments.value,
    ...(confirmation.value?.attachments || []),
  ];
  for (const asset of assets) {
    try {
      if (!valid()) return;
      asset.url=await attachmentUrl(asset);
    } catch {
      /* A missing preview does not discard its attachment ID. */
    }
  }
}
function restoreConversation() {
  try {
    const cached = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (!cached || cached.version !== 2 || Date.now() - cached.at >= week) {
      localStorage.removeItem(storageKey);
      return;
    }
    if (!Array.isArray(cached.messages)) return;
    messages.value = cached.messages
      .filter(
        (message: Message) =>
          typeof message.id === 'string' &&
          typeof message.text === 'string' &&
          ['user', 'assistant', 'system'].includes(message.role) &&
          Number.isFinite(message.at) &&
          !(
            message.role === 'system' &&
            message.ticketId &&
            [
              '工单有新回复，可打开查看。',
              '工单已关闭，可打开查看处理记录。',
            ].includes(message.text)
          ) &&
          Array.isArray(message.attachments),
      )
      .map((message: Message) => ({
        ...message,
        text: message.role === 'assistant' ? supportReplyText(message.text) : message.text,
        // Never reuse a legacy body (it may include the old model and system prompt).
        aiRequest: undefined,
        status: message.status === 'sending' ? 'failed' : message.status,
        uncertain:
          message.role === 'user' && !message.terminal && message.status !== 'sent' &&
          !!(message.uncertain || message.submitted),
        attachments: message.attachments.slice(0, 6).map(savedAttachment),
      }));
    prune();
    draft.value =
      typeof cached.draft === 'string' ? cached.draft.slice(0, 4000) : '';
    attachments.value = Array.isArray(cached.attachments)
      ? cached.attachments.slice(0, 6).map(savedAttachment)
      : [];
    if (
      cached.confirmation &&
      typeof cached.confirmation.subject === 'string' &&
      typeof cached.confirmation.text === 'string' &&
      Array.isArray(cached.confirmation.attachments)
    )
      confirmation.value = {...cached.confirmation,attachments:cached.confirmation.attachments.slice(0,6).map(savedAttachment)};
  } catch {
    storageError.value = '本机记录无法读取，当前可以重新开始对话。';
  }
}
restoreConversation();
watch([messages,attachments,replyAttachments,confirmation,assetUrls],()=>{
  const live=new Set([...Object.values(assetUrls.value),...[
    ...messages.value.flatMap(m=>m.attachments),...attachments.value,...replyAttachments.value,
    ...(confirmation.value?.attachments||[]),
  ].map(a=>a.url)]);
  for(const url of blobs)if(!live.has(url)) release(url);
},{deep:true,flush:'post'});
watch([messages, draft, attachments, confirmation], persistConversation, {
  deep: true,
  flush: 'sync',
});
watch(
  () => messages.value.length,
  () => {
    if (messages.value.length > 50) prune();
  },
);
let retentionTimer: ReturnType<typeof setInterval> | undefined;
let previousFocus: HTMLElement | null = null;
watch([drawer, clearConfirm], async ([opened, clearing]) => {
  if (!opened) { detailSequence++; ticketLoading.value = false; }
  if (opened || clearing) {
    previousFocus = document.activeElement as HTMLElement;
    await nextTick();
    root.value?.querySelector<HTMLElement>('[role="dialog"] button')?.focus();
  } else {
    await nextTick();
    previousFocus?.focus();
  }
});
function keyboard(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.stopPropagation();
    if (clearConfirm.value) clearConfirm.value = false;
    else if (drawer.value) drawer.value = false;
    else toolsOpen.value = false;
  }
  if (event.key !== 'Tab') return;
  const scope = root.value?.querySelector('[role="dialog"]') || root.value;
  const nodes = Array.from(
    scope?.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]',
    ) || [],
  ).filter((node) => node.getClientRects().length);
  const first = nodes[0],
    last = nodes.at(-1);
  if (
    event.shiftKey &&
    (document.activeElement === first || document.activeElement === root.value)
  ) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}
const viewportTop = ref(0),
  viewportHeight = ref(window.innerHeight);
function resizeViewport() {
  viewportTop.value = window.visualViewport?.offsetTop || 0;
  viewportHeight.value = window.visualViewport?.height || window.innerHeight;
  void scrollLatest();
}
onMounted(() => {
  root.value?.focus();
  void restoreImages();
  const pending = messages.value.find((message) => message.uncertain && !message.lookupUnavailable) ||
    messages.value.find((message) => message.status === 'queued' && !message.terminal);
  if (pending && online.value) void deliver(pending);
  void nextTick(() => {
    resizeInput();
    void scrollLatest(true);
  });
  retentionTimer = setInterval(() => {
    for(const asset of [...attachments.value,...replyAttachments.value,...messages.value.flatMap(m=>m.attachments),...(confirmation.value?.attachments||[])])
      if(asset.expires && Date.parse(asset.expires)<=Date.now()){release(asset.url);asset.url='';}
    prune();
    persistConversation();
  }, 60000);
  window.addEventListener('online', updateNetwork);
  window.addEventListener('offline', updateNetwork);
  document.addEventListener('visibilitychange', markDisplayedTicketRead);
  if (app.route.page === 'supportTickets') drawer.value = true;
  if (app.businessMode) {
    let initialId = drawer.value ? app.route.id : undefined;
    const refresh = async () => {
      if (!valid() || ticketBusy.value || ticketLoading.value) return;
      if (initialId && drawer.value && !detailSequence) {
        const id = initialId;
        initialId = undefined;
        await openTicket(id);
        return;
      }
      const ticket = selectedTicket.value;
      if (!drawer.value || !ticket) {
        await loadTickets(false, true);
        return;
      }
      // Do not reopen the drawer, reset the composer or change scroll position.
      const sequence = detailSequence;
      try {
        const result = await productRequest(ticketRefreshPath(ticket));
        if (!result.unchanged && valid() && drawer.value && !document.hidden && sequence === detailSequence &&
            selectedTicket.value === ticket && !ticketBusy.value)
          await presentTicket(result);
      } catch { /* Keep the displayed detail and draft until the next check. */ }
    };
    stopEvents = watch(drawer, (opened, _, cleanup) => {
      cleanup(watchSocialPage(refresh, () => opened));
    }, { immediate: true });
  }
  resizeViewport();
  window.visualViewport?.addEventListener('resize', resizeViewport);
  window.visualViewport?.addEventListener('scroll', resizeViewport);
  window.addEventListener('resize', resizeViewport);
});
onBeforeUnmount(() => {
  persistConversation();
  clearInterval(retentionTimer);
  alive = false;
  pageImages.abort();
  blobs.forEach(release);
  activeRequest?.abort();
  clearTimeout(waitTimer);
  clearTimeout(uploadNoticeTimer);
  window.removeEventListener('online', updateNetwork);
  window.removeEventListener('offline', updateNetwork);
  document.removeEventListener('visibilitychange', markDisplayedTicketRead);
  stopEvents?.();
  window.visualViewport?.removeEventListener('resize', resizeViewport);
  window.visualViewport?.removeEventListener('scroll', resizeViewport);
  window.removeEventListener('resize', resizeViewport);
});
</script>

<template>
  <section
    ref="root"
    class="support-chat-page composer-panel"
    tabindex="-1"
    :style="{ top: viewportTop + 'px', height: viewportHeight + 'px' }"
    :aria-label="human ? '客服与反馈' : '小助手'"
    @keydown="keyboard"
  >
    <header
      class="reading-header glass support-chat-header"
      :inert="drawer || clearConfirm"
    >
      <BackButton @click="back" />
      <span class="reading-avatar"><img :src="logo" alt="小助手" /></span>
      <div class="reading-name">
        <h1>{{ human ? '客服与反馈' : '小助手' }}</h1>
        <small>{{ human ? '人工客服' : replying ? (waited ? '正忙' : '···') : '持续记录中' }}</small>
      </div>
      <div class="reading-tools">
        <button
          class="icon-button support-chat-ticket-button"
          :aria-label="
            hasUnreadReplies
              ? '对话设置：我的工单，有未读回复'
              : '对话设置：我的工单'
          "
          title="我的工单"
          @click="openTickets"
        >
          <Icon name="settings" /><span
            v-if="hasUnreadReplies"
            class="support-chat-badge"
            aria-hidden="true"
          ></span>
        </button>
      </div>
    </header>
    <main
      ref="messageArea"
      class="conversation-history support-chat-messages"
      :inert="drawer || clearConfirm"
      @scroll="trackScroll"
      role="log"
      aria-label="对话记录"
    >
      <div v-if="!messages.length" class="support-chat-empty">
        <div class="support-chat-logo">
          <img :src="logo" alt="小助手" width="128" height="128" />
        </div>
        <h2>遇到什么问题了？</h2>
        <p>{{ human ? '描述遇到的问题并添加截图，整理为工单后由客服处理。' : '产品怎么用、卡在哪，都可以问我。' }}</p>
        <div v-if="!draft.trim()" class="support-chat-prompts">
          <button
            v-for="prompt in prompts"
            :key="prompt.text"
            @click="send(prompt.text)"
          >
            <component :is="prompt.icon" :size="16" aria-hidden="true" />{{
              prompt.text
            }}
          </button>
        </div>
      </div>
      <article
        v-for="message in messages"
        :key="message.id"
        class="message support-chat-message"
        :class="[message.role, 'support-chat-' + message.role]"
      >
        <div class="message-meta">
          <span>{{
            message.role === 'user'
              ? app.data.profile.name || '你'
              : message.role === 'assistant'
                ? '小助手'
                : '工单提醒'
          }}</span
          ><button
            class="icon-button tiny"
            aria-label="消息操作"
            @click="
              messageMenu = messageMenu === message.id ? '' : message.id;
              copyStatus = '';
            "
          >
            <Icon name="more" :size="16" />
          </button>
        </div>
        <div
          v-if="messageMenu === message.id"
          class="support-chat-message-actions"
        >
          <button class="quiet" @click="copyMessage(message.text)">复制</button
          ><small role="status">{{ copyStatus }}</small>
        </div>
        <Prose :text="message.text" />
        <span
          v-if="message.status === 'sending'"
          role="status"
          aria-label="发送中"
          ><LoaderCircle class="support-chat-spinner" :size="18"
        /></span>
        <button
          v-if="message.status === 'failed' && !message.terminal"
          class="quiet support-chat-retry"
          :disabled="sending || replying || !online"
          @click="deliver(message)"
        >
          <CircleAlert :size="16" />{{
            message.uncertain ? '查询结果' : '重发'
          }}
        </button>
        <small v-if="message.status === 'queued'">等待网络恢复</small>
        <div class="message-content">
          <button
            v-if="message.ticketId"
            class="quiet"
            @click="openTicket(message.ticketId)"
          >
            工单号：{{ message.ticketId }}
          </button>
          <div v-if="message.faq" class="support-chat-prompts">
            <button
              v-for="prompt in prompts"
              :key="prompt.text"
              @click="send(prompt.text)"
            >
              <component :is="prompt.icon" :size="16" />{{ prompt.text }}
            </button>
          </div>
          <div
            v-if="message.attachments.length"
            class="support-chat-thumbnails"
          >
            <template v-for="asset in message.attachments" :key="asset.id">
              <img
                v-if="asset.url"
                :src="asset.url"
                alt="消息附件"
                @load="scrollLatest()"
                @error="previewFailed(asset)"
              />
              <button v-else class="quiet" @click="refreshPreview(asset)">
                重新加载附件
              </button>
            </template>
          </div>
          <small v-if="message.error" role="status">{{ message.error }}</small>
        </div>
      </article>
      <article v-if="replying" class="message assistant pending">
        <span class="message-meta" role="status"
          ><span v-if="!waited" class="loading-dots" aria-label="正在回复"
            ><i>·</i><i>·</i><i>·</i></span
          ><span v-else>还在想，要不再等等？</span></span
        >
      </article>
      <section v-if="feedback" class="support-chat-feedback" role="status">
        <h2>描述这个问题</h2>
        <p>在哪一步遇到问题？具体出现了什么现象？可以点「＋」添加截图。</p>
        <p>补充到对话后，点下方按钮整理工单。</p>
      </section>
      <button
        v-if="
          messages.some((message) => message.role === 'user') && !confirmation
        "
        class="button"
        @click="prepareTicket"
      >
        整理为工单
      </button>
      <form v-validate
        v-if="confirmation"
        class="product-card glass support-chat-confirmation"
        @submit.prevent="submitTicket"
      >
        <h2>工单确认</h2>
        <p class="muted">根据最近对话整理，请核对后提交。</p>
        <template v-if="confirmation.editing">
          <label
            >标题<input
              v-model="confirmation.subject"
              maxlength="30"
              required
              :disabled="confirmation.locked"
          /></label>
          <label
            >描述<textarea
              v-model="confirmation.text"
              maxlength="4000"
              required
              :disabled="confirmation.locked"
            />
          </label>
        </template>
        <template v-else
          ><h3>{{ confirmation.subject }}</h3>
          <p class="support-chat-prose">{{ confirmation.text }}</p></template
        >
        <div class="support-chat-thumbnails">
          <figure
            v-for="(asset, index) in confirmation.attachments"
            :key="asset.id"
          >
            <img
              v-if="asset.url"
              :src="asset.url"
              alt="工单附件"
              @error="previewFailed(asset)"
            /><button
              v-else
              type="button"
              class="quiet"
              @click="refreshPreview(asset)"
            >
              重新加载附件</button
            ><button
              type="button"
              class="icon-button"
              :disabled="confirmation.locked"
              :aria-label="'移除工单附件' + (index + 1)"
              @click="confirmation.attachments.splice(index, 1)"
            >
              <X :size="16" />
            </button>
          </figure>
        </div>
        <p v-if="submitError" role="alert">
          {{ submitError }} 提交内容已保留，请重试核对原请求。
        </p>
        <div class="toolbar">
          <button
            type="button"
            class="button"
            :disabled="confirmation.locked"
            @click="confirmation.editing = !confirmation.editing"
          >
            改一下</button
          ><button
            class="button primary"
            :disabled="
              submitting || !online
            "
          >
            {{
              submitting ? '正在提交…' : submitError ? '重试提交' : '确认提交'
            }}
          </button>
        </div>
      </form>
    </main>
    <button
      v-if="toolsOpen && !drawer && !clearConfirm"
      class="composer-backdrop"
      type="button"
      aria-label="收起输入辅助面板"
      tabindex="-1"
      @click="
        toolsOpen = false;
      "
    />
    <footer
      class="conversation-dock support-chat-dock"
      :class="{ 'has-sheet': toolsOpen }"
      :inert="drawer || clearConfirm"
    >
      <p v-if="storageError" class="status-banner" role="alert">{{ storageError }}</p>
      <div v-if="attachments.length" class="support-chat-thumbnails">
        <figure v-for="(asset, index) in attachments" :key="asset.id">
          <img
            v-if="asset.url"
            :src="asset.url"
            alt="待发送附件"
            @error="previewFailed(asset)"
          /><button
            v-else
            type="button"
            class="quiet"
            @click="refreshPreview(asset)"
          >
            重新加载附件</button
          ><button
            class="icon-button"
            :aria-label="'删除附件' + (index + 1)"
            @click="attachments.splice(index, 1)"
          >
            <X :size="16" />
          </button>
        </figure>
      </div>
      <p v-if="uploading" role="status">图片上传中…</p>
      <p
        v-if="uploadError && uploadTarget === 'chat'"
        class="support-chat-upload-notice"
        role="alert"
      >
        {{ uploadError }}
        <button
          v-if="uploadRetry.length"
          class="quiet"
          :disabled="uploading"
          @click="uploadFiles(uploadRetry)"
        >
          重试上传
        </button>
        <button
          type="button"
          class="icon-button"
          aria-label="关闭上传提示"
          @click="uploadError = ''"
        >
          <Icon name="close" :size="17" />
        </button>
      </p>
      <p v-if="!human" class="support-chat-disclaimer">小助手可能会出错，请核对重要信息。</p>
      <p v-if="!online" role="status">网络断了，恢复后自动发</p>
      <form v-validate
        class="composer glass conversation-composer support-chat-composer"
        @submit.prevent="send()"
      >
        <button
          class="icon-button composer-tools"
          type="button"
          :aria-label="toolsOpen ? '收起工具' : '展开工具'"
          :aria-expanded="toolsOpen"
          aria-controls="support-tools"
          @click="toggleTools"
        >
          <X v-if="toolsOpen" :size="22" /><Plus v-else :size="22" />
        </button>
        <div class="composer-input-wrap">
        <textarea
          ref="composer"
          v-model="draft"
          rows="1"
          maxlength="4000"
          :aria-label="human ? '描述问题' : '问小助手'"
          :placeholder="human ? '描述遇到的问题，可点「＋」添加截图…' : '问功能，或说&quot;我要反馈问题&quot;…'"
          @input="resizeInput"
          @keydown="enterMessage"
        />
        </div>
        <button
          v-if="replying"
          class="send-action"
          type="button"
          aria-label="停止等待"
          @click="stopWaiting"
        >
          <Icon name="stop" :size="17" />
        </button>
        <button
          v-else-if="draft.trim()"
          class="send-action"
          aria-label="发送消息"
          type="submit"
          :disabled="
            !draft.trim() ||
            uploading ||
            !online ||
            sending ||
            replying ||
            unresolved
          "
        >
          <Icon name="send" :size="17" />
        </button>
      </form>
      <Transition name="composer-sheet">
        <div
          v-if="toolsOpen"
          id="support-tools"
          class="composer-quick-sheet glass support-chat-tools"
        >
          <button type="button" :disabled="uploading" @click="pickImage()">
            <span><Image :size="24" /></span>图片
          </button>
          <button
            v-if="uploadRetry.length && uploadTarget === 'chat'"
            :disabled="uploading"
            @click="uploadFiles(uploadRetry)"
          >
            <span><Icon name="retry" :size="24" /></span>重试上传
          </button>
          <button @click="insertQuestions">
            <span><BookOpen :size="24" /></span>常见问题
          </button>
          <button
            @click="
              toolsOpen = false;
              openTickets();
            "
          >
            <span><Ticket :size="24" /></span>我的工单
          </button>
          <button
            :disabled="
              submitting ||
              confirmation?.locked ||
              replying ||
              sending ||
              unresolved
            "
            @click="clearConfirm = true"
          >
            <span><Trash2 :size="24" /></span>清空对话
          </button>
        </div>
      </Transition>
    </footer>
    <input
      :key="selection"
      ref="fileInput"
      class="support-chat-file"
      type="file"
      accept="image/png,image/jpeg,image/webp,image/gif"
      multiple
      @invalid-image="invalidImage"
      @change="chooseFiles"
    />
    <Transition name="support-drawer">
      <div
        v-if="drawer"
        class="support-chat-overlay support-chat-drawer-overlay"
        @click.self="drawer = false"
      >
        <section
          class="support-chat-drawer"
          role="dialog"
          aria-modal="true"
          aria-labelledby="support-tickets-title"
        >
          <header class="support-ticket-header">
            <BackButton
              v-if="selectedTicket"
              aria-label="返回工单列表"
              :disabled="ticketBusy"
              @click="openTickets"
            />
            <span v-else class="support-ticket-emblem" aria-hidden="true"
              ><Ticket :size="20"
            /></span>
            <h2 id="support-tickets-title" tabindex="-1">
              {{ selectedTicket ? '工单详情' : '我的工单' }}
            </h2>
            <button
              type="button"
              class="icon-button"
              aria-label="关闭我的工单"
              @click="drawer = false"
            >
              <X :size="20" />
            </button>
          </header>
          <div ref="ticketScroll" class="support-chat-drawer-content">
            <p v-if="!app.businessMode" class="support-ticket-empty">
              登录后可查看工单。
              <button class="button" @click="navigate('login')">登录</button>
            </p>
            <p
              v-if="ticketLoading"
              class="support-ticket-loading"
              role="status"
            >
              <LoaderCircle class="support-chat-spinner" :size="16" />正在读取…
            </p>
            <p
              v-if="ticketError && !selectedTicket"
              class="status-banner"
              role="alert"
            >
              {{ ticketError
              }}<button class="quiet" @click="loadTickets()">重试</button>
            </p>
            <template v-if="selectedTicket">
              <div class="support-ticket-summary">
                <span
                  class="support-ticket-state"
                  :data-status="selectedTicket.status"
                  >{{ ticketStatus(selectedTicket.status) }}</span
                >
                <h3>{{ selectedTicket.subject }}</h3>
                <time>{{ when(selectedTicket.created_at) }}</time>
              </div>
              <div class="support-ticket-thread" aria-label="工单消息">
                <article
                  v-for="message in selectedTicket.messages"
                  :key="message.id"
                  class="support-ticket-message"
                  :class="{ 'is-user': message.author_role === 'user' }"
                >
                  <div class="support-ticket-message-meta">
                    <span>{{
                      message.author_role === 'user' ? '你' : '客服'
                    }}</span>
                    <time v-if="message.created_at">{{
                      when(message.created_at)
                    }}</time>
                  </div>
                  <div class="support-ticket-bubble">
                    <p class="support-chat-prose">{{ message.text }}</p>
                    <div
                      v-for="id in message.attachments"
                      :key="id"
                      class="support-ticket-asset"
                    >
                      <button
                        v-if="!assetUrls[message.id+':'+id]"
                        type="button"
                        class="support-ticket-load-image"
                        @click="loadAsset(id,message.id)"
                      >
                        <Image :size="16" />加载附件
                      </button>
                      <video v-else-if="videos.has(assetUrls[message.id+':'+id])"
                        controls playsinline preload="metadata" style="max-width:100%;max-height:50vh"
                        :src="assetUrls[message.id+':'+id]" @error="forgetImage(message.id+':'+id)" />
                      <img
                        v-else
                        class="support-chat-attachment"
                        :src="assetUrls[message.id+':'+id]"
                        alt="工单附件"
                        @error="forgetImage(message.id+':'+id)"
                      />
                    </div>
                  </div>
                </article>
              </div>
            </template>
            <div v-else class="support-ticket-list">
              <button
                v-for="ticket in tickets"
                :key="ticket.id"
                :data-ticket-id="ticket.id"
                type="button"
                class="support-chat-ticket-row"
                @click="openTicket(ticket.id)"
              >
                <span class="support-ticket-row-icon" aria-hidden="true"
                  ><Ticket :size="18"
                /></span>
                <span class="support-ticket-row-body">
                  <span class="support-ticket-row-title">{{
                    ticket.subject
                  }}</span>
                  <span class="support-ticket-row-meta"
                    ><time>{{ when(ticket.created_at) }}</time
                    ><span class="support-ticket-row-status">{{
                      ticketStatus(ticket.status)
                    }}</span></span
                  >
                  <span
                    v-if="ticketUnread(ticket.id)"
                    class="support-chat-unread"
                    ><i aria-hidden="true" />未读回复</span
                  >
                </span>
                <span class="support-ticket-chevron" aria-hidden="true"
                  ><Icon name="right" :size="16"
                /></span>
              </button>
              <div
                v-if="
                  !tickets.length &&
                  !ticketLoading &&
                  !ticketError &&
                  app.businessMode
                "
                class="support-ticket-empty"
              >
                <Ticket :size="30" aria-hidden="true" /><strong
                  >还没有工单</strong
                >
                <p>有问题可以直接在这里问我</p>
              </div>
              <button
                v-if="ticketCursor"
                type="button"
                class="quiet support-ticket-more"
                :disabled="ticketLoading"
                @click="loadTickets(true)"
              >
                加载更多
              </button>
            </div>
          </div>
          <footer v-if="selectedTicket" class="support-ticket-footer">
            <p v-if="ticketError" class="status-banner" role="alert">
              {{ ticketError }}
            </p>
            <form v-validate
              v-if="selectedTicket.status !== 'closed'"
              class="support-chat-followup"
              @submit.prevent="ticketAction()"
            >
              <div class="support-ticket-compose-heading">
                <label for="support-ticket-reply">补充问题</label>
                <button
                  type="button"
                  class="quiet"
                  :disabled="ticketBusy || uploading || !online"
                  @click="ticketAction(true)"
                >
                  关闭工单
                </button>
              </div>
              <div
                v-if="replyAttachments.length"
                class="support-chat-thumbnails"
              >
                <figure
                  v-for="(asset, index) in replyAttachments"
                  :key="asset.id"
                >
                  <img v-if="asset.url" :src="asset.url" alt="追问附件" @error="previewFailed(asset)" />
                  <button v-else type="button" class="quiet" @click="refreshPreview(asset)">重新加载附件</button>
                  <button
                    class="icon-button"
                    type="button"
                    :disabled="ticketBusy"
                    :aria-label="'删除追问附件' + (index + 1)"
                    @click="replyAttachments.splice(index, 1)"
                  >
                    <X :size="16" />
                  </button>
                </figure>
              </div>
              <p v-if="uploading" class="support-ticket-loading" role="status">
                图片上传中…
              </p>
              <p
                v-if="uploadError && uploadTarget === 'ticket'"
                class="support-chat-upload-notice"
                role="alert"
              >
                {{ uploadError }}
                <button
                  v-if="uploadRetry.length"
                  type="button"
                  class="quiet"
                  :disabled="uploading"
                  @click="uploadFiles(uploadRetry)"
                >
                  重试上传
                </button>
                <button
                  type="button"
                  class="icon-button"
                  aria-label="关闭上传提示"
                  @click="uploadError = ''"
                >
                  <Icon name="close" :size="17" />
                </button>
              </p>
              <button
                v-if="
                  !uploadError &&
                  uploadRetry.length &&
                  uploadTarget === 'ticket'
                "
                type="button"
                class="quiet"
                :disabled="uploading"
                @click="uploadFiles(uploadRetry)"
              >
                重试上传
              </button>
              <div class="support-ticket-input">
                <textarea
                  id="support-ticket-reply"
                  v-model="reply"
                  rows="2"
                  maxlength="4000"
                  required
                  :disabled="ticketBusy"
                  placeholder="补充问题或进展…"
                />
                <div class="support-ticket-input-actions">
                  <button
                    class="icon-button"
                    type="button"
                    aria-label="添加工单图片"
                    :disabled="uploading || ticketBusy"
                    @click="pickImage()"
                  >
                    <Image :size="20" />
                  </button>
                  <button
                    class="support-ticket-send"
                    type="submit"
                    aria-label="发送追问"
                    :disabled="
                      ticketBusy || uploading || !online
                    "
                  >
                    <LoaderCircle
                      v-if="ticketBusy"
                      :size="16"
                      class="support-chat-spinner"
                    /><Icon v-else name="send" :size="16" /><span>{{
                      ticketBusy ? '发送中' : '发送'
                    }}</span>
                  </button>
                </div>
              </div>
            </form>
            <p v-else class="support-ticket-closed">工单已关闭</p>
          </footer>
        </section>
      </div>
    </Transition>
    <div
      v-if="clearConfirm"
      class="support-chat-overlay"
      @click.self="clearConfirm = false"
    >
      <section
        class="support-chat-dialog glass"
        role="dialog"
        aria-modal="true"
        aria-labelledby="support-clear-title"
      >
        <h2 id="support-clear-title">清空对话？</h2>
        <p>清空本机对话和草稿，不会删除已提交的工单。</p>
        <div class="toolbar">
          <button class="button" @click="clearConfirm = false">取消</button
          ><button class="button primary" @click="clearConversation">
            确认清空
          </button>
        </div>
      </section>
    </div>
  </section>
</template>
