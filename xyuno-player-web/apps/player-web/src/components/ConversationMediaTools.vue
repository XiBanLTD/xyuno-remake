<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { businessClient, notify, uid } from '../../../../packages/web-shared/src/store';
import Icon from '../../../../packages/web-shared/src/components/Icon.vue';

const props = defineProps<{ conversationId: string; mode: 'image' | 'video' }>();
interface Asset {
  id: string;
  name: string;
  kind: 'image' | 'video';
  url: string;
}
interface Job {
  id: string;
  operation: string;
  prompt: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'unknown';
  url?: string;
  error?: { code: string; message: string };
}
const labels = { queued: '排队中', running: '生成中', succeeded: '已生成', failed: '生成失败', unknown: '结果待确认' };
const operationLabels: Record<string, string> = {
  'image.generate': '生成图片', 'image.edit': '编辑图片',
  'video.fromText': '生成视频', 'video.fromImages': '参考图生视频', 'video.fromVideo': '编辑视频',
};
const base = '/api/v1/conversations/' + encodeURIComponent(props.conversationId) + '/media';
const client = businessClient()!;
const lifetime = new AbortController();
const picker = ref<HTMLInputElement>();
const assets = ref<Asset[]>([]);
const jobs = ref<Job[]>([]);
const selected = ref<string[]>([]);
const prompt = ref('');
const issue = ref('');
const submitting = ref(false);
const uploading = ref(false);
const original = ref<HTMLDialogElement>();
const originalImage = ref<{ url: string; description: string }>();
function viewOriginal(url: string, description: string) {
  originalImage.value = { url, description };
  original.value?.showModal();
}
const selectableAssets = computed(() => assets.value.filter(asset => props.mode === 'video' || asset.kind === 'image'));
const visibleJobs = computed(() => jobs.value.filter(job => job.operation.startsWith(props.mode + '.')));
const operation = computed(() => {
  if (props.mode === 'image') return selected.value.length ? 'image.edit' : 'image.generate';
  if (!selected.value.length) return 'video.fromText';
  return assets.value.some(asset => selected.value.includes(asset.id) && asset.kind === 'video') ? 'video.fromVideo' : 'video.fromImages';
});
function errorMessage(error: unknown) { return error instanceof Error ? error.message : '请求失败，请重试。'; }
function chooseFile() { if (!uploading.value) picker.value?.click(); }

let timer: ReturnType<typeof setTimeout> | undefined;
let refreshSequence = 0;
async function refresh(includeAssets = true) {
  clearTimeout(timer);
  const sequence = ++refreshSequence;
  let poll = false;
  try {
    const signal = lifetime.signal;
    const [library, history] = await Promise.all([
      includeAssets ? client.api.request<{ items: Asset[] }>(base + '/assets', 'GET', undefined, undefined, signal) : undefined,
      client.api.request<{ items: Job[] }>(base + '/jobs', 'GET', undefined, undefined, signal),
    ]);
    if (signal.aborted || sequence !== refreshSequence) return;
    if (library) assets.value = library.items;
    if (history) {
      const newlyCompleted = history.items.some(job => job.status === 'succeeded' && jobs.value.find(old => old.id === job.id)?.status !== 'succeeded');
      const prior = jobs.value;
      jobs.value = history.items.map(job => {
        const previous = prior.find(old => old.id === job.id);
        return !includeAssets && job.status === 'succeeded' && previous?.url ? { ...job, url: previous.url } : job;
      });
      poll = visibleJobs.value.some(job => job.status === 'queued' || job.status === 'running');
      if (newlyCompleted && !includeAssets) {
        const list = await client.api.request<{ items: Asset[] }>(base + '/assets', 'GET', undefined, undefined, signal);
        if (!signal.aborted && sequence === refreshSequence) assets.value = list.items;
      }
    }
  } catch (error) {
    if (!lifetime.signal.aborted && sequence === refreshSequence) {
      issue.value = errorMessage(error);
      poll = visibleJobs.value.some(job => job.status === 'queued' || job.status === 'running');
    }
  } finally {
    if (poll && !lifetime.signal.aborted && sequence === refreshSequence) timer = setTimeout(() => void refresh(false), 5000);
  }
}
onMounted(() => void refresh());
onBeforeUnmount(() => { lifetime.abort(); clearTimeout(timer); });

