<script setup lang="ts">
import type { RoleCard } from '../../../contracts/types';
defineProps<{ role: RoleCard; disabled?: boolean }>();
</script>
<template>
  <div v-for="option in ['os', 'chat'] as const" :key="option" class="option">
    <span><strong>{{ option === 'os' ? '内心 os' : '纯聊模式' }}</strong>
      <small>{{ option === 'os' ? '开启后允许角色对白概率性产生隐秘心声。' : '允许读者切换成为更像vchat的聊天模式。' }}</small></span>
    <button type="button" role="switch" :aria-label="option === 'os' ? '内心 os' : '纯聊模式'" :aria-checked="option === 'os' ? !!role.innerOs : !!role.pureChat?.enabled" :disabled="disabled"
      @click="option === 'os' ? role.innerOs = !role.innerOs : role.pureChat = { ...role.pureChat, enabled: !role.pureChat?.enabled }"><i /></button>
  </div>
</template>
<style scoped>
.option { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 44px; }
.option strong, .option small { display: block; }
.option strong { font-size: var(--text-13); font-weight: 500; }
.option small { color: var(--muted); font-size: var(--text-12); }
.option button { position: relative; flex: none; width: 52px; height: 20px; border: 0; padding: 0; border-radius: 999px; background: color-mix(in srgb, currentColor 9%, transparent); }
.option button::after { position: absolute; content: ''; inset: -12px 0; }
.option i { position: absolute; top: -3px; left: 3px; width: 26px; height: 26px; border-radius: 50%; background: radial-gradient(circle at 32% 25%,hsl(var(--hue) 4% 97%),hsl(var(--hue) 6% 89%) 58%,hsl(var(--hue) 9% 76%)); box-shadow: 0 1px 3px rgb(0 0 0 / .2); }
.option button[aria-checked=true] { background: var(--accent); }
.option button[aria-checked=true] i { transform: translateX(20px); }
</style>
