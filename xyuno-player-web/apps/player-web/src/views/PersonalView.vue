<script setup lang="ts">
import { playerPlatform, publicPlayerUrl } from '../../../../packages/web-shared/src/services/player-platform';
import { Settings, UsersRound, Share2 } from '@lucide/vue';
import { v1Features } from '../services/v1-availability';
import ProfileWorks from '../components/ProfileWorks.vue';
import SandboxWallet from '../components/SandboxWallet.vue';
import SandboxCheckin from '../components/SandboxCheckin.vue';
import WalletOverview from '../components/WalletOverview.vue';
import CheckinJourney from '../components/CheckinJourney.vue';
import { ensureWalletPlan, walletPlan } from '../services/wallet-plan';
import RedeemCode from '../components/RedeemCode.vue';
import UserBadges from '../../../../packages/web-shared/src/UserBadges.vue';
import { productRequest } from '../../../../packages/web-shared/src/services/product';
import BackButton from '../../../../packages/web-shared/src/components/BackButton.vue';
import { operationError, sessionUiError } from '../../../../packages/web-shared/src/services/error-feedback';
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import {
  BookOpen,
  Camera,
  Check,
  ChevronRight,
  Plus,
  Trash2,
  UserRound,
} from '@lucide/vue';
import {
  app,
  navigate,
  back,
  notify,
  persist,
  uid,
  summarizeSession,
  sessionWriteBlocked,
  businessClient,
  ensureSessionMemories,
  deleteMask,
} from '../../../../packages/web-shared/src/store';
import AvatarCropDialog from '../../../../packages/web-shared/src/components/AvatarCropDialog.vue';
import { validateCover, type AvatarCrop } from '../../../../packages/web-shared/src/services/authoring-artwork';
import AccountProfile from '../components/AccountProfile.vue';
import SettingsOverview from '../components/SettingsOverview.vue';
import ConversationContext from '../components/ConversationContext.vue';
import type { Mask, Memory } from '../../../../packages/contracts/types';
import '../styles/personal.css';

const page = computed(() => app.route.page);
const profileTab = computed(() => app.route.tab === 'works' || app.route.tab === 'activity' ? app.route.tab : 'wallet');
// 钱包与签到按运营是否发布选组件，进入个人页时读一次。
watch(() => [app.key, app.authenticated, app.businessMode, app.route.page, profileTab.value], () => { if (app.route.page === 'profile' && profileTab.value !== 'works') ensureWalletPlan(); }, { immediate: true });
const profileTabs = [{ id:'works', label:'作品' }, { id:'wallet', label:'钱包' }, { id:'activity', label:'活动' }] as const;
const profileFailed = ref(false), profileRetry = ref(0);
type Badge={id:string;name:string;icon:string;color:string;slot:number|null};
const badges=ref<Badge[]>([]),worn=ref<Badge[]>([]),badgeError=ref(''),reading=ref(false);
const ordered=computed(()=>[...worn.value,...badges.value.filter(b=>!worn.value.includes(b))]);
const equipped=computed(()=>badges.value.filter(b=>b.slot));
watch(()=>[app.key,app.authenticated,app.businessMode,page.value,profileRetry.value],async(_,__,cleanup)=>{
  let active=true;
  cleanup(()=>{active=false});
  badges.value=[];worn.value=[];badgeError.value='';reading.value=false;
  if(!v1Features.badges||!app.authenticated||!app.businessMode||!['profile','editProfile'].includes(page.value))return;
  reading.value=true;
  try{
    const {items}=await productRequest('/badges');
    if(active){badges.value=items;worn.value=[...equipped.value]}
  }catch{if(active)badgeError.value='标签读取失败。'}
  finally{if(active)reading.value=false}
},{immediate:true});
const invitedCount=ref<number>();
const invitePending=ref<string>();
function refreshActivities() {
  if (!document.hidden && page.value === 'profile' && profileTab.value === 'activity') profileRetry.value++;
}
document.addEventListener('visibilitychange', refreshActivities);
onBeforeUnmount(() => document.removeEventListener('visibilitychange', refreshActivities));
watch(() => [app.key,app.authenticated,app.businessMode,page.value,profileTab.value,profileRetry.value], async (_, __, cleanup) => {
  let active = true;
  cleanup(() => { active=false; });
  profileFailed.value=false;
  invitedCount.value=undefined;
  invitePending.value=undefined;
  // v1 没有 /wallet/profile；好友邀请码的绑定在 v1 注册里没有对应字段（批 2 的 B3），邀请入口关闭，也不读邀请人数。
  if(!v1Features.inviteReward || !app.authenticated || !app.businessMode || page.value!=='profile')return;
  try {
    const invite=await productRequest('/growth/invite?limit=1');
    if(active) invitedCount.value=invite.invited_count;
  } catch { if(active) profileFailed.value=true; }
}, {immediate:true});
async function shareProfile(){
  const id=businessClient()?.account.account_id;
  if(!id)return;
  const url=publicPlayerUrl();
  url.hash='authorProfile?id='+encodeURIComponent(id);
  if (playerPlatform) return playerPlatform.share(url.href).catch(() => notify('无法打开系统分享。'));
  try { await navigator.clipboard.writeText(url.href); notify('主页链接已复制'); }
  catch { window.prompt('复制主页链接',url.href); }
}
const playerName = ref(''),
  playerGender = ref<'unspecified' | 'female' | 'male' | 'other'>(
    'unspecified',
  ),
  playerDescription = ref('');
