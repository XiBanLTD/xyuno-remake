<script setup lang="ts">
import Artwork from '../../../../packages/web-shared/src/components/Artwork.vue';
import Icon from '../../../../packages/web-shared/src/components/Icon.vue';
withDefaults(
  defineProps<{
    cover?: string;
    imageId?: string;
    title: string;
    turns?: number;
    disabled?: boolean;
  }>(),
  { turns: 0 },
);
const emit = defineEmits<{ new: [] }>();
</script>
<template>
  <aside class="reading-aside">
    <div class="reading-poster">
      <Artwork :src="cover" :image-id="imageId" :name="title" />
    </div>
    <span class="eyebrow">YOUR OWN CHAPTER</span>
    <h2>{{ title }}</h2>
    <p>在字里行间，<br />留下一种不同的人生。</p>
    <button class="quiet" :disabled="disabled" @click="emit('new')">
      <Icon name="plus" :size="16" />开启新的会话</button
    ><span class="fine-print">{{ turns }} 次互动 · 上下滚动回看</span>
  </aside>
</template>
