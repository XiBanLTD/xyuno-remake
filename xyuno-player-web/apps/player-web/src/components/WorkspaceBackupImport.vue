<script setup lang="ts">
import { ref, watch } from 'vue';
import { Upload } from '@lucide/vue';
import { app, businessClient, notify } from '../../../../packages/web-shared/src/store';

const fileInput = ref<HTMLInputElement>(), modal = ref<HTMLDialogElement>();
const busy = ref(false), error = ref(''), needsOwner = ref(false), profile = ref(false);
const email = ref(''), password = ref(''), job = ref(''), ticket = ref('');
const counts = ref<Record<string, number>>(), duplicate = ref(false);
let generation = 0;
function clear() {
  generation++;
  modal.value?.close();
  email.value = password.value = job.value = ticket.value = error.value = '';
  needsOwner.value = profile.value = busy.value = duplicate.value = false;
  counts.value = undefined;
}
watch(() => app.key, clear, {flush:'sync'});
async function run(action:'upload'|'verify'|'confirm', file?:File) {
  const client = businessClient(), current = generation;
  if (!client || busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    if (action === 'upload' && file) {
      const upload = await client.write('/backups/upload','POST',{size:file.size});
      if (current !== generation) return;
      job.value = upload.job;
      const form = new FormData();
      for (const [key,value] of Object.entries(upload.fields)) form.append(key,String(value));
      form.append('file',file);
      // OSS accepts a signed form without CORS. Preview verifies the uploaded object server-side.
      await fetch(upload.url,{method:'POST',body:form,mode:'no-cors',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(300000)});
    }
    if (current !== generation) return;
    if (action === 'confirm') {
      await client.write('/backups/confirm','POST',{job:job.value,ticket:ticket.value,profile:profile.value});
      if (current !== generation) return;
      clear();
      notify('备份已导入。');
      location.reload();
      return;
    }
    // Keep passwords out of BusinessWorkspace's pending mutation cache.
    const result = await client.api.request('/api/v1/backups/preview','POST',{
      job:job.value,...(action==='verify'?{login:{email:email.value,password:password.value}}:{})
    });
    if (current !== generation) return;
    needsOwner.value = result.requiresOwner === true;
    counts.value = result.counts;
    ticket.value = result.ticket || '';
    duplicate.value = result.alreadyImported === true;
    profile.value = result.sameAccount === true;
  } catch (e) {
    if (current === generation) error.value = e instanceof Error ? e.message : '导入失败，请重试。';
  } finally {
    if (current === generation) { busy.value = false; password.value = ''; }
  }
}
function selectFile() {
  const file = fileInput.value?.files?.[0];
  if (!file || !fileInput.value) return;
  fileInput.value.value = '';
  clear();
  modal.value?.showModal();
  void run('upload',file);
}
</script>
<template>
  <button class="settings-row" @click="fileInput?.click()"><span>导入加密备份</span><Upload :size="18"/></button>
  <input ref="fileInput" hidden type="file" accept=".xybackup" @change="selectFile">
  <dialog ref="modal" class="glass modal import-dialog" aria-label="导入加密备份" @cancel.prevent="!busy && clear()">
    <form class="stack" @submit.prevent="needsOwner ? run('verify') : run('confirm')">
      <h2>导入加密备份</h2>
      <p v-if="busy" role="status">正在处理备份…</p>
      <template v-if="needsOwner">
        <p>请验证导出这份备份的原账号。</p>
        <label class="field">原账号邮箱<input v-model="email" type="email" required autocomplete="off"></label>
        <label class="field">原账号密码<input v-model="password" type="password" required autocomplete="off"></label>
      </template>
      <template v-if="counts">
        <p v-if="duplicate">当前账号已经导入过这份备份。</p>
        <p v-else>将向当前账号「{{ app.data.profile.name }}」新增 {{ counts.roles }} 张角色卡、{{ counts.stories }} 个故事、{{ counts.sessions }} 个会话、{{ counts.messages }} 条消息和 {{ counts.memories }} 条记忆。</p>
        <label v-if="!duplicate"><input v-model="profile" type="checkbox">同时恢复昵称、头像和个人偏好</label>
      </template>
      <p v-if="error" role="alert">{{ error }}</p>
      <button v-if="needsOwner || (ticket && !duplicate)" class="button primary" :disabled="busy">{{ needsOwner ? '验证原账号' : '确认导入' }}</button>
      <button type="button" class="button quiet" :disabled="busy" @click="clear">关闭</button>
    </form>
  </dialog>
</template>