const avatar = computed(() =>
  /^(data:image\/|blob:|https?:\/\/|\/)/.test(app.data.profile.avatar)
    ? app.data.profile.avatar
    : '',
);
const name = ref(''),
  bio = ref(''),
  editingId = ref(''),
  formName = ref(''),
  formText = ref(''),
  formRole = ref(''),
  formCategory = ref('事实'),
  showForm = ref(false),
  saving = ref(false),
  deleting = ref('');
const imageUrl = ref(''),
  imageFile = shallowRef<File>(),
  cropSource = shallowRef<File>(),
  cropPosition = ref<AvatarCrop>(),
  cropInitial = ref<AvatarCrop>(),
  imageError = ref('');
let avatarEpoch = 0;
function resetAvatar() {
  avatarEpoch++;
  if (imageUrl.value) URL.revokeObjectURL(imageUrl.value);
  imageUrl.value = ''; imageFile.value = undefined; cropSource.value = undefined;
  cropPosition.value = undefined; cropInitial.value = undefined; imageError.value = '';
}
watch(() => [page.value, app.key], () => resetAvatar());
const session = computed(() =>
  app.data.sessions.find((s) => s.id === app.route.id),
);
const roleId = computed(() =>
  session.value
    ? session.value.kind === 'role'
      ? session.value.contentId
      : ''
    : app.data.roles.some((r) => r.id === app.route.id)
      ? app.route.id || ''
      : '',
);
const roles = computed(() => app.data.roles);
const messages = computed(() => app.data.sessions.flatMap((s) => s.messages));
const inputCharacters = computed(() =>
  messages.value
    .filter((m) => m.role === 'user')
    .reduce((n, m) => n + [...m.text].length, 0),
);
const outputCharacters = computed(() =>
  messages.value
    .filter((m) => m.role === 'assistant')
    .reduce((n, m) => n + [...m.text].length, 0),
);
const memorySessionId = ref('');
const memorySession = computed(() => session.value || app.data.sessions.find(s => s.id === memorySessionId.value));
const memoryBlocked = computed(() => sessionWriteBlocked(memorySession.value));
const memoryTarget = computed(() => app.businessMode ? app.data.sessions.find(s => s.id === formRole.value) : undefined);
watch(() => [page.value, session.value?.id, memorySessionId.value, app.key], () => {
  if (page.value === 'memories' && memorySession.value) void ensureSessionMemories(memorySession.value).catch(() => {});
}, { immediate: true });
const memories = computed(() =>
  app.data.memories.filter((m) =>
    app.businessMode
      ? !!memorySession.value && m.sourceSessionId === memorySession.value.id
      : !roleId.value || m.roleId === roleId.value,
  ),
);
const memoryScopes = computed(() =>
  app.businessMode
    ? app.data.sessions.map((s, i) => ({
        id: s.id,
        name: `${s.title} · 会话 ${i + 1}`,
      }))
    : roles.value,
);
const titles: Record<string, string> = {
  editProfile: '编辑资料',
  avatarCrop: '设置头像',
  usage: '我的使用记录',
  masks: '身份面具',
  memories: '会话记忆',
  internalProfile: '用户画像',
};
function date(value: string) {
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
}
function error(e: unknown) {
  const message = page.value === 'memories'
    ? sessionUiError(e, 'memory')
    : operationError(e, '保存失败，请稍后重试。');
  if (message) notify(message);
}
watch(
  () => [app.route.page, app.route.id, app.key],
  () => {
    name.value = app.data.profile.name;
    bio.value = app.data.profile.bio;
    playerName.value = app.data.preferences.player?.name || '';
    playerGender.value = app.data.preferences.player?.gender || 'unspecified';
    playerDescription.value = app.data.preferences.player?.description || '';
    showForm.value = false;
    deleting.value = '';
  },
  { immediate: true },
);
async function saveProfile() {
  if (!name.value.trim()) {
    notify('请填写昵称。');
    return;
  }
  saving.value = true;
  const owner = app.data,
    before = {
      profile: structuredClone({ ...app.data.profile }),
      player: app.data.preferences.player
        ? structuredClone({ ...app.data.preferences.player })
        : undefined,
    };
  try {
    app.data.profile.name = name.value.trim();
    app.data.profile.bio = bio.value.trim();
    app.data.preferences.player = {
      name: playerName.value.trim(),
      gender: playerGender.value,
      description: playerDescription.value.trim(),
    };
    await persist();
    if (owner !== app.data) return;
    const ids=worn.value.map(b=>b.id);
    if(ids.join()!==equipped.value.map(b=>b.id).join()){
      try{await productRequest('/badges','POST',{ids})}
      catch{if(owner===app.data)badgeError.value='资料已保存，标签未确认，请重试或重新读取。';return}
    }
    if(owner!==app.data)return;
    back();
  } catch (e) {
    if (owner === app.data) {
      app.data.profile = before.profile;
      app.data.preferences.player = before.player;
      error(e);
    }
  } finally {
    saving.value = false;
  }
}
function openMask(mask?: Mask) {
  editingId.value = mask?.id || '';
  formName.value = mask?.name || '';
  formText.value = mask?.description || '';
  showForm.value = true;
}
function openMemory(memory?: Memory) {
  if (memoryBlocked.value) return;
  editingId.value = memory?.id || '';
  formText.value = memory?.text || '';
  formRole.value = app.businessMode
    ? memory?.sourceSessionId ||
      memorySession.value?.id ||
      memoryScopes.value[0]?.id ||
      ''
    : memory?.roleId || roleId.value || roles.value[0]?.id || '';
  formCategory.value = memory?.category || '事实';
  showForm.value = true;
}
async function saveEntry() {
  if (app.busy) {
    notify('请等待当前生成结束。');
    return;
  }
  if (
    !formText.value.trim() ||
    (page.value === 'masks' && !formName.value.trim())
  ) {
    notify('请填写完整后保存。');
    return;
  }
  if (
    page.value === 'memories' &&
    !memoryScopes.value.some((r) => r.id === formRole.value)
  ) {
    notify(app.businessMode ? '请先选择一段会话。' : '请先选择一个角色。');
    return;
  }
  saving.value = true;
  try {
    if (page.value === 'masks') {
      const item: Mask = {
        ...app.data.masks.find(m => m.id === editingId.value),
        id: editingId.value || uid(),
        name: formName.value.trim(),
        description: formText.value.trim(),
      };
      const index = app.data.masks.findIndex((m) => m.id === item.id);
      if (index < 0) app.data.masks.push(item);
      else app.data.masks[index] = item;
    } else {
      const owner = app.key;
      const target = memoryTarget.value;
      if (sessionWriteBlocked(target)) return;
      if (target) await ensureSessionMemories(target);
      if (owner !== app.key || target !== memoryTarget.value || sessionWriteBlocked(target)) return;
      const old = app.data.memories.find((m) => m.id === editingId.value);
      const item: Memory = {
        id: old?.id || uid(),
        roleId: app.businessMode
          ? app.data.sessions.find((s) => s.id === formRole.value)!.contentId
          : formRole.value,
        text: formText.value.trim(),
        category: formCategory.value,
        enabled: old?.enabled ?? true,
        sourceSessionId: app.businessMode
          ? formRole.value
          : old?.sourceSessionId,
        sourceMessageIds: old?.sourceMessageIds || [],
        updatedAt: new Date().toISOString(),
      };
      const index = app.data.memories.findIndex((m) => m.id === item.id);
      if (index < 0) app.data.memories.push(item);
      else app.data.memories[index] = item;
    }
    await persist();
    showForm.value = false;
  } catch (e) {
    error(e);
  } finally {
    saving.value = false;
  }
}
async function deleteEntry(id: string) {
  if (page.value === 'memories' && memoryBlocked.value) return;
  if (deleting.value !== id) {
    deleting.value = id;
    return;
  }
  saving.value = true;
  try {
    if (page.value === 'masks') {
      await deleteMask(id);
    } else {
      app.data.memories = app.data.memories.filter((m) => m.id !== id);
      await persist();
    }
    deleting.value = '';
  } catch (e) {
    error(e);
  } finally {
    saving.value = false;
  }
}
async function selectMask(id: string) {
  if (app.busy) {
    notify('请等待当前生成结束。');
    return;
  }
  if (!session.value) {
    notify('在对话中打开面具才能选择哦');
    return;
  }
  session.value.maskId = id;
  try {
    await persist();
    notify(id ? '已用于当前对话。' : '已取消当前面具。');
  } catch (e) {
    error(e);
  }
}
async function toggleMemory(memory: Memory) {
  if (memoryBlocked.value) return;
  memory.enabled = !memory.enabled;
  try {
    await persist();
  } catch (e) {
    memory.enabled = !memory.enabled;
    error(e);
  }
}
function pickImage(event: Event) {
  const input = event.target as HTMLInputElement,
    file = input.files?.[0];
  input.value = '';
  if (!file || saving.value) return;
  imageError.value = '';
  try { validateCover(file); }
  catch (e) { imageError.value = (e as Error).message; return; }
  cropSource.value = file;
  cropInitial.value = undefined;
}
function adjustAvatar() {
  if (!imageFile.value || saving.value) return;
  imageError.value = '';
  cropSource.value = imageFile.value;
  cropInitial.value = cropPosition.value;
}
function confirmAvatar(blob: Blob, position: AvatarCrop, uploaded?: File) {
  if (!cropSource.value || page.value !== 'avatarCrop') return;
  if (imageUrl.value) URL.revokeObjectURL(imageUrl.value);
  imageFile.value = uploaded || cropSource.value;
  imageUrl.value = URL.createObjectURL(blob);
  cropPosition.value = position;
  cropSource.value = undefined;
  imageError.value = '';
}
async function saveAvatar() {
  if (!imageUrl.value || saving.value || cropSource.value) return;
  const owner = app.data,
    epoch = avatarEpoch,
    before = app.data.profile.avatar;
  const current = () => owner === app.data && epoch === avatarEpoch && page.value === 'avatarCrop';
  saving.value = true;
  imageError.value = '';
  try {
    const img = new Image();
    img.src = imageUrl.value;
    await img.decode();
    if (!current()) return;
    if (img.width * img.height > 20000000)
      throw new Error('图片尺寸过大，请选择较小的图片。');
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('浏览器暂不支持图片处理。');
    // The shared dialog has already selected the exact square. Resize only;
    // another centered crop here would discard the user's chosen position.
    context.drawImage(
      img,
      0,
      0,
      256,
      256,
    );
    app.data.profile.avatar = canvas.toDataURL('image/webp', 0.82);
    await persist();
    if (!current()) return;
    back();
  } catch (e) {
    if (owner === app.data) {
      app.data.profile.avatar = before;
      if (current()) imageError.value = operationError(e, '图片处理失败。');
    }
  } finally {
    saving.value = false;
  }
}
onBeforeUnmount(resetAvatar);
</script>

