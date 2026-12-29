<script setup lang="ts">
import { onMounted, ref, shallowRef } from 'vue';
import type { RolePresentation } from '../../../contracts/types';
import RolePresentationFrame from './RolePresentationFrame.vue';
defineProps<{presentation:RolePresentation}>();
const anchor=ref<HTMLElement>(),surface=shallowRef<Element|null>(null);
onMounted(()=>{surface.value=anchor.value?.closest('.conversation-surface') || null;});
</script>
<template>
  <span hidden ref="anchor"></span>
  <Teleport v-if="surface" :to="surface">
    <RolePresentationFrame floating-island :presentation="presentation" :before="false" :after="false" title="角色卡悬浮播放器" />
  </Teleport>
</template>
