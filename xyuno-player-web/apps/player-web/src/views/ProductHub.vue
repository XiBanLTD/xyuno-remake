<script setup lang="ts">
import { copyLinkText } from '../services/copy-link';
import { playerPlatform, publicPlayerUrl } from '../../../../packages/web-shared/src/services/player-platform';
import { Plus,X,Gift } from '@lucide/vue';
import { refreshMessageUnread, watchSocialPage } from '../services/message-unread';
import BackButton from '../../../../packages/web-shared/src/components/BackButton.vue';
import { appPath } from '../../../../packages/web-shared/src/paths';
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import {
  app,
  back,
  navigate,
  notify,
  businessClient,
  uploadPortrait,
  saveRole,
} from '../../../../packages/web-shared/src/store';
import {
  productRequest as api,
  type ProductRow,
} from '../../../../packages/web-shared/src/services/product';
import Icon from '../../../../packages/web-shared/src/components/Icon.vue';
import SupportAssistant from '../components/SupportAssistant.vue';
import InteractionInbox from '../components/InteractionInbox.vue';
import CreatorWorkEarnings from '../components/CreatorWorkEarnings.vue';
import { v1Features } from '../services/v1-availability';
import RedeemCode from '../components/RedeemCode.vue';
import MessageNotifications from '../components/MessageNotifications.vue';
import { VoiceStream } from '../../../../packages/web-shared/src/services/voice-stream';
import { voiceJob } from '../../../../packages/web-shared/src/services/voice-jobs';
import { refreshDecorations } from '../services/decorations';
import { GatewayApi } from '../../../../packages/web-shared/src/services/api';
import { randomId } from '../../../../packages/web-shared/src/services/random-id';
import { ledgerReason } from '../services/v1-wallet';
import { inviteView } from '../services/v1-invite';
import '../../../../packages/web-shared/src/styles/product.css';

const page = computed(() => app.route.page);
const ownId = computed(() =>
  app.key && app.businessMode ? businessClient()?.account.account_id || '' : '',
);
const titles: Record<string, string> = {
  moments: '朋友圈',
  likesCollect: '赞和收藏',
  newFollows: '新增关注',
  commentsAt: '评论和 @',
  sysMessages: '系统消息',
  msgAdd: '好友与群聊',
  socialChat: '真人聊天',
  points: '积分中心',
  membership: '会员中心',
  dressingStore: '个性装扮',
  inviteReward: '邀请奖励',
  activityCenter: '推广活动',
  support: '客服与帮助',
  supportChat: '小助手',
  supportTickets: '我的工单',
  withdrawal: '收益与提现',
  creatorApply: '创作者中心',
  cardReport: '举报内容',
  authorBlock: '黑名单',
  youthMode: '青少年模式',
  voiceLib: '角色声音',
  historyShare: '对话分享',
};
const rows = ref<ProductRow[]>([]),
  secondary = ref<ProductRow[]>([]),
  searchResults = ref<ProductRow[]>([]),
  data = ref<ProductRow>({}),
  selected = ref<ProductRow>();
const orders = ref<ProductRow[]>([]),
  earnings = ref<ProductRow>({});
const capabilities = ref<ProductRow>();
const pagination = ref<Record<string, string>>({});
const pageDepth: Record<string, number> = {};
const pageLabels: Record<string, string> = {
  posts: '动态',
  relations: '好友关系',
  threads: '聊天',
  ledger: '积分明细',
  orders: '订单',
  catalog: '商品',
  inventory: '装扮',
  withdrawals: '提现记录',
  invitations: '邀请记录',
  activities: '活动',
  tickets: '工单',
  comments: '评论',
  users: '搜索结果',
};
let activeSearch: string | undefined;
const pendingPurchases = ref<Record<string, ProductRow>>({});
const mentioned = ref('');
const
  emojiOpen = ref(false);
const voiceRoleId = ref(app.route.id || '');
const loading = ref(false),
  busy = ref(false),
  error = ref(''),
  success = ref(''),
  tab = ref('');
const recording = ref(false),
  recordingPending = ref(false);
let recorder: MediaRecorder | undefined,
  recordStream: MediaStream | undefined,
  recordTimeout: ReturnType<typeof setTimeout> | undefined;
function stopRecording() {
  recorder?.state === 'recording' && recorder.stop();
  recordStream?.getTracks().forEach((track) => track.stop());
  clearTimeout(recordTimeout);
  recording.value = false;
}
async function recordVoice() {
  if (recording.value) {
    stopRecording();
    return;
  }
  if (busy.value || recordingPending.value || !data.value.registration_available) return;
  const valid = current();
  recordingPending.value = true;
  error.value = '';
  try {
    if (!navigator.mediaDevices?.getUserMedia || !globalThis.MediaRecorder)
      throw new Error(
        '当前页面无法录音，请通过安全连接访问并允许使用麦克风，或改为上传录音。',
      );
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (!valid()) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    recordStream = stream;
    const mime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus'].find(
      (type) => MediaRecorder.isTypeSupported(type),
    );
    if (!mime) throw new Error('当前浏览器不支持所需录音格式，请上传音频文件。');
    recorder = new MediaRecorder(stream, { mimeType: mime });
    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      if (valid() && chunks.length)
        void registerVoiceFile(
          new File(
            chunks,
            '录制音色.' + (mime.includes('ogg') ? 'ogg' : 'webm'),
            { type: mime },
          ),
        );
    };
    recorder.start();
    recording.value = true;
    recordTimeout = setTimeout(stopRecording, 60000);
  } catch (e) {
    recordStream?.getTracks().forEach((t) => t.stop());
    if (valid()) { success.value = ''; error.value = (e as Error).message; }
  } finally {
    if (valid()) recordingPending.value = false;
  }
}
const form = reactive({
  text: '',
  title: '',
  target: '',
  search: '',
  pin: '',
  current_pin: '',
  age: '',
  amount: '',
  visibility: 'friends',
  stage: 'primary',
});
// Only unfinished text is cached. PINs, exchange codes and attachments are not.
let draftOwner = '',
  draftRoute = '',
  restoringDraft = false;
const draftFields = [
  'text',
  'title',
  'target',
  'search',
  'visibility',
] as const;
function saveDraft() {
  if (restoringDraft || !draftOwner || !draftRoute) return;
  try {
    sessionStorage.setItem(
      'xinyuzhou2:product-draft:' + draftOwner + ':' + draftRoute,
      JSON.stringify(
        Object.fromEntries(draftFields.map((field) => [field, form[field]])),
      ),
    );
  } catch {
    /* Storage may be disabled. */
  }
}
function restoreDraft() {
  saveDraft();
  restoringDraft = true;
  draftOwner = ownId.value;
  draftRoute = page.value + ':' + (app.route.id || '');
  Object.assign(form, {
    text: '',
    title: '',
    target: '',
    search: '',
    pin: '',
    current_pin: '',
    age: '',
    amount: '',
    visibility: 'friends',
    stage: 'primary',
  });
  try {
    const cached = JSON.parse(
      sessionStorage.getItem(
        'xinyuzhou2:product-draft:' + draftOwner + ':' + draftRoute,
      ) || '{}',
    );
    for (const field of draftFields)
      if (typeof cached[field] === 'string' && cached[field].length <= 8000)
        form[field] = cached[field];
  } catch {
    /* Invalid drafts must not prevent navigation. */
  }
  restoringDraft = false;
}
watch(form, saveDraft, { flush: 'sync' });
const lists = (value: any): ProductRow[] =>
  Array.isArray(value) ? value : value?.items || [];
const points = (value: unknown) =>
  (Number(value || 0) / 1000000).toLocaleString('zh-CN', {
    maximumFractionDigits: 6,
  });
const caption = (row: ProductRow) =>
  row.display?.name ||
  row.author?.display?.name ||
  row.author_name ||
  row.title ||
  row.name ||
  row.subject ||
  row.id;
const when = (value: string) =>
  value ? new Date(value).toLocaleString('zh-CN') : '';
const statusName = (status: string) =>
  ({
    running: '处理中',
    completed: '已完成',
    failed: '失败',
    cancelled: '已取消',
    uncertain: '结果待核实',
    pending: '待处理',
    approved: '已批准',
    rejected: '已拒绝',
    open: '待处理',
    answered: '已回复',
    closed: '已关闭',
    paid: '已支付',
    refunded: '已退款',
    active: '有效',
    pending_usage: '待核对用量',
    pending_reconcile: '待核对执行',
  })[status] || status;
