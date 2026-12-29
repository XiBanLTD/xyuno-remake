<script setup lang="ts">
import { playerPlatform } from '../../../../packages/web-shared/src/services/player-platform';
import { deviceBackupRestore } from '../services/backup-guidance';
import { onUnmounted, ref } from 'vue';
import { Download, Upload, FileCheck2 } from '@lucide/vue';
import { businessClient, notify } from '../../../../packages/web-shared/src/store';
import type { SourceLogin } from '../../../../packages/web-shared/src/services/local-chat/backup-transfer';

const picker=ref<HTMLInputElement>(), busy=ref(false), progress=ref<number>(), phase=ref('');
const importing=ref(false), transferDialog=ref<HTMLDialogElement>();
let active=true;
const modal=ref<HTMLDialogElement>(), email=ref(''), password=ref(''), error=ref('');
let answer:((login?:SourceLogin)=>void)|undefined;
function askSource(message:string) {
  transferDialog.value?.close();
  error.value=message;
  phase.value='等待验证原账号';
  progress.value=undefined;
  return new Promise<SourceLogin|undefined>(resolve=>{
    answer=resolve;
    modal.value?.showModal();
  });
}
function finish(submit=false) {
  modal.value?.close();
  answer?.(submit ? {email:email.value.trim(),password:password.value} : undefined);
  answer=undefined;
  password.value='';
}
onUnmounted(()=>{ active=false; finish(); });
async function transfer(file?:File) {
  const device=businessClient()?.device;
  if (!device || busy.value) return;
  const current=()=>active && businessClient()?.device===device;
  busy.value=true;
  importing.value=!!file;
  progress.value=undefined;
  phase.value='';
  try {
    if (!file) {
      const archive=await device.archive();
      if (!current()) return;
      if (playerPlatform) {
        const saved=await playerPlatform.save(archive,'archive');
        if (saved && current()) notify('已保存本账号的加密聊天备份。');
        return;
      }
      const link=document.createElement('a');
      link.href=URL.createObjectURL(archive);
      link.download='xyuno-'+new Date().toISOString().slice(0,10)+'.xybackup';
      link.click();
      notify('已开始下载本账号在此浏览器的全部聊天备份。');
      setTimeout(()=>URL.revokeObjectURL(link.href),30000);
      return;
    }
    transferDialog.value?.showModal();
    const result=await device.importArchive(file,current,(added,skipped,main)=>confirm(
      '将新增 '+added+' 个会话，跳过 '+skipped+' 个已有会话，保留本机进度。'+
      (main?'这份备份只能恢复聊天记录，不含独立存档和候选回复。图片仍需原资源可用。':'')+
      '不会导入作品或修改账号资料。确认导入并刷新页面？'),(nextPhase,percent)=>{
        phase.value=nextPhase;
        progress.value=percent;
        if (current() && !transferDialog.value?.open) transferDialog.value?.showModal();
      },askSource);
    transferDialog.value?.close();
    if (!current() || !result) return;
    if (result.count) {
      alert('已新增 '+result.count+' 个会话，跳过 '+result.skipped+' 个已有会话。');
      if (current()) location.reload();
    } else notify('已跳过 '+result.skipped+' 个已有会话，本机进度未改变。');
  } catch(e) {
    if(current())notify(e instanceof Error?e.message:'无法处理本机备份。');
  } finally { transferDialog.value?.close(); importing.value=false; busy.value=false; phase.value=''; progress.value=0; email.value=''; }
}
function select() {
  const file=picker.value?.files?.[0];
  if(!file || !picker.value) return;
  picker.value.value='';
  void transfer(file);
}
</script>
<template>
  <p class="muted small-note">本账号的聊天记录和存档仅保存在{{ playerPlatform ? '此应用' : '此浏览器' }}。退出不会删除记录，已导出的备份请自行保管。{{ deviceBackupRestore }}</p>
  <button class="settings-row" :disabled="busy" @click="transfer()"><span>导出我的数据</span><Download :size="18" /></button>
  <button class="settings-row" :disabled="busy" @click="picker?.click()"><span>导入加密备份</span><Upload :size="18" /></button>
  <input hidden ref="picker" type="file" accept=".xybackup" @change="select">
  <dialog ref="modal" class="glass modal archive-owner" aria-label="验证原账号" @cancel.prevent="finish()">
    <form class="stack" autocomplete="off" @submit.prevent="finish(true)">
      <h2>验证原账号</h2>
      <p>这份备份来自其他账号。验证后将聊天导入当前账号，不会切换登录。</p>
      <label class="field">原账号邮箱<input v-model="email" type="email" required autofocus autocomplete="off"></label>
      <label class="field">原账号密码<input v-model="password" type="password" required autocomplete="off"></label>
      <p v-if="error" role="alert">{{ error }}</p>
      <button class="button primary" type="submit">验证并上传</button>
      <button class="button" type="button" @click="finish()">取消</button>
    </form>
  </dialog>
  <dialog ref="transferDialog" class="archive-transfer" aria-label="导入进度" @cancel.prevent>
    <div class="transfer-phase" role="status">
      <Upload v-if="phase==='正在上传'" :size="21" aria-hidden="true"/>
      <FileCheck2 v-else :size="21" aria-hidden="true"/>
      {{ phase || '正在处理本机聊天备份' }}
    </div>
    <div v-if="progress!=null" class="transfer-value" aria-hidden="true">{{ progress }}<span>%</span></div>
    <progress :value="progress" max="100" :aria-label="phase || '导入进度'"></progress>
    <p v-if="phase==='正在上传'">中断会导致导入失败。</p>
  </dialog>
  <div v-if="busy && !importing" role="status" class="archive-progress">
    <span>正在处理本机聊天备份…</span>
    <progress :value="progress" max="100" :aria-label="phase || '备份进度'"></progress>
  </div>
