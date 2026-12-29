<script setup lang="ts">
import { onMounted, onBeforeUnmount } from 'vue';
import { app, replaceRoute } from '../../../../packages/web-shared/src/store';
import AuthBrand from './AuthBrand.vue';
import '../styles/auth.css';
const props = defineProps<{ loading?: boolean }>();
const emit = defineEmits<{ skip: [] }>();
let timer: ReturnType<typeof setTimeout> | undefined;
const looping = !props.loading && new URLSearchParams(location.search).get('preview') === 'splash' &&
  new URLSearchParams(location.search).get('loop') === '1';
function finish() {
  clearTimeout(timer);
  if (looping) {
    const url = new URL(location.href);
    url.searchParams.delete('preview'); url.searchParams.delete('loop');
    history.replaceState(history.state, '', url);
  }
  if (props.loading) emit('skip');
  else if (app.route.page === 'splash') replaceRoute({ page: 'discover' });
}
onMounted(() => { timer = setTimeout(() => looping ? location.reload() : finish(), 2000); });
onBeforeUnmount(() => clearTimeout(timer));
</script>
<template>
  <section class="auth-page auth-splash" :class="{ 'auth-startup': loading }" aria-label="芯宇宙开屏">
    <div class="auth-splash-body">
      <AuthBrand class="auth-stagger" />
      <h1 class="auth-stagger">芯宇宙</h1>
      <p class="auth-subtitle auth-stagger">让想象里的世界，有一个归处。</p>
      <span class="eyebrow page-ornament splash-ornament" lang="en" aria-hidden="true">EVERY CHOICE ECHOES</span>
    </div>
    <div class="auth-splash-actions">
      <p role="status">{{ looping ? '测试预览 · 每 2 秒自动刷新' : '即将进入发现' }}</p>
      <button class="auth-link" @click="finish">{{ looping ? '停止循环，进入发现' : '跳过开屏' }}</button>
    </div>
  </section>
</template>
