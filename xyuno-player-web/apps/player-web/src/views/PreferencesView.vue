<script setup lang="ts">
import { deviceBackupNotice } from '../services/backup-guidance';
import DeviceArchive from '../components/DeviceArchive.vue';
import WorkspaceBackupImport from '../components/WorkspaceBackupImport.vue';
import BackButton from '../../../../packages/web-shared/src/components/BackButton.vue';
import { operationError } from '../../../../packages/web-shared/src/services/error-feedback';
import { computed, ref, watch } from 'vue';
import {
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronRight,
  Download,
  Heart,
  LogOut,
  MessageCircle,
  Moon,
  Palette,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  UserRound,
} from '@lucide/vue';
import {
  app,
  navigate,
  back,
  notify,
  persist,
  applyAppearance,
  exportWorkspace,
  disconnect,
  finishNativeDeactivation,
  businessClient,
} from '../../../../packages/web-shared/src/store';
import '../styles/personal.css';
import ModelPicker from '../components/ModelPicker.vue';
import SettingsOverview from '../components/SettingsOverview.vue';
import ConversationWork from '../components/ConversationWork.vue';
import SessionContextPanel from '../components/SessionContextPanel.vue';
import { playerPlatform } from '../../../../packages/web-shared/src/services/player-platform';
import { productRequest } from '../../../../packages/web-shared/src/services/product';
import { clearAccountUi } from '../../../../packages/web-shared/src/services/session-ui';

const page = computed(() => app.route.page),
  p = computed(() => app.data.preferences),
  dragging = ref(false);
const glassLevel = computed({
  get: () => Math.round(p.value.glass * 16 / 100),
  set: value => { p.value.glass = value * 100 / 16; },
});
const fontScale = computed({
  get: () => Math.round(Math.min(120, Math.max(90, p.value.fontSize / 15 * 100))),
  set: value => { p.value.fontSize = value * 15 / 100; },
});
const deleteConfirmation = ref(''),
  deletePin = ref(''),
  deactivating = ref(false),
  accountError = ref('');
