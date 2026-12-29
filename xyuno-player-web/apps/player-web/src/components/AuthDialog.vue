<script setup lang="ts">
import { watch } from 'vue';
import { app, navigate } from '../../../../packages/web-shared/src/store';

// Bridge existing login entry points to email pages; stored credentials stay
// internal. Users no longer enter an SK manually.
watch(() => app.authOpen, (open) => {
  if (!open) return;
  app.authOpen = false;
  if (!['login', 'register', 'forgot'].includes(app.route.page)) navigate('login');
}, { immediate: true });
</script>
<template></template>