<template>
  <section class="personal-page stack commerce-personal">
    <template v-if="page === 'profile'">
      <header class="page-heading">
        <div>
          <span class="eyebrow page-ornament" lang="en" aria-hidden="true">YOUR UNIVERSE</span>
          <h1>我的</h1>
        </div>
        <button v-if="app.authenticated" class="icon-button" aria-label="设置" @click="navigate('settings')"><Settings :size="22" /></button>
      </header>
      <section v-if="!app.authenticated" class="glass empty-state">
        <UserRound :size="30" /><h2>登录芯宇宙</h2>
        <p>登录后查看自己的资料、作品和会话。</p>
        <button class="button primary" @click="app.authOpen = true">登录</button>
      </section>
      <template v-else>
      <article class="glass profile-card commerce-profile">
        <div class="profile-identity">
          <button
            class="profile-avatar"
            aria-label="编辑头像"
            @click="navigate('avatarCrop')"
          >
            <img v-if="avatar" :src="avatar" alt="我的头像" /><UserRound
              v-else
              :size="32"
            />
          </button>
          <div class="profile-copy">
            <div class="profile-name">
              <h2>{{ app.data.profile.name || '未设置昵称' }}</h2>
              <UserBadges :items="equipped"/>
            </div>
            <p v-if="profileFailed" class="profile-facts muted">
              <button class="quiet" @click="profileRetry++">重试名片资料</button>
            </p>
            <p class="muted profile-bio">
              {{ app.data.profile.bio || '还没有填写个人简介，去编辑资料补充一点吧。' }}
            </p>
          </div>
        </div>
        <div class="profile-actions">
          <button class="button quiet" @click="navigate('editProfile')">编辑资料</button>
          <button class="button quiet" @click="shareProfile"><Share2 :size="14" aria-hidden="true" />分享</button>
        </div>
      </article>
      <nav v-if="app.businessMode" class="segmented commerce-segments" aria-label="我的分段">
        <button v-for="item in profileTabs" :key="item.id" type="button" :class="{selected:profileTab===item.id}" :aria-pressed="profileTab===item.id"
          @click="navigate({page:'profile',tab:item.id})">{{ item.label }}</button>
      </nav>
      <template v-if="app.businessMode && profileTab === 'wallet'">
        <WalletOverview v-if="walletPlan?.billing" :key="app.key" embedded />
        <SandboxWallet v-else :key="app.key" />
      </template>
      <section v-else-if="app.businessMode && profileTab === 'activity'" class="stack commerce-profile-activity">
        <CheckinJourney v-if="walletPlan?.daily" :key="'checkin:'+app.key" />
        <SandboxCheckin v-else :key="app.key" />
        <RedeemCode :key="'redeem:'+app.key" />
        <article v-if="v1Features.inviteReward" class="glass commerce-card activity-links">
          <div class="activity-invitation">
            <span class="activity-orb" aria-hidden="true"><UsersRound :size="18" /></span>
            <div class="activity-copy"><h3>邀请好友</h3><p v-if="invitedCount !== undefined" class="muted">已邀请 {{ invitedCount }} 人<template v-if="invitePending !== undefined"> · 可领取 {{ invitePending }} 电量</template></p></div>
            <button class="button quiet activity-invite-button" @click="navigate('inviteReward')">去邀请</button>
          </div>
        </article>
      </section>
      <ProfileWorks v-else-if="app.businessMode" :key="app.key" />
      <SettingsOverview v-if="!app.businessMode" />
      </template>
    </template>

    <template v-else>
      <header class="page-heading">
        <BackButton @click="back()" />
        <div>
          <span class="eyebrow page-ornament" lang="en" aria-hidden="true">PERSONAL SPACE</span>
          <h1>{{ titles[page] || '个人空间' }}</h1>
        </div>
      </header>
      <AccountProfile v-if="page === 'internalProfile'" />
      <form v-validate
        v-else-if="page === 'editProfile'"
        class="glass panel stack"
        @submit.prevent="saveProfile"
      >
        <button
          type="button"
          class="avatar-edit"
          @click="navigate('avatarCrop')"
        >
          <span class="profile-avatar"
            ><img v-if="avatar" :src="avatar" alt="我的头像" /><UserRound
              v-else
              :size="30" /></span
          ><span>修改头像</span><Camera :size="17" /></button
        ><label class="field"
          >昵称<input
            v-model="name"
            maxlength="30"
            placeholder="你希望被怎样称呼"
            required
          /><small>{{ name.length }} / 30</small></label
        ><label class="field"
          >个人简介<textarea
            v-model="bio"
            maxlength="200"
            rows="4"
            placeholder="写一点关于你自己的事"
          /><small>{{ bio.length }} / 200</small></label
        >
        <fieldset v-if="v1Features.badges && app.businessMode" class="badge-kit" :disabled="saving">
          <legend>装配标签</legend>
          <p v-if="reading">正在读取标签…</p>
          <p v-if="badgeError" role="alert">{{ badgeError }}<button type="button" class="quiet" @click="profileRetry++">重新读取</button></p>
          <p v-else-if="!reading && !badges.length" class="muted">还没有获得标签</p>
          <template v-if="badges.length">
            <p class="muted">最多同时装配 3 枚。第 1 枚完整显示，其余只显示图标。</p>
            <div v-for="(badge,i) in ordered" :key="badge.id" class="xy-tag-row" :class="{'is-on':i<worn.length}">
              <UserBadges :items="[badge]"/>
              <span v-if="i<worn.length" class="xy-tag-row__order" :class="{'is-first':!i}">第 {{ i+1 }} 位</span>
              <button v-if="i>0 && i<worn.length" type="button" class="xy-chip" @click="worn=[badge,...worn.filter(b=>b!==badge)]">置顶</button>
              <button v-if="i<worn.length" type="button" class="xy-chip xy-chip--quiet" @click="worn.splice(i,1)">卸下</button>
              <button v-else type="button" class="xy-chip" :disabled="worn.length>=3" @click="worn.push(badge)">装配</button>
            </div>
            <div class="xy-equip-preview">外显预览 <span class="xy-name-with-tag"><b>{{ name }}</b><UserBadges :items="worn"/></span></div>
          </template>
          <small class="xy-equip-count">已装配 {{ worn.length }} / 3</small>
        </fieldset>
        <fieldset v-if="app.businessMode" class="stack">
          <legend>默认玩家身份</legend>
          <p class="muted">
            用于新会话；角色卡的玩家设定、会话面具可覆盖此默认值。
          </p>
          <label class="field"
            >玩家称呼<input
              v-model="playerName"
              maxlength="20"
              placeholder="角色如何称呼你" /></label
          ><label class="field"
            >性别<select v-model="playerGender">
              <option value="unspecified">不指定</option>
              <option value="female">女</option>
              <option value="male">男</option>
              <option value="other">其他</option>
            </select></label
          ><label class="field"
            >身份描述<textarea
              v-model="playerDescription"
              maxlength="300"
              rows="3"
              placeholder="你在故事中的身份与特点"
            /><small>{{ playerDescription.length }} / 300</small></label
          >
        </fieldset>
        <button class="button primary" :disabled="saving">
          {{ saving ? '保存中…' : '保存资料' }}
        </button>
      </form>
      <div
        v-else-if="page === 'avatarCrop'"
        class="glass panel stack avatar-workspace"
      >
        <div class="avatar-crop">
          <img
            v-if="imageUrl || avatar"
            :src="imageUrl || avatar"
            alt="头像预览"
          /><UserRound v-else :size="64" />
        </div>
        <label class="button image-picker"
          ><Camera :size="18" /> 选择图片<input
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            aria-label="选择个人头像"
            :disabled="saving"
            @change="pickImage"
        /></label>
        <p class="muted">头像保存为静态图片；GIF 将使用首帧。</p>
        <button
          v-if="imageFile"
          class="button"
          :disabled="saving"
          @click="adjustAvatar"
        >
          调整裁剪位置
        </button>
        <p class="muted small-note">
          支持 5 MB 以内的 JPG、PNG、WebP 和 GIF；选图后可拖动、缩放调整取景。
        </p>
        <p v-if="imageError" class="form-error" role="alert">
          {{ imageError }}
        </p>
        <button
          class="button primary"
          :disabled="!imageFile || saving"
          @click="saveAvatar"
        >
          {{ saving ? '保存中…' : '使用这个头像' }}
        </button>
      </div>
      <template v-else-if="page === 'usage'"
        ><div class="stats-grid">
          <article
            v-for="stat in [
              { name: '保留会话', value: app.data.sessions.length },
              { name: '保留消息', value: messages.length },
              { name: '输入文字', value: inputCharacters },
              { name: '回复文字', value: outputCharacters },
            ]"
            :key="stat.name"
            class="glass panel"
          >
            <span class="muted">{{ stat.name }}</span
            ><strong>{{ stat.value.toLocaleString() }}</strong>
          </article>
        </div>
        <article class="glass panel stack">
          <h2>统计范围</h2>
          <p class="muted">
            仅统计当前空间保留的对话文本。删除会话后，对应记录不再计入；开场白可能包含在回复文字中。
          </p>
          <button class="settings-row" @click="navigate('points')">
            <span>积分使用明细</span><span class="muted">查看账单</span
            ><ChevronRight :size="16" />
          </button>
        </article></template
      >
      <template v-else-if="page === 'masks' || page === 'memories'">
        <template v-if="page === 'memories' && app.businessMode">
          <label v-if="!session" class="field">选择会话<select v-model="memorySessionId"><option value="">请选择会话</option><option v-for="scope in memoryScopes" :key="scope.id" :value="scope.id">{{ scope.name }}</option></select></label>
          <p v-if="memorySession?.memoriesState === 'loading'" role="status">正在读取记忆…</p>
          <div v-if="memorySession?.memoriesState === 'error'" class="status-banner" role="alert">{{ memorySession.memoriesError }}<button type="button" class="button" @click="ensureSessionMemories(memorySession).catch(() => {})">重新读取</button></div>
        </template>
        <article
          v-if="app.businessMode && page === 'memories' && session"
          class="glass panel stack"
        >
          <h2>历史摘要</h2>
          <p class="preserve-lines">
            {{ session.summary || '尚未需要压缩历史。' }}
          </p>
          <button
            class="button"
            :disabled="memoryBlocked"
            @click="summarizeSession(session).catch(error)"
          >
            整理本会话摘要
          </button>
          <ConversationContext :session-id="session.id" />
        </article>
        <p class="muted">
          {{
            page === 'masks'
              ? '以不同的身份走进故事。面具只影响所选对话，不修改你的个人资料。'
              : '留下需要角色记住的事实、偏好和约定。停用的记忆不会加入对话。'
          }}
        </p>
        <div class="toolbar">
          <button
            class="button primary"
            :disabled="page === 'memories' ? memoryBlocked : app.busy"
            @click="page === 'masks' ? openMask() : openMemory()"
          >
            <Plus :size="18" />{{
              page === 'masks' ? '新建面具' : '添加记忆'
            }}</button
          ><button
            v-if="page === 'masks' && session?.maskId"
            class="button quiet"
            @click="selectMask('')"
          >
            当前对话不使用面具
          </button>
        </div>
        <form v-validate
          v-if="showForm"
          class="glass panel stack"
          @submit.prevent="saveEntry"
        >
          <h2>
            {{ editingId ? '编辑' : '新建'
            }}{{ page === 'masks' ? '面具' : '记忆' }}
          </h2>
          <label v-if="page === 'masks'" class="field"
            >面具名称<input
              v-model="formName"
              maxlength="40"
              placeholder="为这个身份命名"
              required /></label
          ><template v-else
            ><label class="field"
              >{{ app.businessMode ? '所属会话' : '所属角色'
              }}<select
                v-model="formRole"
                required
                :disabled="app.businessMode && !!editingId"
              >
                <option value="" disabled>请选择</option>
                <option v-for="r in memoryScopes" :key="r.id" :value="r.id">
                  {{ r.name }}
                </option>
              </select></label
            ><label class="field"
              >分类<select v-model="formCategory">
                <option
                  v-for="kind in [
                    '事实',
                    '偏好',
                    '关系',
                    '约定',
                    '事件',
                    '其他',
                  ]"
                  :key="kind"
                >
                  {{ kind }}
                </option>
              </select></label
            ></template
          ><label class="field"
            >{{ page === 'masks' ? '身份设定' : '记忆内容'
            }}<textarea
              v-model="formText"
              :maxlength="page === 'masks' ? 1200 : 1000"
              rows="5"
              :placeholder="
                page === 'masks'
                  ? '名字、身份，以及你希望角色了解的事…'
                  : '写下一个清晰、具体的事实…'
              "
              required
            />
          </label>
          <p v-if="page === 'memories' && !memoryScopes.length" class="muted">
            {{
              app.businessMode
                ? '先开启会话，再添加本会话的记忆。'
                : '先创建角色，再添加记忆。'
            }}
          </p>
          <div class="toolbar">
            <button
              class="button primary"
              :disabled="
                saving || (page === 'memories' && (!memoryScopes.length || sessionWriteBlocked(memoryTarget)))
              "
            >
              {{ saving ? '保存中…' : '保存' }}</button
            ><button
              type="button"
              class="button quiet"
              @click="showForm = false"
            >
              取消
            </button>
          </div>
        </form>
        <div v-if="page === 'masks'" class="stack">
          <article
            v-for="mask in app.data.masks"
            :key="mask.id"
            class="glass panel stack"
          >
            <div class="toolbar">
              <h2>{{ mask.name }}</h2>
              <span v-if="session?.maskId === mask.id" class="badge"
                >当前使用</span
              >
            </div>
            <p class="preserve-lines">{{ mask.description }}</p>
            <div class="toolbar">
              <button
                v-if="session"
                class="button"
                :disabled="app.busy || session.maskId === mask.id"
                @click="selectMask(mask.id)"
              >
                {{
                  session.maskId === mask.id ? '已使用' : '用于当前对话'
                }}</button
              ><button class="button quiet" @click="openMask(mask)">编辑</button
              ><button
                class="button quiet danger"
                :disabled="saving || app.busy"
                @click="deleteEntry(mask.id)"
              >
                {{ deleting === mask.id ? '确认删除' : '删除' }}
              </button>
            </div>
          </article>
          <div
            v-if="!app.data.masks.length && !showForm"
            class="glass empty-state"
          >
            <UserRound :size="30" />
            <h2>你可以有很多种身份</h2>
            <p>创建一个面具，在对话中选择使用。</p>
          </div>
        </div>
        <div v-else class="stack">
          <article
            v-for="memory in memories"
            :key="memory.id"
            class="glass panel stack"
            :class="{ 'memory-disabled': !memory.enabled }"
          >
            <div class="toolbar">
              <span class="badge">{{ memory.category }}</span
              ><span class="muted">{{
                (app.businessMode
                  ? memoryScopes.find((s) => s.id === memory.sourceSessionId)
                      ?.name
                  : roles.find((r) => r.id === memory.roleId)?.name) ||
                '已移除的角色'
              }}</span
              ><button
                class="switch"
                role="switch"
                :aria-checked="memory.enabled"
                aria-label="启用记忆"
                :disabled="memoryBlocked"
                @click="toggleMemory(memory)"
              >
                <span />
              </button>
            </div>
            <p class="preserve-lines">{{ memory.text }}</p>
            <div class="toolbar">
              <small class="muted">{{ date(memory.updatedAt) }}</small
              ><button class="button quiet" :disabled="memoryBlocked" @click="openMemory(memory)">
                编辑</button
              ><button
                class="button quiet danger"
                :disabled="saving || memoryBlocked"
                @click="deleteEntry(memory.id)"
              >
                {{ deleting === memory.id ? '确认删除' : '删除' }}
              </button>
            </div>
          </article>
          <div v-if="!memories.length && !showForm && (!app.businessMode || memorySession?.memoriesState === 'loaded')" class="glass empty-state">
            <BookOpen :size="30" />
            <h2>还没有留下记忆</h2>
            <p>从一条重要的约定开始。</p>
          </div>
        </div>
      </template>
    </template>
    <AvatarCropDialog v-if="cropSource" :source="cropSource" :initial="cropInitial" mode="avatar" @cancel="cropSource = undefined" @confirm="confirmAvatar" />
  </section>
