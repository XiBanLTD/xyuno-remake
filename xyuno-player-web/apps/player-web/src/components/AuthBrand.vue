<script setup lang="ts">
import small from '../../../../packages/web-shared/src/assets/brand/standard-logo-128.webp';
import medium from '../../../../packages/web-shared/src/assets/brand/standard-logo-256.webp';
import large from '../../../../packages/web-shared/src/assets/brand/standard-logo-512.webp';

withDefaults(defineProps<{ sizes?: string }>(), { sizes: '115.2px' });

// Android's remote modules run in the APK document. The matching APK asset
// keeps the same content hash but has no site-only "player-" prefix.
function brandImage(source: string) {
  if (import.meta.env.MODE !== 'remote') return source;
  const file = source.slice(source.lastIndexOf('/') + 1);
  return '/assets/' + file.replace(/^player-/, '');
}
const logo = brandImage(small);
const logo2x = brandImage(medium);
const logo4x = brandImage(large);
</script>
<template>
  <div class="auth-brand" aria-hidden="true">
    <img :src="logo" :srcset="`${logo} 128w, ${logo2x} 256w, ${logo4x} 512w`" :sizes="sizes" alt="" width="128" height="128" fetchpriority="high" />
  </div>
</template>