const notifications = computed(() =>
  ['likesCollect', 'newFollows', 'commentsAt', 'sysMessages'].includes(
    page.value,
  ),
);
const notificationCategory = computed(
  () =>
    ({
      likesCollect: 'likes',
      newFollows: 'follows',
      commentsAt: 'comments',
      sysMessages: 'system',
    })[page.value] || '',
);
const community = computed(() =>
  ['moments', 'msgAdd', 'authorBlock'].includes(page.value),
);
const commerce = computed(() =>
  ['points', 'membership', 'withdrawal', 'dressingStore'].includes(page.value),
);
const support = computed(() =>
  ['support', 'supportChat', 'supportTickets'].includes(page.value),
);
let epoch = 0,
  loadSequence = 0,
  historyExpanded = false,
  stopEvents: (() => void) | undefined;
function current() {
  const n = epoch,
    key = app.key;
  return () => n === epoch && key === app.key;
}
async function load() {
  const identityValid = current(),
    sequence = ++loadSequence;
  const valid = () => identityValid() && sequence === loadSequence;
  loading.value = true;
  error.value = '';
  const pages: Record<string, string> = {};
  async function paged(path: string, slot: string, nested?: string) {
    let cursor = '',
      result: ProductRow = {},
      items: ProductRow[] = [];
    for (let i = 0; i < (pageDepth[slot] || 1); i++) {
      if (!valid()) return {};
      result = await api(
        path +
          (path.includes('?') ? '&' : '?') +
          'limit=30' +
          (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
      );
      const batch = nested ? result[nested] : result;
      items.push(...lists(batch));
      cursor = batch?.next_cursor || '';
      if (!cursor) break;
    }
    pages[slot] = cursor;
    const combined = {
      ...(nested ? result[nested] : result),
      items,
      next_cursor: cursor,
    };
    return nested ? { ...result, [nested]: combined } : combined;
  }
  try {
    if (!capabilities.value) {
      const available = await api('/product/capabilities');
      if (!valid()) return;
      capabilities.value = available;
    }
    let result: any,
      extra: any = [];
    if (notifications.value)
      result = await api(
        '/social/events?category=' + notificationCategory.value,
      );
    else if (page.value === 'moments')
      result = await paged('/social/posts', 'posts');
    else if (page.value === 'msgAdd' || page.value === 'authorBlock') {
      [result, extra] = await Promise.all([
        paged('/social/relations', 'relations'),
        paged('/social/threads', 'threads'),
      ]);
      if (page.value === 'msgAdd' && activeSearch !== undefined) {
        const found = await paged(
          '/social/users?q=' + encodeURIComponent(activeSearch),
          'users',
        );
        if (valid()) searchResults.value = lists(found);
      }
    } else if (page.value === 'socialChat') {
      [result, extra] = await Promise.all([
        api(
          '/social/threads/' +
            encodeURIComponent(app.route.id || '') +
            '/messages',
        ),
        api('/social/threads/' + encodeURIComponent(app.route.id || '')),
      ]);
    } else if (page.value === 'points') {
      const results = await Promise.all([
        api('/commerce/wallet'),
        paged('/commerce/ledger', 'ledger'),
        paged('/commerce/orders', 'orders'),
      ]);
      [result, extra] = results;
      if (valid()) orders.value = lists(results[2]);
    } else if (page.value === 'membership' || page.value === 'dressingStore') {
      [result, extra] = await Promise.all([
        paged('/commerce/catalog', 'catalog'),
        page.value === 'membership'
          ? api('/commerce/memberships')
          : paged('/commerce/inventory', 'inventory'),
      ]);
    } else if (page.value === 'withdrawal') {
      const results = await Promise.all([
        paged('/commerce/withdrawals', 'withdrawals'),
        api('/commerce/earnings'),
      ]);
      result = results[0];
      if (valid()) earnings.value = results[1];
    } else if (page.value === 'inviteReward')
      result = inviteView(await paged('/growth/invite', 'invitations', 'invitations'));
    else if (page.value === 'activityCenter')
      result = await paged('/growth/activities', 'activities');
    else if (page.value === 'creatorApply')
      result = await api('/creator/applications');
    else if (page.value === 'youthMode') result = await api('/safety');
    else if (page.value === 'voiceLib') result = await api('/voices');
    else if (page.value === 'historyShare')
      result = app.route.id ? await api('/shares/' + encodeURIComponent(app.route.id)) : await paged('/shares','shares');
    else if (support.value) result = await paged('/support/tickets', 'tickets');
    else result = { items: [] };
    if (!valid()) return;
    // Refresh an open detail with its parent list, without resetting its draft.
    const detailId = selected.value?.id;
    let detail: ProductRow | undefined;
    if (detailId && page.value === 'moments')
      extra = await paged(
        '/social/posts/' + encodeURIComponent(detailId) + '/comments',
        'comments',
      );
    else if (detailId && support.value) {
      const loaded = await api(
        '/support/tickets/' + encodeURIComponent(detailId),
      );
      detail = loaded;
      extra = loaded.messages;
    }
    if (!valid()) return;
    pagination.value = pages;
    const previousCursor = data.value.before_cursor;
    data.value = result || {};
    rows.value = historyExpanded
      ? mergeHistory(rows.value, lists(result))
      : lists(result);
    if (historyExpanded) data.value.before_cursor = previousCursor;
    if (
      (!support.value && page.value !== 'moments') ||
      selected.value?.id === detailId
    ) {
      secondary.value = lists(extra);
      if (detail) selected.value = detail;
    }
    if (page.value === 'points') rows.value = lists(extra);
    if (page.value === 'youthMode' && !form.age)
      form.age = String(result.age || '');
    if (page.value === 'socialChat') {
      data.value.thread = extra;
      secondary.value = extra.members || [];
      const through = Math.max(0, ...rows.value.map((r) => Number(r.seq) || 0));
      if (through)
        await api(
          '/social/threads/' + encodeURIComponent(app.route.id || '') + '/read',
          'POST',
          { through_seq: through },
        );
    }
  } catch (e) {
    if (valid()) error.value = (e as Error).message;
  } finally {
    if (valid()) loading.value = false;
  }
}
async function run(
  action: (request: typeof api) => Promise<any>,
  message = '已保存',
  refresh = true,
) {
  if (busy.value) return;
  const valid = current();
  // A late refresh must not overwrite the result of an action on this page.
  loadSequence++;
  loading.value = false;
  busy.value = true;
  error.value = '';
  success.value = '';
  const request: typeof api = async (...args) => {
    if (!valid()) throw new Error('会话身份已切换');
    const value = await api(...args);
    if (!valid()) throw new Error('会话身份已切换');
    return value;
  };
  try {
    const result = await action(request);
    if (!valid()) return;
    success.value = message;
    if (refresh) await load();
    if (valid() && community.value) void refreshMessageUnread();
    return result;
  } catch (e) {
    if (valid()) error.value = (e as Error).message;
  } finally {
    if (valid()) busy.value = false;
  }
}
const picker=ref<HTMLInputElement>();
const shots=ref<{file:File;url:string;id?:string}[]>([]);
const shotError = ref('');
const shotErrors = {
  count: '最多上传 6 张截图。',
  size: '每张截图不能超过 5 MB。',
  format: '请选择 PNG、JPEG 或 WebP 格式的截图。',
};
function invalidShot(event: Event) {
  if (busy.value || event.target !== picker.value || !picker.value?.isConnected) return;
  const reason = (event as CustomEvent<unknown>).detail;
  if (reason === 'count' || reason === 'size' || reason === 'format')
    shotError.value = shotErrors[reason];
}
function removeShot(i:number){
  shotError.value = '';
  URL.revokeObjectURL(shots.value.splice(i,1)[0].url);
}
function clearShots() {
  shotError.value = '';
  while (shots.value.length) removeShot(0);
}
watch([() => app.key, page, ownId], clearShots);
onBeforeUnmount(clearShots);
function pickShots(input:HTMLInputElement){
  if (busy.value || input !== picker.value || !input.files?.length) return;
  const files = Array.from(input.files);
  input.value = '';
  error.value = '';
  shotError.value = '';
  if (files.length + shots.value.length > 6) { shotError.value = shotErrors.count; return; }
  for (const file of files) {
    if (!['image/png','image/jpeg','image/webp'].includes(file.type)) {
      shotError.value = shotErrors.format;
      continue;
    }
    if (file.size > 5 * 1024 * 1024) { shotError.value = shotErrors.size; continue; }
    if(shots.value.some(s=>s.file.name===file.name && s.file.size===file.size && s.file.lastModified===file.lastModified)){
      shotError.value='已跳过重复截图。';continue;
    }
    shots.value.push({file,url:URL.createObjectURL(file)});
  }
}
async function submitCreator() {
  if (busy.value || loading.value || ['pending','approved'].includes(rows.value[0]?.status)) return;
  const statement = [form.text.trim(), form.target.trim() ? '联系方式：' + form.target.trim() : ''].filter(Boolean).join('\n');
  if (!form.text.trim() || !form.target.trim()) { error.value = '请填写联系方式和创作说明。'; return; }
  if (statement.length > 2000) { error.value = '联系方式与创作说明合计最多 2000 字，请精简后提交。'; return; }
  const valid = current(); busy.value = true; error.value = ''; success.value = '';
  try {
    if(shots.value.length<3){error.value='请至少添加 3 张作品截图。';return}
    for(const shot of shots.value){
      if(!shot.id)shot.id=(await uploadPortrait(shot.file)).id;
      if(!valid())return;
    }
    const row = await api('/creator/applications', 'POST', { statement,screenshots:shots.value.map(s=>s.id) });
    if (valid()) { rows.value = [row]; form.text = ''; form.target = '';clearShots(); }
  } catch (cause) {
    if (!valid()) return;
    if ((cause as { status?: number }).status === 409) await load();
    else error.value = (cause as Error).message;
  } finally { if (valid()) busy.value = false; }
}
async function createPost() {
  await run(async (api) => {
    await api('/social/posts', 'POST', {
      text: form.text,
      visibility: form.visibility,
    });
    form.text = '';
  }, '动态已发布');
}
async function searchUsers() {
  await run(
    async () => {
      selected.value = undefined;
      activeSearch = form.search;
      pageDepth.users = 1;
      await load();
    },
    '',
    false,
  );
}
async function relation(kind: string, id: string) {
  await run(
    (api) => api('/social/relations', 'POST', { target_id: id, kind }),
    kind === 'friend_request' ? '好友申请已发送' : '已更新',
  );
}
async function startThread(kind: string, id?: string) {
  const result = await run(
    (api) =>
      api('/social/threads', 'POST', {
        kind,
        member_ids:
          kind === 'direct'
            ? [id]
            : form.target.split(/[,，\s]+/).filter(Boolean),
        title: form.title,
      }),
    '',
    false,
  );
  if (result?.id) navigate('socialChat', result.id);
}
async function sendText() {
  await run(async (api) => {
    await api(
      '/social/threads/' + encodeURIComponent(app.route.id || '') + '/messages',
      'POST',
      { text: form.text },
    );
    form.text = '';
  }, '');
}
async function renameGroup() {
  await run(
    (request) =>
      request(
        '/social/threads/' + encodeURIComponent(app.route.id || ''),
        'PATCH',
        {
          title: form.title,
        },
      ),
    '群名称已更新',
  );
}
async function comments(row: ProductRow) {
  if (busy.value) return;
  selected.value = row;
  pageDepth.comments = 1;
  form.text = '';
  await run(
    async () => {
      await load();
    },
    '',
    false,
  );
}
async function sendComment() {
  if (!selected.value) return;
  await run(
    async (api) => {
      await api('/social/posts/' + selected.value!.id + '/comments', 'POST', {
        text: form.text,
        mentions: mentioned.value.split(/[,，\s]+/).filter(Boolean),
      });
      form.text = '';
      mentioned.value = '';
      await load();
    },
    '评论已发布',
    false,
  );
}
async function buy(row: ProductRow) {
  await run(async (api) => {
    const intent = pendingPurchases.value[row.id] || {
      product_id: row.id,
      request_id: randomId(),
    };
    pendingPurchases.value[row.id] = intent;
    savePurchases();
    const order = intent.id
      ? intent
      : await api(
          '/commerce/orders',
          'POST',
          { product_id: row.id },
          intent.request_id,
        );
    pendingPurchases.value[row.id] = order;
    savePurchases();
    try {
      await api('/commerce/orders/' + order.id + '/pay-sandbox', 'POST', {});
      delete pendingPurchases.value[row.id];
      savePurchases();
    } catch (error) {
      throw new Error(
        '订单已创建，支付结果尚未确认。请点击“继续此订单”或到积分中心查看原订单；不会自动重复购买。' +
          (error as Error).message,
      );
    }
  }, '沙箱支付成功，权益已入账');
}
async function payOrder(order: ProductRow) {
  await run(async (request) => {
    await request('/commerce/orders/' + order.id + '/pay-sandbox', 'POST', {});
    if (order.product_id) delete pendingPurchases.value[order.product_id];
    savePurchases();
  }, '沙箱支付成功，权益已入账');
}
function savePurchases() {
  try {
    sessionStorage.setItem(
      'xinyuzhou2:product-draft:' + ownId.value + ':purchase-orders',
      JSON.stringify(pendingPurchases.value),
    );
  } catch {
    /* The orders themselves are retained by the service. */
  }
}
async function more(slot: string) {
  await run(
    async () => {
      pageDepth[slot] = (pageDepth[slot] || 1) + 1;
      await load();
    },
    '',
    false,
  );
}
async function saveSafety(enabled: boolean) {
  await run(
    (api) =>
      api('/safety', 'PATCH', {
        age: Number(form.age),
        youth_enabled: enabled,
        ...(form.pin ? { pin: form.pin } : {}),
        ...(form.current_pin ? { current_pin: form.current_pin } : {}),
      }),
    '青少年模式设置已保存',
  );
  form.pin = '';
  form.current_pin = '';
}
async function copyInvite(link = false) {
  const code = data.value.code;
  const value = link ? new URL((playerPlatform?.publicPage ?? appPath('/')) + '#register?id=friend-' + code, location.origin).href : code;
  if (success.value === '专属链接已复制' || success.value === '好友邀请码已复制') success.value = '';
  if (await copyLinkText(value, '请手动复制')) success.value = link ? '专属链接已复制' : '好友邀请码已复制';
}
const rewardLabels: Record<string, string> = {
  claimed: '对话奖励已领取', inactive: '被邀请账号当前不可用', unavailable: '此邀请无对话奖励',
  waiting: '等待首次有效对话', ready: '对话奖励可领取',
};
function inviteExpiry(value?:string) {
  return value ? new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'long',day:'numeric',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'}) : '下一个凌晨 4 点';
}
const expectedExpiry=ref<string>();
watch(()=>data.value.claim_expires_at,(value,_,cleanup)=>{
  expectedExpiry.value=value;
  if(!value)return;
  const remaining=Date.parse(value)-Date.now();
  if(!(remaining>0 && remaining<=86400000)){
    expectedExpiry.value=undefined;
    return;
  }
  const timer=window.setTimeout(()=>{expectedExpiry.value=undefined;},remaining);
  cleanup(()=>window.clearTimeout(timer));
});
async function claimInvites() {
  const valid=current();
  const result=await run(request=>request('/growth/invite/claim','POST',{all:true}),'');
  if(valid() && result)success.value=result.awarded
    ? '已领取 '+points(result.awarded)+' 限时通用电量，'+inviteExpiry(result.expires_at)+' 到期。'+
      (Number(result.remaining)>0?'剩余 '+points(result.remaining)+' 电量可稍后领取。':'')
    : '暂无可领取的奖励。';
}
function refreshInvite() {
  if (!document.hidden && page.value === 'inviteReward' && app.businessMode && !busy.value) void load();
}
document.addEventListener('visibilitychange', refreshInvite);
function reportContent() {
  return run(
    (api) =>
      api('/reports', 'POST', {
        target_type: 'publication',
        target_id: app.route.id || form.target,
        reason: form.text,
      }),
    '举报已提交，小芯会火速处理！',
    false,
  );
}
async function uploadVoice(event: Event) {
  const input = event.target as HTMLInputElement,
    file = input.files?.[0];
  input.value = '';
  if (!file) return;
  await registerVoiceFile(file);
}
async function registerVoiceFile(file: File) {
  if (busy.value || !data.value.registration_available) return;
  if (!file.size || file.size > 5 * 1024 * 1024) {
    error.value = '请选择非空且不超过 5 MB 的音频';
    return;
  }
  const valid = current();
  await run(async (api) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192)
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    if (!valid()) return;
    const job = await api('/voices/registrations', 'POST', {
      name: form.title || file.name,
      data: btoa(binary),
      mime: file.type,
      model: 'cosyvoice-v3.5-plus',
    });
    if (!valid()) return;
    selected.value = job;
    const result = await voiceJob(job, (status) => {
      if (valid()) success.value = status;
    }, (latest) => { if (valid()) selected.value = latest; });
    if (valid()) selected.value = result;
  }, '音色注册已完成');
}
async function bindVoice(row: ProductRow, remove = false) {
  const valid = current();
  await run(
    async (request) => {
      const started = await request(
        '/voices/' + encodeURIComponent(row.id) + '/binding',
        remove ? 'DELETE' : 'POST',
        {},
      );
      if (!valid()) return;
      selected.value = started;
      const result = await voiceJob(started, (status) => {
        if (valid()) success.value = status;
      });
      if (!valid()) return;
      selected.value = result;
      const configuration = await new GatewayApi(app.key).request(
        'configurations',
      );
      if (valid()) {
        app.configurations = configuration.data || [];
        app.defaultConfiguration = configuration.default || '';
      }
    },
    remove ? '已解除音色绑定' : '音色已启用，可以选择给角色使用',
  );
}
let libraryStream: VoiceStream | undefined;
const voicePreviewText = ref('你好，很高兴与你相遇，欢迎试听我的声音。');
const voicePreviewInput = ref<HTMLTextAreaElement>();
const libraryPlaying = ref(false);
let libraryEpoch = 0;
function stopLibraryVoice() { libraryEpoch++; libraryStream?.close(); libraryStream = undefined; libraryPlaying.value = false; }
async function previewVoice(row: ProductRow) {
  if (busy.value) return;
  const text = voicePreviewText.value.trim();
  if (!text || text.length > 200) { error.value = '请输入 1～200 字符的试听文本。'; voicePreviewInput.value?.focus(); return; }
  const identityValid = current();
  stopLibraryVoice();
  const revision = libraryEpoch;
  const valid = () => identityValid() && revision === libraryEpoch;
  const stream = libraryStream = new VoiceStream(playing => { if(valid()) { libraryPlaying.value = playing; if(playing) success.value = '正在试听'; } });
  libraryPlaying.value = true;
  error.value = ''; success.value = '正在准备试听…';
  try {
    await stream.prepare();
    const started = await stream.start('/voices/tts', { voice_id: row.id, text });
    if (!valid()) return;
    const audio_url = await stream.play(started.id);
    if (!valid()) { URL.revokeObjectURL(audio_url); return; }
    if (selected.value?.audio_url) URL.revokeObjectURL(selected.value.audio_url);
    selected.value = { ...row, ...started, status:'completed', audio_url };
    success.value = '试听已生成，可重复播放';
  } catch (e) {
    if (valid()) { error.value = (e as Error).message; success.value = ''; stopLibraryVoice(); }
  }
}
async function removeVoice(row: ProductRow) {
  const valid = current();
  await run(async (request) => {
    const started = await request(
      '/voices/' + encodeURIComponent(row.id),
      'DELETE',
      {},
    );
    selected.value = started;
    const result = await voiceJob(started, (status) => {
      if (valid()) success.value = status;
    }, (latest) => { if (valid()) selected.value = latest; });
    if (valid()) selected.value = result;
  }, '音色已删除');
}
async function changeMembers(remove?: string) {
  const id = app.route.id;
  await run(
    (request) =>
      request(
        '/social/threads/' + id + '/members',
        'PATCH',
        remove
          ? { remove: [remove] }
          : { add: form.target.split(/[,，\s]+/).filter(Boolean) },
      ),
    '成员已更新',
  );
}
async function revokeShare() {
  const id=data.value.id;
  if (!id || !data.value.owned || !confirm('撤回后，原分享链接将失效。确认撤回？')) return;
  const deleted=await run(request=>request('/shares/'+id,'DELETE',{}),'分享已撤回',false);
  if (deleted?.deleted && data.value.id===id) {
    data.value={};
    navigate('historyShare');
  }
}
function shareUrl() {
  const url = publicPlayerUrl();
  url.hash = 'historyShare?id=' + encodeURIComponent(app.route.id || '');
  return url.href;
}
async function copyShare() {
  if (await copyLinkText(shareUrl(), 'history') && playerPlatform) notify('链接已复制');
}
async function equip(row: ProductRow) {
  await run(
    async (request) => {
      await request('/commerce/inventory/' + row.id + '/equip', 'POST', {
        equipped: !row.equipped,
      });
      await refreshDecorations();
    },
    row.equipped ? '已卸下装扮' : '已应用装扮',
  );
}
function mergeHistory(previous: ProductRow[], incoming: ProductRow[]) {
  const merged = new Map(previous.map((row) => [row.id || row.seq, row]));
  for (const row of incoming) merged.set(row.id || row.seq, row);
  return [...merged.values()].sort(
    (a, b) => (Number(a.seq) - Number(b.seq)) * (notifications.value ? -1 : 1),
  );
}
async function older() {
  const cursor = data.value.before_cursor;
  if (!cursor) return;
  await run(
    async (request) => {
      const path = notifications.value
        ? '/social/events?category=' + notificationCategory.value
        : '/social/threads/' + app.route.id + '/messages?';
      const result = await request(
        path + (path.endsWith('?') ? '' : '&') + 'before=' + cursor,
      );
      rows.value = mergeHistory(rows.value, result.items);
      historyExpanded = true;
      data.value.before_cursor = result.before_cursor;
    },
    '',
    false,
  );
}
async function useVoice(row: ProductRow) {
  if (busy.value || !row.available || !row.configuration_id) return;
  const role = app.data.roles.find((r) => r.id === voiceRoleId.value);
  if (!role) {
    error.value = '请先选择要使用音色的角色。';
    return;
  }
  await run(() => saveRole({ ...role, voiceConfigurationId: row.configuration_id }, false),
    '角色音色已保存，新会话生效；已有会话保留原设定。', false);
}
watch(
  () => [page.value, app.route.id, app.key, app.businessMode, ownId.value],
  () => {
    epoch++;
    loadSequence++;
    historyExpanded = false;
    for (const slot of Object.keys(pageDepth)) delete pageDepth[slot];
    pagination.value = {};
    pendingPurchases.value = {};
    try {
      const cached = JSON.parse(
        sessionStorage.getItem(
          'xinyuzhou2:product-draft:' + ownId.value + ':purchase-orders',
        ) || '{}',
      );
      for (const [product, order] of Object.entries(cached))
        if (
          order &&
          (typeof (order as ProductRow).id === 'string' ||
            typeof (order as ProductRow).request_id === 'string')
        )
          pendingPurchases.value[product] = order as ProductRow;
    } catch {
      /* Ignore invalid local drafts. */
    }
    restoreDraft();
    activeSearch = form.search.trim() || undefined;
    stopRecording();
    stopLibraryVoice();
    recordingPending.value = false;
    if (selected.value?.audio_url)
      URL.revokeObjectURL(selected.value.audio_url);
    rows.value = [];
    secondary.value = [];
    searchResults.value = [];
    data.value = {};
    selected.value = undefined;
    orders.value = [];
    earnings.value = {};
    capabilities.value = undefined;
    mentioned.value = '';
    voiceRoleId.value = app.route.id || '';
    emojiOpen.value = false;
    busy.value = false;
    success.value = '';
    tab.value = '';
    stopEvents?.();
    if (support.value || ['likesCollect','newFollows','commentsAt','sysMessages'].includes(page.value)) return; // Dedicated views own their reads and subscriptions.
    if (app.businessMode) {
      if (community.value || page.value === 'socialChat') {
        const valid = current();
        stopEvents = watchSocialPage(async () => {
          if (valid() && !busy.value && !loading.value) await load();
        });
      } else void load();
    } else error.value = '请先登录。';
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', refreshInvite);
  saveDraft();
  epoch++;
  stopLibraryVoice();
  stopRecording();
  if (selected.value?.audio_url) URL.revokeObjectURL(selected.value.audio_url);
  stopEvents?.();
});
</script>