function selectAsset(asset: Asset) {
  const current = selected.value;
  if (current.includes(asset.id)) { selected.value = current.filter(id => id !== asset.id); return; }
  if (asset.kind === 'video' || operation.value === 'video.fromVideo') { selected.value = [asset.id]; return; }
  const limit = props.mode === 'image' ? 3 : 9;
  if (current.length >= limit) { notify('最多可选 ' + limit + ' 张参考图。'); return; }
  selected.value = [...current, asset.id];
}
let lastUpload: { file: File; key: string } | undefined;
async function upload(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || uploading.value) return;
  const video = /\.mp4$/i.test(file.name) || file.type === 'video/mp4';
  if (props.mode === 'image' && video) { issue.value = '编辑图片需要一张参考图。'; return; }
  const limit = video ? 32 : 5;
  if (file.size > limit * 1024 * 1024) { issue.value = '文件不能超过 ' + limit + ' MB。'; return; }
  const form = new FormData();
  form.append('file', file);
  uploading.value = true;
  issue.value = '';
  if (!lastUpload || lastUpload.file.name !== file.name || lastUpload.file.size !== file.size || lastUpload.file.lastModified !== file.lastModified) {
    lastUpload = { file, key: uid() };
  }
  try {
    const asset = await client.api.request<Asset>(base + '/assets', 'POST', form, lastUpload.key, lifetime.signal);
    if (lifetime.signal.aborted) return;
    lastUpload = undefined;
    assets.value = [asset, ...assets.value.filter(existing => existing.id !== asset.id)];
    if (!selected.value.includes(asset.id)) selectAsset(asset);
    notify('素材已上传。');
    await refresh();
  } catch (error) { if (!lifetime.signal.aborted) issue.value = errorMessage(error); }
  finally { uploading.value = false; }
}
let submission: { fingerprint: string; key: string } | undefined;
async function generate() {
  const description = prompt.value.trim();
  if (!description || submitting.value || uploading.value) return;
  const body = { operation: operation.value, prompt: description, assetIds: selected.value };
  const fingerprint = JSON.stringify(body);
  if (submission?.fingerprint !== fingerprint) submission = { fingerprint, key: uid() };
  submitting.value = true;
  issue.value = '';
  try {
    const job = await client.api.request<Job>(base + '/jobs', 'POST', body, submission.key, lifetime.signal);
    if (lifetime.signal.aborted) return;
    submission = undefined;
    jobs.value = [job, ...jobs.value.filter(item => item.id !== job.id)];
    prompt.value = '';
    notify('生成任务已提交。');
    await refresh();
  } catch (error) { if (!lifetime.signal.aborted) issue.value = errorMessage(error); }
  finally { submitting.value = false; }
}
function manualRefresh() { issue.value = ''; void refresh(); }
function previewError() { issue.value = '素材暂时无法打开，请刷新后重试。'; }
</script>

<template>
  <div class="conversation-media-tools">
    <input ref="picker" type="file" hidden :accept="mode === 'image' ? 'image/png,image/jpeg,image/webp' : 'image/png,image/jpeg,image/webp,video/mp4,.mp4'" @change="upload" />
      <form class="media-compose" @submit.prevent="generate">
        <label class="media-field"><span>{{ mode === 'image' ? '画面描述' : '视频描述' }}</span>
          <textarea v-model="prompt" rows="2" maxlength="12000" :placeholder="mode === 'image' ? '描述画面或想修改的地方' : '描述场景、动作或镜头变化'" required></textarea>
        </label>
        <div class="media-row"><span>参考素材（可选）</span><button type="button" class="media-text-button" :disabled="uploading || submitting" @click="chooseFile"><Icon name="upload" :size="14" />{{ uploading ? '上传中…' : '上传素材' }}</button></div>
        <div v-if="selectableAssets.length" class="media-strip" aria-label="选择参考素材">
          <button v-for="asset in selectableAssets" :key="asset.id" type="button" class="media-tile" :aria-label="asset.name" :aria-pressed="selected.includes(asset.id)" :disabled="submitting" @click="selectAsset(asset)">
            <img v-if="asset.kind === 'image'" :src="asset.url" alt="" loading="lazy" /><Icon v-else name="film" />
            <span>{{ asset.name }}</span><b v-if="selected.includes(asset.id)" aria-hidden="true">{{ selected.indexOf(asset.id) + 1 }}</b>
          </button>
        </div>
        <button type="submit" class="button primary media-submit" :disabled="!prompt.trim() || submitting || uploading"><Icon :name="mode === 'image' ? 'image' : 'film'" :size="15" />{{ submitting ? '提交中…' : operationLabels[operation] }}</button>
      </form>
      <ul v-if="visibleJobs.length" class="media-results" aria-label="生成记录">
        <li v-for="job in visibleJobs" :key="job.id">
          <div class="media-row"><span>{{ operationLabels[job.operation] }}</span><small role="status">{{ labels[job.status] }}</small></div>
          <p>{{ job.prompt }}</p>
          <p v-if="job.error" class="media-error">{{ job.error.message || job.error.code }}</p>
          <figure v-if="job.url" class="media-preview">
            <video v-if="mode === 'video'" :src="job.url" controls playsinline preload="metadata" @error="previewError"></video>
            <button v-else type="button" class="media-original" aria-label="查看原图" @click="viewOriginal(job.url, job.prompt)"><img :src="job.url" :alt="job.prompt" loading="lazy" @error="previewError" /></button>
          </figure>
        </li>
      </ul>
    <div v-if="issue" class="media-row media-error" role="alert"><span>{{ issue }}</span><button type="button" class="media-text-button" @click="manualRefresh"><Icon name="retry" :size="14" />刷新</button></div>
    <dialog ref="original" class="media-lightbox" aria-label="原图" @keydown.esc.stop @close="originalImage = undefined" @click.self="original?.close()">
      <button type="button" class="media-lightbox-close" aria-label="关闭原图" @click="original?.close()"><Icon name="close" /></button>
      <img v-if="originalImage" :src="originalImage.url" :alt="originalImage.description" />
    </dialog>
  </div>
