<script setup lang="ts">
import { playerPlatform } from '../../../../packages/web-shared/src/services/player-platform';
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { Download, Share2, X } from '@lucide/vue';
import { createShareCover } from '../services/share-cover';
import { notify, toastHost } from '../../../../packages/web-shared/src/store';
const props = defineProps<{ card: { name: string; cover?: string; imageId?: string; introduction?: string; tags?: string[] }; author?: string }>();
const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLDialogElement>(), image = ref(''), busy = ref(false), canShare = ref(false);
let file: File | undefined, alive = true;
async function generate() {
  if (busy.value) return;
  if (toastHost.value === dialog.value) notify('');
  busy.value = true;
  try {
    const result = await createShareCover(props.card, props.author || '');
    if (!alive) return;
    if (image.value) URL.revokeObjectURL(image.value);
    image.value = URL.createObjectURL(result.blob);
    file = new File([result.blob], (props.card.name.replace(/[\\/:*?"<>|]/g, '').slice(0, 60) || '角色卡') + '-芯宇宙.png', { type: 'image/png' });
    canShare.value = !!playerPlatform || Boolean(navigator.canShare?.({ files: [file] }));
  } catch (cause) { if (alive) notify((cause as Error).message, dialog.value); }
  finally { if (alive) busy.value = false; }
}
async function saveCover() {
  if (!file || !playerPlatform) return;
  try { if (await playerPlatform.save(file,'cover') && alive) notify('图片已保存', dialog.value); }
  catch { if (alive) notify('图片保存失败', dialog.value); }
}
async function share() {
  if (!file) return;
  try {
    if (playerPlatform) return await playerPlatform.save(file,'share');
    await navigator.share({ files: [file], title: props.card.name }); }
  catch (cause) { if (alive && (cause as Error).name !== 'AbortError') notify('当前网络不稳定，请重试～ [NET-005]', dialog.value); }
}
onMounted(() => { dialog.value?.showModal(); void generate(); });
onBeforeUnmount(() => { alive = false; if (toastHost.value === dialog.value) notify(''); dialog.value?.close(); if (image.value) URL.revokeObjectURL(image.value); });
</script>
<template>
  <Teleport to="body">
    <dialog ref="dialog" class="role-share-dialog glass" aria-labelledby="role-share-title" @cancel.prevent="emit('close')" @click.self="emit('close')">
      <header><h2 id="role-share-title">分享卡片</h2><button type="button" class="icon-button" aria-label="关闭分享" autofocus @click="emit('close')"><X :size="18" /></button></header>
      <p v-if="busy" role="status">正在生成分享图片…</p>
      <img v-if="image" :src="image" alt="带芯宇宙水印的角色卡分享封面" width="1080" height="1440" />
      <footer>
        <button v-if="!image && !busy" type="button" class="button" @click="generate">重新生成</button>
        <button v-if="image && playerPlatform" class="button primary" @click="saveCover"><Download :size="18" />保存图片</button>
        <a v-else-if="image" class="button primary" :href="image" :download="file?.name"><Download :size="18" />保存图片</a>
        <button v-if="canShare" type="button" class="button" @click="share"><Share2 :size="18" />系统分享</button>
      </footer>
    </dialog>
  </Teleport>
</template>
<style scoped>
.role-share-dialog { width: min(88%, 360px); max-height: 88dvh; margin: auto; padding: 13px; border: 1px solid var(--border); border-radius: 23px; color: var(--ink); overflow: auto; overscroll-behavior: contain; font-family: var(--sans); }
.role-share-dialog::backdrop { background: color-mix(in srgb, var(--ink) 35%, transparent); backdrop-filter: blur(8px); }
header, footer { display: flex; align-items: center; gap: 8px; }
header { justify-content: space-between; margin-bottom: 9px; }
h2 { font-size: var(--text-15); font-weight: 500; margin: 0; }
p { font-size: var(--text-12); line-height: 1.6; }
img { display: block; width: auto; max-width: 100%; height: auto; max-height: 56dvh; object-fit: contain; border-radius: 14px; margin-inline: auto; }
footer { flex-wrap: wrap; justify-content: center; margin-top: 13px; }
.button { display: inline-flex; align-items: center; gap: 6px; font-size: var(--text-13); font-weight: 500; border-radius: 14px; text-decoration: none; white-space: nowrap; min-height: 44px; }
</style>