<template>
  <SupportAssistant v-if="support" :key="app.key + ':' + ownId" />
  <InteractionInbox v-else-if="page === 'likesCollect' || page === 'commentsAt'" :key="app.key + ':' + ownId" />
  <MessageNotifications v-else-if="page === 'sysMessages' || page === 'newFollows'" :key="app.key + ':' + ownId + ':' + page" :category="page === 'newFollows' ? 'follows' : 'system'" />
  <section v-else class="product-page">
    <header class="product-heading">
      <BackButton @click="back" />
      <div class="page-heading-copy">
        <span class="eyebrow page-ornament" lang="en" aria-hidden="true">YOUR UNIVERSE</span>
        <h1 v-if="page === 'creatorApply'">{{ !data.items ? '创作者' : rows[0]?.status === 'approved' ? '创作者中心' : '创作者申请' }}</h1>
        <h1 v-else>{{ titles[page] || '芯宇宙' }}</h1>
      </div>
      <button
        v-if="page !== 'creatorApply'"
        class="icon-button"
        aria-label="刷新"
        :disabled="loading || busy"
        @click="load"
      >
        <Icon name="refresh" />
      </button>
    </header>
    <p v-if="error" class="product-error status-banner" role="alert">
      {{ error }} <button class="quiet" @click="load">重试</button>
    </p>
    <p v-if="success" class="product-success status-banner" role="status">{{ success }}</p>
    <div v-if="loading && !rows.length" class="product-loading" role="status">
      ···
    </div>

    <template v-if="notifications">
      <button
        v-if="data.before_cursor"
        class="quiet"
        :disabled="busy"
        @click="older"
      >
        更早的通知
      </button>
      <button
        v-if="rows.length"
        class="quiet"
        :disabled="busy"
        @click="
          run(
            (api) =>
              api('/social/events/read', 'POST', {
                category: notificationCategory,
                through_seq: Math.max(...rows.map((r) => Number(r.seq) || 0)),
              }),
            '已标为已读',
          )
        "
      >
        全部标为已读
      </button>
      <article
        v-for="row in rows"
        :key="row.id || row.seq"
        class="product-card glass"
      >
        <small>{{ when(row.created_at) }}</small>
        <h3>{{ row.kind === 'like' ? '收到新的赞' : row.title || row.kind || row.type }}</h3>
        <p>
          {{
            row.text || row.payload?.text || row.payload?.reason || row.message
          }}
        </p>
        <button v-if="row.kind === 'like' && row.payload?.target_type === 'publication'" class="quiet" @click="navigate({ page: 'cardDetail', id: row.resource_id, tab: 'public' })">查看作品</button>
        <button
          v-if="['message', 'thread_joined'].includes(row.kind)"
          class="quiet"
          @click="navigate('socialChat', row.resource_id)"
        >
          打开对话
        </button>
      </article>
    </template>

    <template v-else-if="page === 'moments'">
      <form v-validate
        class="product-card glass product-form"
        @submit.prevent="createPost"
      >
        <textarea
          v-model="form.text"
          aria-label="发布动态"
          placeholder="分享此刻的故事…"
          maxlength="4000"
          required
        />
        <div class="product-actions">
          <select v-model="form.visibility" aria-label="动态可见范围">
            <option value="friends">好友可见</option>
            <option value="public">公开</option></select
          ><button class="button primary" :disabled="busy">
            发布
          </button>
        </div>
      </form>
      <article v-for="row in rows" :key="row.id" class="product-card glass">
        <header>
          <button
            class="quiet"
            @click="navigate('authorProfile', row.account_id)"
          >
            {{ row.author_name || row.display?.name || row.account_id }}</button
          ><small>{{ when(row.created_at) }}</small>
        </header>
        <p class="product-prose">{{ row.text }}</p>
        <footer class="product-actions">
          <button
            class="quiet"
            :disabled="busy"
            @click="
              run(
                (api) =>
                  api('/social/posts/' + row.id + '/like', 'POST', {
                    liked: !row.liked,
                  }),
                '',
              )
            "
          >
            {{ row.liked ? '取消赞' : '点赞' }}
            {{ row.likes || row.like_count || 0 }}</button
          ><button class="quiet" @click="comments(row)">
            评论 {{ row.comments || row.comment_count || 0 }}</button
          ><button
            v-if="row.account_id === ownId"
            class="quiet"
            @click="
              run(async (api) => {
                await api('/social/posts/' + row.id, 'DELETE');
                if (selected?.id === row.id) selected = undefined;
              }, '已删除')
            "
          >
            删除
          </button>
        </footer>
      </article>
      <section v-if="selected" class="product-card glass">
        <h2>评论</h2>
        <p v-for="row in secondary" :key="row.id">
          <b>{{ row.author_name || row.account_id }}</b> {{ row.text }}
          <button
            v-if="row.account_id === ownId"
            class="quiet"
            :disabled="busy"
            @click="
              run(
                (api) => api('/social/comments/' + row.id, 'DELETE'),
                '评论已删除',
              )
            "
          >
            删除评论
          </button>
        </p>
        <label class="product-form"
          >提及账号（可选，最多10人）<input
            v-model="mentioned"
            aria-label="提及账号"
            placeholder="账号 ID，逗号分隔"
        /></label>
        <form v-validate class="product-inline" @submit.prevent="sendComment">
          <input
            v-model="form.text"
            aria-label="评论内容"
            maxlength="2000"
            required
          /><button class="button primary" :disabled="busy">发送</button>
        </form>
        <button class="quiet" @click="selected = undefined">收起</button>
      </section>
    </template>

    <template v-else-if="page === 'msgAdd' || page === 'authorBlock'">
      <form v-validate
        v-if="page === 'msgAdd'"
        class="product-inline"
        @submit.prevent="searchUsers"
      >
        <input
          v-model="form.search"
          placeholder="搜索用户昵称或账号 ID"
          aria-label="搜索用户"
          required
        /><button class="button" :disabled="busy">搜索</button>
      </form>
      <article
        v-for="row in searchResults"
        :key="row.id"
        class="product-card glass"
      >
        <h3>{{ caption(row) }}</h3>
        <small>{{ row.id }}</small>
        <div class="product-actions">
          <button
            class="button"
            :disabled="busy"
            @click="relation('friend_request', row.id)"
          >
            添加好友</button
          ><button class="quiet" @click="relation('follow', row.id)">
            关注
          </button>
        </div>
      </article>
      <h2>{{ page === 'authorBlock' ? '已拉黑' : '好友与关系' }}</h2>
      <article
        v-for="row in rows.filter(
          (r) => page !== 'authorBlock' || r.kind === 'block',
        )"
        :key="row.id"
        class="product-card glass"
      >
        <h3>
          {{
            row.account_id === ownId
              ? row.target_name || row.target_id
              : row.requester_name || row.account_id
          }}
        </h3>
        <p>{{ row.kind }} · {{ statusName(row.status) }}</p>
        <div class="product-actions">
          <button
            v-if="
              row.kind === 'friend_request' &&
              row.target_id === ownId &&
              row.status === 'pending'
            "
            class="button"
            :disabled="busy"
            @click="
              run(
                (api) =>
                  api('/social/friends/' + row.id + '/accept', 'POST', {}),
                '已成为好友',
              )
            "
          >
            接受</button
          ><button
            v-if="row.kind === 'friend' || row.status === 'accepted'"
            class="button"
            @click="
              startThread(
                'direct',
                row.account_id === ownId ? row.target_id : row.account_id,
              )
            "
          >
            发消息</button
          ><button
            class="quiet"
            @click="
              run(
                (api) => api('/social/relations/' + row.id, 'DELETE'),
                row.kind === 'block' ? '已解除拉黑' : '已移除',
              )
            "
          >
            {{ row.kind === 'block' ? '解除拉黑' : '移除' }}
          </button>
        </div>
      </article>
      <form v-validate
        v-if="page === 'msgAdd'"
        class="product-card glass product-form"
        @submit.prevent="startThread('group')"
      >
        <h2>创建群聊</h2>
        <label
          >群名称<input v-model="form.title" required maxlength="100" /></label
        ><label
          >好友账号 ID<input
            v-model="form.target"
            placeholder="多个账号用逗号分隔"
            required /></label
        ><button class="button primary" :disabled="busy">创建群聊</button>
      </form>
      <button
        v-for="row in secondary.filter((r) => r.kind)"
        :key="row.id"
        class="product-card product-row glass"
        @click="navigate('socialChat', row.id)"
      >
        <span>{{ row.title || '好友私信' }}</span
        ><Icon name="right" />
      </button>
    </template>

    <template v-else-if="page === 'socialChat'">
      <button
        v-if="data.before_cursor"
        class="quiet"
        :disabled="busy"
        @click="older"
      >
        更早的消息
      </button>
      <details v-if="data.thread?.kind === 'group'" class="product-card glass">
        <summary>{{ data.thread.title }} · 群成员</summary>
        <form v-validate
          v-if="data.thread.owner_id === ownId"
          class="product-inline"
          @submit.prevent="renameGroup"
        >
          <input
            v-model="form.title"
            aria-label="新群名称"
            maxlength="100"
            required
          />
          <button class="button" :disabled="busy">修改群名称</button>
        </form>
        <p v-for="member in secondary" :key="member.account_id">
          {{ member.name || member.account_id }}
          <button
            v-if="data.thread.owner_id === ownId && member.account_id !== ownId"
            class="quiet"
            :disabled="busy"
            @click="changeMembers(member.account_id)"
          >
            移除
          </button>
        </p>
        <form v-validate
          v-if="data.thread.owner_id === ownId"
          class="product-inline"
          @submit.prevent="changeMembers()"
        >
          <input
            v-model="form.target"
            placeholder="邀请好友账号 ID，逗号分隔"
            required
          /><button class="button" :disabled="busy">邀请</button>
        </form>
      </details>
      <div class="social-timeline">
        <article v-for="row in rows" :key="row.id" class="social-message glass">
          <small
            >{{ row.sender_name || row.account_id }} ·
            {{ when(row.created_at) }}</small
          >
          <p>{{ row.text }}</p>
        </article>
      </div>
      <form v-validate
        class="product-inline social-composer glass"
        @submit.prevent="sendText"
      >
        <button
          type="button"
          class="icon-button"
          aria-label="表情"
          :aria-expanded="emojiOpen"
          @click="emojiOpen = !emojiOpen"
        >
          ☺
        </button>
        <input
          v-model="form.text"
          aria-label="真人聊天输入"
          placeholder="说点什么…"
          maxlength="4000"
          required
        /><button class="button primary" :disabled="busy">发送</button>
      </form>
      <div v-if="emojiOpen" class="product-actions glass product-card">
        <button
          v-for="emoji in ['😊', '😂', '🥹', '🤔', '🙌', '❤️', '✨', '👋']"
          :key="emoji"
          class="quiet"
          :aria-label="'插入表情 ' + emoji"
          @click="
            form.text += emoji;
            emojiOpen = false;
          "
        >
          {{ emoji }}
        </button>
      </div>
    </template>

    <template v-else-if="commerce">
      <nav class="product-tabs">
        <button
          :class="{ active: page === 'points' }"
          @click="navigate('points')"
        >
          积分</button
        ><button
          :class="{ active: page === 'membership' }"
          @click="navigate('membership')"
        >
          会员</button
        ><button
          :class="{ active: page === 'dressingStore' }"
          @click="navigate('dressingStore')"
        >
          装扮</button
        ><button
          :class="{ active: page === 'withdrawal' }"
          @click="navigate('withdrawal')"
        >
          收益
        </button>
      </nav>
      <p class="product-notice">
        {{
          !playerPlatform && capabilities?.payments?.available
            ? '沙箱支付仅供模拟体验，不产生真实收付款。'
            : '当前支付未开放，已有账单仍可查询。'
        }}
      </p>
      <template v-if="page === 'points'"
        ><div class="product-stats glass">
          <div>
            <small>可用积分</small
            ><strong>{{
              points(data.available ?? data.available_balance ?? data.balance)
            }}</strong>
          </div>
          <div>
            <small>预占积分</small
            ><strong>{{ points(data.reserved ?? data.held) }}</strong>
          </div>
        </div>
        <h2>积分明细</h2>
        <article
          v-for="row in rows"
          :key="row.id || row.operation_id"
          class="product-card glass product-row"
        >
          <div>
            <b>{{ ledgerReason(row.reason) || row.reason || row.kind }}</b
            ><small>{{ when(row.created_at) }}</small>
          </div>
          <strong>{{ points(row.amount) }}</strong>
        </article>
        <h2>我的订单</h2>
        <article
          v-for="order in orders"
          :key="order.id"
          class="product-card glass"
        >
          <h3>{{ order.snapshot?.name }}</h3>
          <p>{{ statusName(order.status) }}</p>
          <p v-if="order.snapshot?.kind === 'membership' && ['paid', 'pending'].includes(order.status)">月卡开通和续费支付后不支持退款。</p>
          <button
            v-if="order.status === 'pending'"
            class="button"
            :disabled="!!playerPlatform || busy || !capabilities?.payments?.available"
            @click="payOrder(order)"
          >
            继续支付原订单
          </button>
          <button
            v-if="!playerPlatform && order.status === 'paid' && order.snapshot?.kind !== 'membership'"
            class="quiet"
            :disabled="busy"
            @click="
              run(
                (request) =>
                  request(
                    '/commerce/orders/' + order.id + '/refund',
                    'POST',
                    {},
                  ),
                '沙箱退款已完成',
              )
            "
          >
            沙箱退款
          </button>
        </article></template
      >
      <template v-else-if="page === 'membership' || page === 'dressingStore'">
        <div v-if="page === 'membership'" class="product-card glass">
          <h2>会员权益</h2>
          <p v-for="row in secondary" :key="row.id">
            {{ row.name || row.product_id }} ·
            {{ row.expires_at ? when(row.expires_at) : statusName(row.status) }}
          </p>
          <button
            class="button"
            :disabled="busy"
            @click="
              run((api) => api('/commerce/checkins', 'POST', {}), '签到已完成')
            "
          >
            每日签到
          </button>
        </div>
        <div class="product-grid">
          <article
            v-for="row in rows.filter((r) =>
              page === 'dressingStore'
                ? r.kind === 'decoration'
                : r.kind !== 'decoration',
            )"
            :key="row.id"
            class="product-card glass"
          >
            <h3>{{ row.name }}</h3>
            <p>{{ row.description }}</p>
            <strong>{{
              row.price_minor !== undefined
                ? '¥ ' + (row.price_minor / 100).toFixed(2)
                : points(row.price) + ' 积分'
            }}</strong>
            <p>
              {{
                row.config?.credits
                  ? points(row.config.credits) + ' 积分'
                  : row.config?.label || ''
              }}
            </p>
            <p v-if="row.kind === 'membership'">月卡开通和续费支付后不支持退款，到期不自动扣款。</p>
            <button
              class="button primary"
              :disabled="!!playerPlatform || busy || !capabilities?.payments?.available"
              @click="buy(row)"
            >
              {{ pendingPurchases[row.id] ? '继续此订单' : '沙箱购买' }}
            </button>
          </article>
        </div>
        <RedeemCode v-if="page === 'membership'" :key="app.key" @redeemed="load" />
        <template v-if="page === 'dressingStore'"
          ><h2>我的装扮</h2>
          <article
            v-for="row in secondary"
            :key="row.id"
            class="product-card glass product-row"
          >
            <span>{{ row.name || row.product_id }}</span
            ><button class="button" @click="equip(row)">
              {{ row.equipped ? '卸下' : '使用' }}
            </button>
          </article></template
        >
      </template>
      <template v-else
        ><form v-if="!playerPlatform" v-validate
          class="product-card glass product-form"
          @submit.prevent="
            run(
              (api) =>
                api('/commerce/withdrawals', 'POST', {
                  amount: Math.round(Number(form.amount) * 1000000),
                }),
              '沙箱提现申请已提交',
            )
          "
        >
          <label
            >申请金额<input
              v-model="form.amount"
              type="number"
              min="0.000001"
              step="0.000001"
              required
          /></label>
          <p>
            可提现收益 {{ points(earnings.withdrawable) }} · 待结算
            {{ points(earnings.pending) }}
          </p>
          <p class="muted">仅可申请已确认收益；充值与赠送积分不可提现。</p>
          <button class="button" :disabled="busy">提交沙箱申请</button>
        </form>
        <article v-for="row in rows" :key="row.id" class="product-card glass">
          {{ points(row.amount) }} · {{ statusName(row.status) }}
          <p>{{ row.reason }}</p>
        </article></template
      >
    </template>

    <template v-else-if="page === 'inviteReward'"
      ><div class="product-card glass">
        <h2>我的好友邀请码</h2>
        <code>{{ data.code || '—' }}</code>
        <button class="quiet" :disabled="!data.code" @click="copyInvite()">复制邀请码</button>
        <button class="quiet" :disabled="!data.code" @click="copyInvite(true)">复制专属链接</button>
        <button class="quiet" :disabled="busy || loading" @click="load()">刷新</button>
        <div class="invite-claim">
          <div class="invite-amount">
            <div>可领取奖励</div>
            <strong>{{ points(data.claimable_amount) }}</strong> 电量
          </div>
          <button type="button" class="button primary" :disabled="loading || busy || !(Number(data.claimable_amount)>0)" @click="claimInvites">
            <Gift :size="16"/>{{busy?'领取中…':'一键领取'}}
          </button>
          <small>未领取可累计。领取后转为限时通用电量，{{inviteExpiry(expectedExpiry)}} 到期（北京时间）。</small>
        </div>
        <details>
          <summary>详细规则</summary>
          <template v-if="data.policy?.enabled">
            <p v-if="Number(data.policy.bind_reward)>0">好友首次通过邀请注册成功后，你和好友各可领取 {{ points(data.policy.bind_reward) }} 电量。</p>
            <p v-if="Number(data.policy.conversation_reward)>0">好友首次完成有效对话后，你可再领取 {{ points(data.policy.conversation_reward) }} 电量。</p>
            <p v-if="!Number(data.policy.bind_reward)&&!Number(data.policy.conversation_reward)">当前新邀请暂无电量奖励。</p>
            <p>每天凌晨 4 点到期。钱包容量不足时，剩余奖励保留至下次领取。</p>
          </template>
          <p v-else>邀请活动未开放，暂不接受新绑定。已有奖励按绑定时的规则保留。</p>
          <p>注销后可重新注册。原邮箱已计入过邀请的，不再增加邀请人数，双方也不会重复获奖。</p>
          <p>新用户只能在注册时选填一个好友码。注册后不能补填或更换。开场、失败和取消不算有效对话。</p>
        </details>
        <h3>我的邀请人</h3>
        <p v-if="data.binding_frozen">历史绑定待核对</p>
        <p v-else-if="data.inviter_id">已绑定 {{ data.inviter_name || data.inviter_id }} · {{ when(data.bound_at) }}。这次邀请计入对方人数。</p>
        <p v-else-if="data.code">未绑定，注册后不能补填。</p>
        <p v-if="Number(data.registration_pending)>0">注册邀请奖励待领取 {{points(data.registration_pending)}} 电量</p>
        <p v-if="Number(data.registration_awarded) > 0">注册邀请奖励已到账 {{ points(data.registration_awarded) }} 电量</p>
        <h3>我邀请的人</h3>
        <p>已邀请 {{ data.invited_count || 0 }} 人 · 待领取 {{ (data.claimable_count || 0) - (Number(data.registration_pending)>0 ? 1 : 0) }} 笔<template v-if="data.rewarded_count"> · <span class="invite-paid">已发奖 {{ data.rewarded_count }} 人</span></template></p>
      </div>
      <article
        v-for="invite in lists(data.invitations)"
        :key="invite.account_id"
        class="product-card glass"
      >
        <h3>{{ invite.name || invite.account_id }}</h3>
        <p>{{ when(invite.bound_at) }}<template v-if="invite.status!=='unavailable'"> · {{ rewardLabels[invite.status] }}</template></p>
        <p v-if="Number(invite.pending)>0">待领取 {{ points(invite.pending) }} 电量</p>
        <p v-if="Number(invite.awarded)>0">已到账 {{ points(invite.awarded) }} 电量</p>
        <p v-else-if="!Number(invite.pending)&&invite.status==='unavailable'">暂无奖励</p>
      </article>
      <article
        v-for="row in lists(data.rewards)"
        :key="row.id"
        class="product-card glass"
      >
        {{ row.reason }} {{ points(row.amount) }}
      </article></template
    >

    <template v-else-if="page === 'activityCenter'">
      <RedeemCode :key="app.key" />
      <article v-for="row in rows" :key="row.id" class="product-card glass">
        <h2>{{ row.title || row.name }}</h2>
        <p class="product-prose">{{ row.description }}</p>
        <small>{{ when(row.ends_at) }}</small>
        <form v-validate
          class="product-form"
          @submit.prevent="
            run(
              (api) =>
                api('/growth/activities/' + row.id + '/join', 'POST', {
                  evidence: [form.target, form.text].filter(Boolean).join('\n'),
                }),
              '参与材料已提交',
            )
          "
        >
          <input
            v-model="form.target"
            placeholder="参与链接"
            aria-label="参与链接"
          /><textarea
            v-model="form.text"
            placeholder="参与说明"
            aria-label="参与说明"
          /><button class="button" :disabled="busy">提交参与</button>
        </form>
        <div class="product-actions">
          <button
            v-for="stage in ['primary', 'secondary']"
            :key="stage"
            class="quiet"
            :disabled="busy"
            @click="
              run(
                (api) =>
                  api('/growth/activities/' + row.id + '/claim', 'POST', {
                    stage,
                  }),
                '奖励已到账',
              )
            "
          >
            {{ stage === 'primary' ? '领取首轮奖励' : '领取二轮奖励' }}
          </button>
        </div>
      </article></template
    >

    <template v-else-if="page === 'creatorApply'">
      <section v-if="rows[0]?.status === 'pending'" class="product-card glass" role="status"><h2>审核中</h2><p>申请正在审核中，审核结果将通过站内通知告知。</p></section>
      <CreatorWorkEarnings v-else-if="v1Features.creatorCenter && rows[0]?.status === 'approved'" :key="app.key + ':creator-center'" standalone @denied="load" />
      <section v-else-if="rows[0]?.status === 'approved'" class="product-card glass" role="status"><h2>已是创作者</h2><p>创作者收益与作品数据即将开放。</p></section>
      <template v-else-if="data.items">
        <section v-if="['rejected','revoked'].includes(rows[0]?.status)" class="product-card glass"><h2>{{rows[0].status==='revoked'?'创作者标记已撤销':'审核未通过'}}</h2><p>{{ rows[0].reason || '请补充创作说明后重新申请。' }}</p></section>
        <form v-validate class="product-card glass product-form" novalidate @submit.prevent="submitCreator">
          <label><span>联系方式 <span aria-hidden="true">*</span></span><input v-model="form.target" maxlength="100" required aria-describedby="creator-contact-help" /></label>
          <small id="creator-contact-help">请填写可联系的邮箱或社交账号，仅用于申请审核。</small>
          <label><span>创作说明 <span aria-hidden="true">*</span></span><textarea v-model="form.text" maxlength="2000" required /></label>
          <div class="xy-shots">
            <div class="xy-shots__label">作品截图 <em>*</em><small>至少 3 张 · 其他平台也可以</small></div>
            <input :key="app.key + ':' + ownId" ref="picker" hidden type="file" multiple accept="image/jpeg,image/png,image/webp" aria-label="作品截图" :disabled="busy" @invalid-image="invalidShot" @change="pickShots($event.target as HTMLInputElement)">
            <div class="xy-shots__grid">
              <figure class="xy-shot" v-for="(shot,i) in shots" :key="shot.url">
                <img :src="shot.url" :alt="'作品截图 '+(i+1)">
                <button type="button" class="xy-shot__x" :disabled="busy" :aria-label="'移除截图 '+(i+1)" @click="removeShot(i)"><X :size="15"/></button>
              </figure>
              <button v-if="shots.length<6" type="button" class="xy-shot-add" :disabled="busy" @click="picker?.click()"><Plus :size="21"/>添加截图<small>最多 6 张</small></button>
            </div>
            <p v-if="shotError" class="status-banner" role="alert">{{ shotError }}</p>
            <p class="xy-shots__help">请上传已发布作品的页面截图，每张不超过 5 MB。已添加 {{shots.length}} 张。</p>
          </div>
          <button class="button primary" :disabled="busy || loading">{{busy?'正在提交…':'提交申请'}}</button>
        </form>
      </template>
    </template>
    <template v-else-if="page === 'cardReport'"
      ><form v-validate
        class="product-card glass product-form"
        @submit.prevent="reportContent"
      >
        <input
          v-if="!app.route.id"
          v-model="form.target"
          placeholder="作品 ID"
          required
        /><label
          >举报原因<textarea
            v-model="form.text"
            maxlength="2000"
            required
          /></label
        ><button class="button" :disabled="busy">提交举报</button>
      </form></template
    >
    <template v-else-if="page === 'youthMode'"
      ><form v-validate
        class="product-card glass product-form"
        @submit.prevent="saveSafety(!data.youth_enabled)"
      >
        <fieldset
          class="product-form"
          :disabled="loading || busy"
          style="border: 0; padding: 0; margin: 0; min-width: 0"
        >
          <h2>
            {{ data.youth_enabled ? '青少年模式已开启' : '青少年模式未开启' }}
          </h2>
          <label
            >年龄声明<input
              v-model="form.age"
              type="number"
              min="1"
              max="120"
              required /></label
          ><label
            >{{ data.youth_enabled ? '新监护 PIN（选填）' : '设置六位监护 PIN'
            }}<input
              v-model="form.pin"
              type="password"
              inputmode="numeric"
              pattern="[0-9]{6}"
              maxlength="6"
              autocomplete="new-password" /></label
          ><label v-if="data.youth_enabled"
            >当前监护 PIN<input
              v-model="form.current_pin"
              type="password"
              inputmode="numeric"
              pattern="[0-9]{6}"
              maxlength="6"
              required
              autocomplete="off"
          /></label>
          <p class="muted">
            开启后仅展示适龄作品，暂不支持故事互动。退出或修改 PIN 需要验证。
          </p>
          <button class="button primary" :disabled="busy">
            {{ data.youth_enabled ? '验证并退出' : '开启青少年模式' }}
          </button>
        </fieldset>
      </form></template
    >
    <template v-else-if="page === 'voiceLib'"
      ><p class="muted">这些音色已向你的账号开放。</p>
      <label class="field">使用音色的角色<select v-model="voiceRoleId" :disabled="busy">
        <option value="">请选择角色</option>
        <option v-for="role in app.data.roles" :key="role.id" :value="role.id">{{ role.name }}</option>
      </select></label>
      <p class="muted">保存后，新会话使用所选声音。创作中的角色也可在编辑器里选择音色。</p>
      <label class="field">试听文本<textarea ref="voicePreviewInput" v-model="voicePreviewText" rows="3" maxlength="200" placeholder="输入想试听的内容" aria-describedby="library-voice-preview-hint" /></label>
      <p id="library-voice-preview-hint" class="muted">{{ voicePreviewText.length }}/200 · 输入文本后，点击对应音色的“试听”。</p>
      <div class="product-grid">
        <article v-for="row in rows" :key="row.id" class="product-card glass">
          <h3>{{ row.name || row.voice }}</h3>
          <p>{{ row.description }}</p>
          <button
            class="quiet"
            :disabled="
              busy ||
              !data.preview_available ||
              (row.status && row.status !== 'completed')
            "
            @click="previewVoice(row)"
          >
            试听</button
          ><button
            class="button"
            :disabled="busy || !row.available || !row.configuration_id || !voiceRoleId"
            @click="useVoice(row)"
          >
            使用该音色
          </button>
          <button
            v-if="row.owned && row.status === 'completed' && !row.available"
            class="button"
            :disabled="busy || !data.binding_available"
            @click="bindVoice(row)"
          >
            启用我的音色
          </button>
          <button
            v-if="row.owned && row.has_binding"
            class="quiet"
            :disabled="busy || !data.binding_available"
            @click="bindVoice(row, true)"
          >
            解除音色绑定
          </button>
          <button
            v-if="row.can_delete"
            class="quiet"
            :disabled="busy"
            @click="removeVoice(row)"
          >
            删除音色
          </button>
        </article>
      </div>
      <button v-if="libraryPlaying" type="button" class="button" @click="stopLibraryVoice">停止试听</button>
      <audio v-if="selected?.audio_url" :src="selected.audio_url" controls @play="stopLibraryVoice" />
      <form v-if="data.cloning_enabled !== false" v-validate class="product-card glass product-form" @submit.prevent>
        <label>音色名称<input v-model="form.title" maxlength="40" /></label
        ><label
          >上传录音<input
            type="file"
            accept="audio/*"
            :disabled="busy || recording || recordingPending || !data.registration_available"
            @change="uploadVoice"
        /></label>
        <button
          type="button"
          class="button"
          :disabled="busy || recordingPending || !data.registration_available"
          @click="recordVoice"
        >
          {{
            recording
              ? '停止并提交录音'
              : recordingPending
                ? '等待麦克风…'
                : '录制音色'
          }}
        </button>
        <p v-if="recording" role="status">正在录音，最长60秒。</p>
        <p class="muted">录音至少 10 秒，建议 10～20 秒，并包含超过 5 秒的连续讲话。支持 WAV（16bit PCM）、MP3、M4A 或浏览器录音，采样率至少 16kHz，文件不超过 5 MB。注册后请先启用音色。</p>
        <p v-if="data.registration_available === false" class="muted">
          {{ data.registration_reason || '音色创建暂未开放。' }}
        </p>
      </form>
        <p v-if="selected && !selected.audio_url">
          {{ statusName(selected.status) }}
          <button
            type="button"
            class="quiet"
            @click="
              run(
                async (request) => {
                  selected = await request('/voices/jobs/' + selected!.id);
                },
                '',
                false,
              )
            "
          >
            查看进度
          </button>
        </p>
      </template
    >
    <template v-else-if="page === 'historyShare' && !app.route.id">
      <p v-if="!rows.length && !busy && !loading && !error" class="muted">还没有分享过对话。</p>
      <button class="product-card glass stack" v-for="row in rows" :key="row.id" @click="navigate('historyShare',row.id)">
        <strong>{{ row.title }}</strong><span class="muted">{{ when(row.created_at) }} · {{ row.message_count }} 条消息</span>
      </button>
    </template>
    <template v-else-if="page === 'historyShare' && data.id"
      ><div class="product-card glass">
        <h2>{{ data.title }}</h2>
        <p class="muted">这里保留分享时的聊天记录，不会随新对话更新。</p>
        <input :value="shareUrl()" readonly aria-label="分享链接" /><button
          class="button"
          @click="copyShare"
        >
          复制链接</button
        ><button
          v-if="data.owned"
          class="quiet"
          :disabled="busy"
          @click="revokeShare"
        >
          撤回分享
        </button>
      </div>
      <article
        v-for="(message, index) in data.messages || []"
        :key="index"
        class="product-card glass"
      >
        <small>{{ message.role === 'user' ? '用户' : '角色' }}</small>
        <p class="product-prose">{{ message.text }}</p>
      </article></template
    >
    <nav class="product-actions" aria-label="列表分页">
      <template v-for="(cursor, slot) in pagination" :key="slot">
        <button
          v-if="cursor"
          class="button"
          :disabled="busy || loading"
          @click="more(slot)"
        >
          加载更多{{ pageLabels[slot] || '记录' }}
        </button>
      </template>
    </nav>
    <div
      v-if="
        !loading &&
        !error &&
        !rows.length &&
        !['creatorApply','socialChat', 'youthMode', 'cardReport', 'inviteReward'].includes(
          page,
        )
      "
      class="product-empty"
    >
      <Icon name="orbit" :size="34" />
      <p>这里还没有记录</p>
    </div>
  </section>