const pinState = ref<'closed' | 'loading' | 'error' | 'required' | 'none'>('closed');
const canDeactivate = computed(() =>
  !deactivating.value && deleteConfirmation.value === '注销账户' &&
  (pinState.value === 'none' || (pinState.value === 'required' && /^\d{6}$/.test(deletePin.value))),
);
let formVersion = 0;
function resetDeactivation() {
  formVersion++;
  pinState.value = 'closed';
  deleteConfirmation.value = '';
  deletePin.value = '';
  accountError.value = '';
}
watch([page, () => app.key], resetDeactivation);
function toggleDeactivation(event: Event) {
  resetDeactivation();
  if ((event.currentTarget as HTMLDetailsElement).open) loadPinState();
}
async function loadPinState() {
  const version = ++formVersion;
  pinState.value = 'loading';
  try {
    const safety = await productRequest('/safety');
    if (version !== formVersion) return;
    if (typeof safety?.pin_set !== 'boolean') {
      pinState.value = 'error';
      return;
    }
    pinState.value = safety.pin_set ? 'required' : 'none';
  } catch {
    if (version === formVersion) pinState.value = 'error';
  }
}
async function deactivateAccount() {
  if (!canDeactivate.value) return;
  const version = formVersion;
  const owner = app.key,
    accountId = String(businessClient()?.account.account_id || ''), device = businessClient()?.device;
  deactivating.value = true;
  accountError.value = '';
  try {
    const result = await productRequest('/account/deactivation', 'POST', {
      confirmation: 'DELETE',
      ...(pinState.value === 'required' ? { pin: deletePin.value } : {}),
    });
    if (playerPlatform && (owner !== app.key || result.account_id !== accountId)) return;
    const cleared = await device?.eraseAfterDeactivation().then(()=>true,()=>false);
    if (playerPlatform && owner !== app.key) return;
    if (playerPlatform) {
      finishNativeDeactivation(result.local_cleanup_pending || cleared===false);
    } else if (owner === app.key) {
      await disconnect();
      notify(cleared===false?'账户已注销，本账号在此浏览器中的记录未能清理。':'账户已注销，公开内容已下架。其他设备及已导出的备份不受影响。');
    }
    clearAccountUi(accountId);
  } catch (e) {
    if (owner === app.key && version === formVersion) accountError.value = (e as Error).message;
  } finally {
    deactivating.value = false;
  }
}
const session = computed(() =>
  app.data.sessions.find((s) => s.id === app.route.id),
);
const titles: Record<string, string> = {
  settings: '设置',
  themeStyle: '主题样式',
  toneCustom: '随心调',
  menuCards: '常用入口',
  modelManage: '模型管理',
  chatSettings: '对话设置',
  accountSecurity: '账号与安全',
  youthMode: '青少年模式',
  logoutConfirm: '断开当前空间',
};
const colorGroups = [
  {
    name: '花与风',
    colors: [
      { name: '蔷薇', hue: 335, saturation: 64 },
      { name: '晚樱', hue: 350, saturation: 52 },
      { name: '杏子', hue: 24, saturation: 66 },
      { name: '藤萝', hue: 275, saturation: 49 },
    ],
  },
  {
    name: '山海之间',
    colors: [
      { name: '青岚', hue: 165, saturation: 44 },
      { name: '雾蓝', hue: 215, saturation: 48 },
      { name: '茶白', hue: 42, saturation: 35 },
      { name: '暮紫', hue: 250, saturation: 48 },
    ],
  },
];
const shortcuts = [
  { page: 'myCreation', name: '我的创作', icon: BookOpen },
  { page: 'shelf', name: '收集与卡册', icon: Heart },
  { page: 'masks', name: '身份面具', icon: UserRound },
  { page: 'memories', name: '会话记忆', icon: BookOpen },
  { page: 'support', name: '帮助与反馈', icon: MessageCircle },
  { page: 'authorBlock', name: '屏蔽管理', icon: ShieldCheck },
];
async function save() {
  try {
    await persist();
  } catch (e) {
    const message = operationError(e, '保存失败，请稍后重试。');
    if (message) notify(message);
  }
}
function apply() {
  applyAppearance();
}
function preset(hue: number, saturation: number) {
  p.value.hue = hue;
  p.value.saturation = saturation;
  apply();
  void save();
}
function restoreAppearance() {
  Object.assign(p.value, { hue: 345, saturation: 40, fontSize: 15, glass: 37.5 });
  apply();
  void save();
}
function mode(value: 'light' | 'dark') {
  p.value.mode = value;
  apply();
  void save();
}
function toggle(key: 'replyHints' | 'quickInput' | 'reducedMotion' | 'tilt') {
  p.value[key] = !p.value[key];
  apply();
  void save();
}
function wheel(event: PointerEvent) {
  const el = event.currentTarget as HTMLElement,
    rect = el.getBoundingClientRect();
  p.value.hue = Math.round(
    ((Math.atan2(
      event.clientY - rect.top - rect.height / 2,
      event.clientX - rect.left - rect.width / 2,
    ) *
      180) /
      Math.PI +
      450) %
      360,
  );
  apply();
}
function wheelStart(event: PointerEvent) {
  dragging.value = true;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  wheel(event);
}
function wheelEnd() {
  if (!dragging.value) return;
  dragging.value = false;
  void save();
}
function wheelKey(event: KeyboardEvent) {
  if (
    ![
      'ArrowLeft',
      'ArrowRight',
      'ArrowUp',
      'ArrowDown',
      'Home',
      'End',
    ].includes(event.key)
  )
    return;
  event.preventDefault();
  p.value.hue =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? 359
        : (p.value.hue +
            (['ArrowRight', 'ArrowUp'].includes(event.key) ? 5 : 355)) %
          360;
  apply();
  void save();
}
const knob = computed(() => {
  const angle = ((p.value.hue - 90) * Math.PI) / 180;
  return {
    left: `${50 + 43 * Math.cos(angle)}%`,
    top: `${50 + 43 * Math.sin(angle)}%`,
  };
});
const leaving = ref(false);
async function leave() {
  if (leaving.value) return;
  leaving.value = true;
  try { await disconnect(); if (!app.authenticated) navigate('login'); }
  finally { leaving.value = false; }
}
</script>

