<script setup lang="ts">
import { computed } from 'vue';
import { Compass } from '@lucide/vue';
import { app, navigate } from '../../../../packages/web-shared/src/store';
import '../styles/auth.css';
withDefaults(defineProps<{ actions?: boolean }>(), { actions: true });
const title = computed(() => ({ messages: '消息', myCreation: '创作', shelf: '卡册', profile: '我的' }[app.route.page] || '发现'));
</script>
<template>
  <section class="guest-page standard-page" aria-labelledby="guest-title">
    <header class="page-heading"><div>
      <span class="eyebrow page-ornament" lang="en" aria-hidden="true">YOUR STORY BEGINS</span>
      <h1 id="guest-title">{{ title }}</h1>
    </div></header>
    <div class="guest-empty">
      <Compass :size="36" :stroke-width="1.6" aria-hidden="true" />
      <h2>{{ app.ready ? '你的故事，从这里开始' : '正在恢复登录状态…' }}</h2>
      <p>{{ app.ready ? '登录或注册后，探索角色与故事。' : '请稍候，你的内容正在准备中。' }}</p>
      <template v-if="app.ready && actions">
        <button class="button primary" @click="navigate('login')">登录</button>
        <button class="guest-register" @click="navigate('register')">创建新账户</button>
      </template>
    </div>
  </section>
</template>