</template>
<style scoped>
.archive-owner { width: min(390px, calc(100% - 32px)); max-height: 90dvh; overflow: auto; margin: auto; padding: 22px; color: var(--ink); background: var(--surface, Canvas); }
.archive-owner::backdrop { background: rgb(25 20 30 / 40%); }
.archive-owner [role=alert] { color: var(--danger, #b03245); }
.archive-progress { padding: 12px 0; font-size: 14px; }
.archive-transfer {
  width: min(86%, 420px); max-height: 90dvh; margin: auto; padding: 27px min(6vw, 26px);
  border: 0; border-radius: 23px; text-align: center; color: var(--modal-ink);
  background: hsl(var(--hue) calc(var(--saturation) * .42) var(--overlay-lit) / .94);
  backdrop-filter: blur(18px); box-shadow: var(--shadow);
}
:root[data-theme='dark'] .archive-transfer { background: hsl(var(--hue) calc(var(--saturation) * .42) 16% / .94); }
.archive-transfer::backdrop { background: hsl(var(--hue) calc(var(--saturation) * .28) 10% / .42); }
.transfer-phase { display: flex; align-items: center; justify-content: center; gap: 9px; font-size: 19px; }
.transfer-phase svg, .transfer-value { color: var(--modal-accent); }
.transfer-value { margin-top: 14px; font: 500 47px/1.15 Arial, sans-serif; font-variant-numeric: tabular-nums; }
.transfer-value span { margin-left: 3px; font-size: 24px; }
.archive-transfer progress { display: block; width: 100%; height: 9px; margin-top: 16px; accent-color: var(--modal-accent); }
.archive-transfer progress[value] { appearance: none; border: none; border-radius: 9px; overflow: hidden; background: color-mix(in srgb, var(--modal-accent) 18%, transparent); }
.archive-transfer progress::-webkit-progress-bar { background: transparent; }
.archive-transfer progress::-webkit-progress-value { background: var(--modal-accent); border-radius: 9px; }
.archive-transfer progress::-moz-progress-bar { background: var(--modal-accent); border-radius: 9px; }
.archive-transfer p { margin: 16px 0 0; font-size: 14px; color: var(--modal-muted); }
.archive-progress progress { display: block; width: 100%; height: 6px; margin-top: 8px; accent-color: var(--accent); }
</style>
