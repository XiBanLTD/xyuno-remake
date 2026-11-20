<script setup lang="ts">
import logo from '../assets/brand/standard-logo-128.webp';
import logo2x from '../assets/brand/standard-logo-256.webp';
import logo4x from '../assets/brand/standard-logo-512.webp';
withDefaults(defineProps<{ sizes?: string }>(), { sizes: '115.2px' });
</script>
<template>
  <div class="auth-brand" aria-hidden="true">
    <img :src="logo" :srcset="`${logo} 128w, ${logo2x} 256w, ${logo4x} 512w`" :sizes="sizes" alt="" width="128" height="128" fetchpriority="high" />
  </div>
</template>