</template>

<style scoped>
.conversation-media-tools { display:grid; gap:10px; overflow-y:auto; overscroll-behavior:contain; max-height:min(52dvh,460px); padding:0 2px 10px; text-align:start; }
.media-compose,.media-field { display:grid; gap:8px; min-width:0; }
.media-compose { align-items:start; }
.media-submit { justify-self:start; }
.media-row,.media-text-button { display:flex; align-items:center; gap:6px; }
.media-row { justify-content:space-between; }
.media-field>span,.media-row,.media-results p { font-size:var(--text-13); }
.media-field textarea { width:100%; min-height:54px; box-sizing:border-box; resize:vertical; background:var(--surface); color:var(--text); border:1px solid var(--line); border-radius:10px; padding:8px 10px; font:inherit; }
.media-text-button { min-height:36px; color:var(--accent); padding:0 4px; }
.media-strip { display:flex; gap:8px; overflow-x:auto; padding:2px; }
.media-tile { position:relative; flex:0 0 64px; display:grid; place-items:center; gap:2px; padding:3px; min-width:0; overflow:hidden; border-radius:8px; background:var(--surface); border:1px solid var(--line); }
.media-tile[aria-pressed=true] { border-color:var(--accent); box-shadow:0 0 0 1px var(--accent); }
.media-tile>img,.media-tile>svg { width:100%; height:38px; object-fit:cover; border-radius:5px; }
.media-tile>svg { padding:7px; box-sizing:border-box; color:var(--muted); }
.media-tile span { width:100%; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; font-size:var(--text-12); }
.media-tile b { position:absolute; top:2px; right:2px; border-radius:50%; min-width:18px; background:var(--surface-solid); color:var(--accent); font-size:var(--text-12); }
.media-results { list-style:none; padding:0; margin:0; }
.media-results li { padding-block:10px; border-top:1px solid var(--line); }
.media-results p { margin:4px 0; overflow-wrap:anywhere; }
.media-results small { color:var(--muted); }
.media-preview { margin:6px 0 0; }
.media-preview img,.media-preview video { display:block; max-width:100%; max-height:240px; margin-inline:auto; object-fit:contain; border-radius:8px; }
.media-error { color:var(--danger,var(--accent)); overflow-wrap:anywhere; }
.media-original { display:block; padding:0; margin-inline:auto; cursor:zoom-in; }
.media-lightbox { margin:auto; padding:0; max-width:96vw; max-height:96dvh; border:0; background:var(--surface-solid); }
.media-lightbox::backdrop { background:rgb(0 0 0 / 78%); }
.media-lightbox img { display:block; max-width:96vw; max-height:94dvh; object-fit:contain; }
.media-lightbox-close { position:absolute; top:6px; right:6px; display:grid; place-items:center; width:40px; height:40px; background:var(--surface-solid); border-radius:50%; color:var(--text); }
</style>
