<script setup lang="ts">
defineProps<{ quick?: boolean }>();
</script>
<template>
  <header class="display-intro">
    <span class="eyebrow page-ornament" lang="en" aria-hidden="true">{{ quick ? 'QUICK START' : 'FIRST IMPRESSION' }}</span>
    <h2>{{ quick ? '从一个灵感，开始对话' : '让角色，从第一眼开始' }}</h2>
    <p>{{ quick ? '写下角色描述与开场白，快速完成一张角色卡。' : '先完成作品名片，再决定如何与读者相遇。' }}</p>
  </header>
</template>
