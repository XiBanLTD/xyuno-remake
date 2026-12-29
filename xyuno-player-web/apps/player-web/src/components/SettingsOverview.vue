<script setup lang="ts">
import { playerPlatform } from '../../../../packages/web-shared/src/services/player-platform';
import { computed, ref, onBeforeUnmount } from 'vue';
import { BookOpen, ChevronRight, LogOut, Palette, Settings, ShieldCheck, Volume2 } from '@lucide/vue';
import { app, navigate, persist, applyAppearance, notify } from '../../../../packages/web-shared/src/store';
import { operationError } from '../../../../packages/web-shared/src/services/error-feedback';
import { routeAvailable } from '../../../../packages/web-shared/src/v1023';

const updates=playerPlatform?.updates;
const updateLabel=ref('');
function updateVersion() {
  if(updates)updateLabel.value=updates.checking?'检查中…':updates.available?'有新版本':
    updates.name?'当前版本 '+updates.name:'版本未知';
}
updateVersion();
const unsubscribe=updates?.subscribe(updateVersion);
onBeforeUnmount(()=>{ unsubscribe?.(); updates?.leave(); });
const p = computed(() => app.data.preferences);
const saving = ref(false);
async function toggle(key: 'reducedMotion' | 'tilt') {
  if (saving.value) return;
  const preferences = p.value, owner = app.key, before = preferences[key];
  preferences[key] = !before;
  applyAppearance();
  saving.value = true;
  try { await persist(); }
  catch (error) {
    if (app.key === owner && p.value === preferences) {
      preferences[key] = before;
      applyAppearance();
      const message = operationError(error, '保存失败，请稍后重试。');
      if (message) notify(message);
    }
  } finally { saving.value = false; }
}
</script>
<template>
  <section class="settings-overview stack" aria-label="个人设置">
      <h2 class="section-label">偏好设置</h2>
      <div class="stack">
        <button
          class="glass settings-row panel"
          @click="navigate('themeStyle')"
        >
          <Palette :size="21" /><span
            >主题与外观<small
              >{{ p.mode === 'dark' ? '暗色' : '浅色' }} ·
              {{ Math.round(Math.min(120, Math.max(90, p.fontSize / 15 * 100))) }}%</small
            ></span
          ><ChevronRight :size="18" /></button
        ><button
          class="glass settings-row panel"
          @click="navigate('menuCards')"
        >
          <Settings :size="21" /><span
            >常用入口<small>创作、收藏与个人工具</small></span
          ><ChevronRight :size="18" />
        </button>
        <button v-if="routeAvailable('voiceLib', app.capabilities)" class="glass settings-row panel" @click="navigate('voiceLib')">
          <Volume2 :size="21" /><span>角色声音<small>注册、试听与选择音色</small></span><ChevronRight :size="18" />
        </button>
        <article class="glass settings-row panel">
          <span>减少动态效果<small>降低页面切换与装饰动画</small></span
          ><button
            class="switch"
            :disabled="saving"
            role="switch"
            :aria-checked="p.reducedMotion"
            aria-label="减少动态效果"
            @click="toggle('reducedMotion')"
          >
            <span />
          </button>
        </article>
        <article class="glass settings-row panel">
          <span
            >卡片轻倾斜<small>随指针微微转动；触屏不请求传感器权限</small></span
          ><button
            class="switch"
            :disabled="saving"
            role="switch"
            :aria-checked="p.tilt"
            aria-label="卡片轻倾斜"
            @click="toggle('tilt')"
          >
            <span />
          </button>
        </article>
      </div>
      <h2 class="section-label">账号与安全</h2>
      <button
        class="glass settings-row panel"
        @click="navigate('accountSecurity')"
      >
        <ShieldCheck :size="21" /><span
          >当前账户与空间<small>{{
            app.authenticated ? '已登录' : '尚未登录'
          }}</small></span
        ><ChevronRight :size="18" /></button
      ><button v-if="routeAvailable('youthMode', app.capabilities)" class="glass settings-row panel" @click="navigate('youthMode')">
        <BookOpen :size="21" /><span
          >青少年模式<small>适龄内容与使用时段管理</small></span
        ><ChevronRight :size="18" />
      </button>
      <h2 class="section-label">账户与数据</h2>
      <div class="glass panel stack">
        <button class="settings-row" @click="navigate('editProfile')">
          <span>编辑个人资料</span><ChevronRight :size="17" /></button
        ><button class="settings-row" @click="navigate('support')">
          <span>帮助与反馈</span><ChevronRight :size="17" /></button
        ><button v-if="updates" class="settings-row" :disabled="updateLabel==='检查中…'" @click="updates.check()">
          <span>检查更新</span><small>{{ updateLabel }}<i v-if="updateLabel==='有新版本'" class="update-dot" /></small>
          <ChevronRight :size="17" /></button
        ><button class="settings-row danger" @click="navigate('logoutConfirm')">
          <span>退出登录</span><LogOut :size="18" />
        </button>
      </div>
      <p v-if="!playerPlatform" class="muted small-note centered">芯宇宙 · WebApp 2</p>

  </section>
</template>

<style scoped>
.update-dot { display:inline-block; margin-left:6px; width:8px; height:8px; border-radius:50%; background:#ec495b; }
</style>
