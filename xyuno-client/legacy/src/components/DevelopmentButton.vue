<script setup lang="ts">
import { showDevelopmentNotice } from '../services/development-notice';
</script>

<template>
  <button type="button" class="development-button" aria-disabled="true" title="该功能正在开发中" @click.stop="showDevelopmentNotice">
    <slot />
  </button>
</template>