</template>
<style scoped>
.invite-paid{display:inline-block}
.invite-claim{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:10px;margin-block:8px;padding-block:14px;border-block:1px solid var(--line)}
.invite-amount{overflow-wrap:anywhere;font-size:var(--text-14)}
.invite-amount strong{color:var(--accent);font-size:var(--text-24,24px);font-variant-numeric:tabular-nums}
.invite-claim small{grid-column:1/-1;font-size:var(--text-13);color:var(--muted);line-height:1.6}
.invite-claim .button{display:inline-flex;align-items:center;gap:6px;min-height:40px}
.xy-shots{display:grid;gap:8px}
.xy-shots__label{font-size:var(--text-13)}
.xy-shots__label em{font-style:normal;color:var(--danger-text)}
.xy-shots__label small{color:var(--muted);font-size:var(--text-12);margin-left:4px}
.xy-shots__grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.xy-shot{position:relative;margin:0;aspect-ratio:3/4;border-radius:12px;overflow:hidden;border:1px solid var(--line);background:var(--soft)}
.xy-shot img{width:100%;height:100%;object-fit:cover;display:block;border-radius:0}
.xy-shot__x{position:absolute;top:4px;right:4px;width:20px;height:20px;border-radius:999px;border:0;background:rgba(0,0,0,.55);color:#fff;font-size:13px;line-height:20px;text-align:center;padding:0}
.xy-shot-add{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;aspect-ratio:3/4;border-radius:12px;border:1px dashed color-mix(in srgb,var(--ink) 22%,transparent);background:transparent;color:var(--muted);font-size:var(--text-12);padding:0}
.xy-shot-add small{font-size:12px;opacity:.7}
.xy-shots__help{margin:0;color:var(--muted);font-size:var(--text-12)}
.xy-shot__x::after{content:"";position:absolute;inset:-12px}
.xy-shots input[hidden]{display:none}
.xy-shot__x{display:grid;place-items:center}
@media(max-width:440px){.xy-shots__grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
</style>