</template>
<style scoped>
.badge-kit{min-width:0;display:grid;gap:10px;border:1px solid var(--line);border-radius:12px;padding:12px}
.xy-tag-row{display:flex;align-items:center;gap:8px;min-width:0;padding:8px 10px;border-radius:14px;border:1px solid var(--line);background:color-mix(in srgb,var(--ink) 5%,transparent)}
.xy-tag-row.is-on{border-color:color-mix(in srgb,var(--accent) 42%,transparent);background:color-mix(in srgb,var(--accent) 9%,transparent)}
.xy-tag-row__order{margin-left:auto;font-size:var(--text-12);color:var(--muted);white-space:nowrap}
.xy-tag-row__order.is-first{color:var(--accent)}
.xy-chip{position:relative;display:inline-flex;align-items:center;justify-content:center;height:26px;padding:0 11px;border-radius:999px;border:1px solid color-mix(in srgb,var(--ink) 14%,transparent);background:color-mix(in srgb,var(--ink) 7%,transparent);box-shadow:inset 0 1px 0 color-mix(in srgb,var(--ink) 12%,transparent);font-family:var(--sans);font-size:var(--text-12);font-weight:500;line-height:1;letter-spacing:0;color:var(--ink);white-space:nowrap;flex:none;cursor:pointer}
.xy-chip--quiet{color:var(--muted)}
.xy-chip::after{content:"";position:absolute;inset:-9px 0}
.xy-equip-preview{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;padding:8px 10px;border-radius:12px;border:1px dashed var(--line);font-size:var(--text-12)}
.xy-equip-preview b{font-weight:600;color:var(--ink)}
.xy-equip-preview .xy-name-with-tag{gap:4px 6px}
.xy-equip-count{margin:0;text-align:right;font-size:var(--text-12)}
.xy-name-with-tag{display:inline-flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:4px 8px}
.xy-tag-row{flex-wrap:wrap}
.xy-tag-row .user-badges{margin-right:auto}
.xy-name-with-tag{overflow-wrap:anywhere;min-width:0}
.xy-chip:disabled{opacity:.5;cursor:default}
.profile-name{flex-wrap:wrap}
</style>
