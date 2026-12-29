<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { app, businessClient, persist, uid, uploadPortrait } from '../../../../packages/web-shared/src/store';
import type { Mask } from '../../../../packages/contracts/types';
import { validateCover, type AvatarCrop } from '../../../../packages/web-shared/src/services/authoring-artwork';
import { operationError } from '../../../../packages/web-shared/src/services/error-feedback';
import AvatarCropDialog from '../../../../packages/web-shared/src/components/AvatarCropDialog.vue';
import PlayerAvatar from '../../../../packages/web-shared/src/components/PlayerAvatar.vue';
const props = defineProps<{ mask?: Mask; disabled?: boolean }>();
const emit = defineEmits<{ saved: [mask: Mask]; cancel: [] }>();
const name = ref(props.mask?.name || ''), description = ref(props.mask?.description || '');
const avatarId = ref(props.mask?.avatarImageId || ''), preview = ref('');
const input = ref<HTMLInputElement>(), nameInput = ref<HTMLInputElement>();
const source = ref<Blob>(), avatar = ref<Blob>(), crop = ref<AvatarCrop>();
const error = ref(''), busy = ref(false);
const id = props.mask?.id || uid(), owner = app.key;
let alive = true, retry: { payload: string; key: string } | undefined;
const current = () => alive && owner === app.key;
function clearPreview() { if (preview.value) URL.revokeObjectURL(preview.value); preview.value = ''; }
function choose(event: Event) {
  const target = event.target as HTMLInputElement, file = target.files?.[0]; target.value = '';
  if (!file || busy.value) return;
  error.value = '';
  try { validateCover(file); source.value = file; crop.value = undefined; }
  catch (cause) { error.value = (cause as Error).message; }
}
function confirm(blob: Blob, position: AvatarCrop) {
  clearPreview(); preview.value = URL.createObjectURL(blob); avatar.value = blob;
  crop.value = position; source.value = undefined;
}
function removeAvatar() { clearPreview(); avatar.value = undefined; avatarId.value = ''; }
function hasUnsavedChanges() {
  return name.value !== (props.mask?.name || '') ||
    description.value !== (props.mask?.description || '') ||
    avatarId.value !== (props.mask?.avatarImageId || '') || !!avatar.value || !!source.value;
}
function discardChanges() {
  if (busy.value) return false;
  clearPreview();
  source.value = undefined;
  avatar.value = undefined;
  crop.value = undefined;
  name.value = props.mask?.name || '';
  description.value = props.mask?.description || '';
  avatarId.value = props.mask?.avatarImageId || '';
  error.value = '';
  return true;
}
defineExpose({ hasUnsavedChanges, discardChanges });
async function save() {
  if (busy.value || props.disabled || !current()) return;
  if (!name.value.trim()) { error.value = '请填写玩家名称。'; nameInput.value?.focus(); return; }
  if (description.value.length > 300 && description.value !== props.mask?.description) {
    error.value = '玩家人设最多 300 字，请精简后保存。'; return;
  }
  busy.value = true; error.value = '';
  try {
    if (avatar.value) {
      const uploaded = await uploadPortrait(new File([avatar.value], 'player-avatar.webp', { type: 'image/webp' }));
      if (!current()) return;
      avatarId.value = uploaded.id; avatar.value = undefined;
    }
    const mask: Mask = { id, name: name.value.trim(), description: description.value.trim(), avatarImageId: avatarId.value || undefined };
    const client = businessClient();
    if (client) {
      const old = client.personas.get(id);
      const body = { name: mask.name, description: mask.description, avatar_asset_id: mask.avatarImageId || null,
        ...(old ? { revision: old.revision } : { client_id: id }) };
      const payload = JSON.stringify(body);
      if (retry?.payload !== payload) retry = { payload, key: uid() };
      const row = await client.write(old ? '/personas/' + old.id : '/personas', old ? 'PATCH' : 'POST', body, retry!.key);
      if (!current() || client !== businessClient()) return;
      client.personas.set(id, row);
    }
    const index = app.data.masks.findIndex(item => item.id === id);
    if (index < 0) app.data.masks.push(mask); else app.data.masks[index] = mask;
    if (!client) await persist();
    if (current()) emit('saved', mask);
  } catch (cause) { if (current()) error.value = operationError(cause); }
  finally { if (current()) busy.value = false; }
}
watch(() => app.key, () => { if (owner !== app.key) emit('cancel'); });
onBeforeUnmount(() => { alive = false; clearPreview(); });
</script>
<template>
  <form v-validate class="persona-editor" @submit.prevent="save" :aria-busy="busy">
    <h3>{{ mask ? '编辑身份面具' : '添加身份面具' }}</h3>
    <div class="persona-avatar-row">
      <button type="button" class="persona-avatar-button" aria-label="上传玩家头像" :disabled="busy || disabled" @click="input?.click()"><PlayerAvatar :image-id="avatarId" :name="name" :preview="preview" /></button>
      <button type="button" class="button quiet" :disabled="busy || disabled" @click="input?.click()">{{ avatarId || avatar ? '更换头像' : '上传头像' }}</button>
      <button v-if="avatarId || avatar" type="button" class="button quiet" :disabled="busy || disabled" @click="removeAvatar">移除头像</button>
    </div>
    <input ref="input" type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden aria-label="玩家头像文件" @change="choose" />
    <label class="field">玩家名称 *<input ref="nameInput" v-model="name" maxlength="100" required :disabled="busy || disabled" placeholder="填写玩家名称" /></label>
    <label class="field">玩家人设<textarea v-model="description" maxlength="300" rows="5" :disabled="busy || disabled" placeholder="例如：我是第一次来片场的录音师，话少，遇事喜欢先观察。" /><small class="muted">最多 300 字。写下希望角色知道的身份、性格或经历。</small></label>
    <p class="muted">保存后可在所有会话中选择。头像图片不超过 5 MB。</p>
    <p v-if="error" class="persona-error" role="alert">{{ error }}</p>
    <div class="toolbar"><button type="button" class="button quiet" :disabled="busy" @click="emit('cancel')">取消</button><button type="submit" class="button primary" :disabled="busy || disabled">{{ busy ? '正在保存…' : '保存并使用' }}</button></div>
    <AvatarCropDialog v-if="source" :source="source" :initial="crop" @cancel="source = undefined" @confirm="confirm" />
  </form>
</template>
<style scoped>
.persona-editor { display: grid; gap: 13px; border-top: 1px solid var(--line); padding-top: 13px; min-width: 0; }
h3 { margin: 0; font: 500 var(--text-13)/1.6 var(--sans); }
.persona-avatar-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.persona-avatar-button { padding: 0; width: 56px; height: 56px; border-radius: 999px; border: 1px solid var(--border); }
.persona-error { color: var(--accent); font-size: var(--text-12); }
.toolbar { justify-content: flex-end; }
textarea { resize: vertical; }
</style>