<template>
  <section class="personal-page stack">
    <header class="page-heading">
      <BackButton @click="back()" />
      <div>
        <span class="eyebrow page-ornament" lang="en" aria-hidden="true">MAKE IT YOURS</span>
        <h1>{{ titles[page] || '设置' }}</h1>
      </div>
    </header>
    <SettingsOverview v-if="page === 'settings'" />
    <template v-else-if="page === 'themeStyle' || page === 'toneCustom'">
      <article class="glass appearance-preview">
        <div class="toolbar">
          <span class="eyebrow">A LITTLE PREVIEW</span
          ><span class="badge">{{ p.mode === 'light' ? '浅色' : '暗色' }}</span>
        </div>
        <h2>把宇宙调成你的颜色。</h2>
        <p>在每一次阅读里，留一点属于你的光。</p>
        <div class="preview-bubble">故事的下一页，由你决定。</div>
        <div class="toolbar">
          <button class="button quiet" @click="mode('light')">
            <Sun :size="17" />浅色
            <Check v-if="p.mode === 'light'" :size="15" /></button
          ><button class="button quiet" @click="mode('dark')">
            <Moon :size="17" />暗色
            <Check v-if="p.mode === 'dark'" :size="15" /></button
          ><button
            v-if="page === 'themeStyle'"
            class="button primary"
            @click="navigate('toneCustom')"
          >
            <Palette :size="17" />随心调
          </button>
        </div>
      </article>
      <template v-if="page === 'themeStyle'"
        ><article
          v-for="group in colorGroups"
          :key="group.name"
          class="glass panel stack"
        >
          <h2>{{ group.name }}</h2>
          <div class="theme-swatches">
            <button
              v-for="color in group.colors"
              :key="color.name"
              :aria-pressed="
                p.hue === color.hue && p.saturation === color.saturation
              "
              @click="preset(color.hue, color.saturation)"
            >
              <span
                :style="{
                  background: `linear-gradient(140deg,hsl(${color.hue} ${color.saturation}% 94%),hsl(${color.hue} ${color.saturation}% 70%))`,
                }"
                ><Check
                  v-if="
                    p.hue === color.hue && p.saturation === color.saturation
                  "
                  :size="19" /></span
              ><small>{{ color.name }}</small>
            </button>
          </div>
        </article>
        <button v-if="false" class="glass feature-entry" @click="navigate('dressingStore')">
          <div>
            <h2>装扮商店</h2>
            <p class="muted">主题、字体、气泡与卡面</p>
          </div>
          <ArrowUpRight :size="21" /></button
      ></template>
      <template v-else
        ><article class="glass panel stack">
          <h2>色彩</h2>
          <div
            class="color-wheel"
            tabindex="0"
            role="slider"
            aria-label="主题色轮"
            :aria-valuenow="p.hue"
            aria-valuemin="0"
            aria-valuemax="359"
            :aria-valuetext="`${p.hue} 度`"
            @pointerdown="wheelStart"
            @pointermove="dragging && wheel($event)"
            @pointerup="wheelEnd"
            @pointercancel="wheelEnd"
            @keydown="wheelKey"
          >
            <span
              class="wheel-core"
              :style="{
                background: `hsl(${p.hue} ${p.saturation}% ${p.mode === 'dark' ? 25 : 90}%)`,
              }"
              ><Palette :size="28" /><b>{{ p.hue }}°</b></span
            ><span class="wheel-knob" :style="knob" />
          </div>
          <label class="field range-field" for="appearance-hue"
            >主题色 <output>{{ p.hue }}°</output
            ><input
              id="appearance-hue"
              aria-label="主题色"
              v-model.number="p.hue"
              type="range"
              min="0"
              max="359"
              @input="apply"
              @change="save" /></label
          ><label class="field range-field" for="appearance-saturation"
            >色彩浓度 <output>{{ p.saturation }}%</output
            ><input
              id="appearance-saturation"
              aria-label="色彩浓度"
              v-model.number="p.saturation"
              type="range"
              min="0"
              max="100"
              @input="apply"
              @change="save"
          /></label>
        </article>
        <article class="glass panel stack">
          <h2>文字与玻璃</h2>
          <label class="field range-field" for="appearance-font-scale"
            >文字大小 <output>{{ fontScale }}%</output
            ><input
              id="appearance-font-scale"
              aria-label="文字大小"
              v-model.number="fontScale"
              type="range"
              min="90"
              max="120"
              step="1"
              @input="apply"
              @change="save" /></label
          ><label class="field range-field" for="appearance-glass"
            >玻璃浓度 <output>{{ glassLevel }} / 16</output
            ><input
              id="appearance-glass"
              aria-label="玻璃浓度"
              v-model.number="glassLevel"
              type="range"
              min="0"
              max="16"
              step="1"
              @input="apply"
              @change="save"
          /></label>
          <p class="muted small-note">调整会实时应用，并保存在当前设备。</p>
        </article>
        <button class="button quiet" @click="restoreAppearance">
          恢复默认设置
        </button></template
      >
    </template>
    <template v-else-if="page === 'menuCards'"
      ><p class="muted">让常用的功能近一点。</p>
      <div class="card-grid">
        <button
          v-for="item in shortcuts"
          :key="item.page"
          class="glass shortcut-card"
          @click="navigate(item.page)"
        >
          <component :is="item.icon" :size="24" />
          <h2>{{ item.name }}</h2>
          <ArrowUpRight :size="18" />
        </button></div
    ></template>
    <template v-else-if="page === 'modelManage'"
      ><article class="glass panel stack">
        <span class="eyebrow">AVAILABLE MODELS</span>
        <h2>当前可用模型</h2>
        <ModelPicker v-if="app.businessMode" />
        <template v-else-if="app.capabilities.models?.length"
          ><div
            v-for="model in app.capabilities.models"
            :key="model"
            class="settings-row"
          >
            <span>{{ model }}</span
            ><span class="badge">可用</span>
          </div></template
        >
        <p v-else class="muted">登录后查看可用模型。</p>
        <button
          v-if="!app.authenticated"
          class="button primary"
          @click="navigate('login')"
        >
          登录
        </button>
      </article></template
    >
    <template v-else-if="page === 'chatSettings'"
      ><article class="glass panel stack">
        <h2>{{ session?.title || '对话偏好' }}</h2>
        <ModelPicker v-if="app.businessMode && session" />
        <ConversationWork
          v-if="app.businessMode && session"
          :session-id="session.id"
        />
        <div class="settings-row">
          <span>回复提示<small>显示对话后的建议输入</small></span
          ><button
            class="switch"
            role="switch"
            :aria-checked="p.replyHints"
            aria-label="回复提示"
            @click="toggle('replyHints')"
          >
            <span />
          </button>
        </div>
        <div class="settings-row">
          <span>快捷输入<small>显示常用表达模板</small></span
          ><button
            class="switch"
            role="switch"
            :aria-checked="p.quickInput"
            aria-label="快捷输入"
            @click="toggle('quickInput')"
          >
            <span />
          </button>
        </div>
      </article>
      <section v-if="app.businessMode && session?.conversationId" class="glass panel stack chat-context-settings" aria-label="上下文设置">
        <h3>上下文设置</h3>
        <SessionContextPanel :key="session.id" :session-id="session.id" />
      </section>
      <div class="glass panel stack">
        <button
          class="settings-row"
          @click="navigate({ page: 'masks', id: app.route.id })"
        >
          <span>身份面具</span><ChevronRight :size="18" /></button
        ><button
          class="settings-row"
          @click="navigate({ page: 'memories', id: app.route.id })"
        >
          <span>会话记忆</span><ChevronRight :size="18" /></button
        ><button class="settings-row" @click="navigate('toneCustom')">
          <span>阅读外观</span><ChevronRight :size="18" />
        </button>
      </div>
    </template>
    <template v-else-if="page === 'accountSecurity'"
      ><article class="glass panel stack">
        <ShieldCheck :size="30" />
        <h2>当前账户与空间</h2>
        <p v-if="businessClient()?.device" class="muted">{{ deviceBackupNotice() }}</p>
        <p v-else class="muted">
          {{
            app.authenticated
              ? '你的角色、会话和进度保存在当前账户的空间中。'
              : '登录后，可以访问自己的角色、会话和进度。'
          }}
        </p>
        <button
          v-if="!app.authenticated"
          class="button"
          @click="navigate('login')"
        >
          登录
        </button>
      </article>
      <div class="glass panel stack">
        <button class="settings-row" @click="navigate('authorBlock')">
          <span>屏蔽名单</span><ChevronRight :size="17" />
        </button>
        <button v-if="businessClient()?.device" class="settings-row" @click="navigate('historyShare')">
          <span>我的对话分享</span><ChevronRight :size="17" />
        </button>
        <button v-if="!businessClient()?.device" class="settings-row" @click="exportWorkspace()">
          <span>导出我的数据</span><Download :size="18" />
        </button>
        <WorkspaceBackupImport v-if="app.businessMode && !businessClient()?.device" />
        <DeviceArchive v-if="businessClient()?.device" />
      </div>
      <details v-if="app.businessMode" :key="app.key" class="glass panel stack" @toggle="toggleDeactivation">
        <summary>注销账户</summary>
        <p class="muted">
          注销将删除本账号的私人作品和身份资料，并清理本账号在{{ playerPlatform ? '此应用' : '此浏览器' }}中的对话、记忆和存档。其他设备、其他浏览器和已导出的备份需自行清理。公开作品会下架。财务及必要审核记录依法保留，其他用户已复制的作品不受影响。请先导出所需数据。
        </p>
        <p v-if="pinState === 'loading'" role="status">正在检查账户安全设置…</p>
        <template v-else-if="pinState === 'error'">
          <p role="alert">暂时无法读取账户安全设置，请重试。</p>
          <button class="button quiet" @click="loadPinState">重新检查</button>
        </template>
        <form
          v-else-if="pinState !== 'closed'"
          v-validate
          class="stack"
          autocomplete="off"
          @submit.prevent="deactivateAccount"
        >
          <label class="field">
            输入“注销账户”确认
            <!-- 避免密码管理器将密码框前的文本输入识别为登录账号。 -->
            <textarea
              v-model="deleteConfirmation"
              class="deactivation-confirmation"
              name="deactivation-confirmation"
              rows="1"
              autocomplete="off"
              autocorrect="off"
              spellcheck="false"
            ></textarea>
          </label>
          <label v-if="pinState === 'required'" class="field">
            监护密码（6 位数字）
            <input
              v-model="deletePin"
              type="password"
              name="guardian-pin"
              inputmode="numeric"
              maxlength="6"
              autocomplete="off"
            />
          </label>
          <p v-if="accountError" role="alert" class="studio-alert status-banner">
            {{ accountError }}
          </p>
          <button
            class="button danger"
            :disabled="!canDeactivate"
          >
            确认注销账户
          </button>
        </form>
      </details>
      </template
    >
    <template v-else-if="page === 'youthMode'"
      ><article class="glass panel stack">
        <ShieldCheck :size="30" />
        <h2>青少年模式尚未开放</h2>
        <p class="muted">
          适龄内容范围、监护验证与使用限制准备中。当前页面不会开启或关闭账号限制。
        </p>
        <button class="button" disabled>设置监护密码</button
        ><button class="button quiet" @click="navigate('accountSecurity')">
          账号与安全
        </button>
      </article></template
    >
    <template v-else-if="page === 'logoutConfirm'"
      ><article class="glass panel stack">
        <LogOut :size="30" />
        <h2>要退出当前账户吗？</h2>
        <p class="muted">
          退出不会删除本账号在{{ playerPlatform ? '此应用' : '此浏览器' }}中已保存的记录。下次可使用邮箱和密码登录。
        </p>
        <p v-if="app.busy" class="muted">已提交的任务会继续在后台处理，重新登录后可恢复查看。</p>
        <div class="toolbar">
          <button class="button primary" :disabled="leaving" @click="leave">
            退出登录</button
          ><button class="button quiet" @click="back()">继续使用</button>
        </div>
      </article></template
    >
  </section>
</template>
<style scoped>
.deactivation-confirmation { resize: none; line-height: 1.5; }
.chat-context-settings > h3 { font-size: var(--text-13); font-weight: 400; }
</style>
