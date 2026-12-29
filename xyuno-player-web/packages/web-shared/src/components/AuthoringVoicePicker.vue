<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { X, Play, Pause, Volume2 } from '@lucide/vue';
import * as store from '../store';
import { VoiceStream } from '../services/voice-stream';
import { voiceJob } from '../services/voice-jobs';
const props = defineProps<{ current?: string }>();
const dialog = ref<HTMLDialogElement>();
let opener: HTMLElement | null = null;
const emit = defineEmits<{ close: []; select: [id: string, name: string] }>();
const rows = ref<Array<Record<string, any>>>([]), selected = ref(props.current || ''), loading = ref(false), status = ref(''), error = ref(''), previewAvailable = ref(false);
const currentName = computed(() => rows.value.find(row => row.configuration_id === props.current || row.configuration_aliases?.includes(props.current))?.name || (props.current ? '已选音色暂不可用' : '未选择 · 主角声音关闭'));
const selectedRow = computed(() => rows.value.find(row => row.configuration_id === selected.value && row.available));
const cloningEnabled = ref(false), registrationAvailable = ref(false), registrationReason = ref(''), uploading = ref(false), uploadName = ref('');
const unbound = ref<Array<Record<string, any>>>([]);
const previewText = ref('你好，很高兴与你相遇，欢迎试听我的声音。');
const previewInput = ref<HTMLTextAreaElement>();
let lastPreviewText = '';
let previewStream: VoiceStream | undefined;
const observation = new AbortController();
let epoch = 0;
const playing = ref('');
const safeName = (row: Record<string, any>) => [row.name, row.voice].find(value => typeof value === 'string' && value.trim() && !value.includes('cfg_')) || '授权音色';
function stop() { previewStream?.close(); previewStream = undefined; playing.value = ''; }
async function load() {
  const revision = ++epoch; loading.value = true; error.value = '';
  try {
    const client = store.businessClient(); if (!client) throw new Error('请先登录。');
    const result = await client.read('/voices');
    if (revision !== epoch) return;
    // A bound registration and its assigned configuration refer to one choice.
    // Keep the owned record so preview/binding continue to use its registration ID.
    const choices = new Map<string, Record<string, any>>();
    for (const row of result.items) {
      if (!row.configuration_id) continue;
      if (!choices.has(row.configuration_id) || row.owned)
        choices.set(row.configuration_id, { ...row, name: safeName(row) });
    }
    rows.value = [...choices.values()];
    const existing = rows.value.find(row => row.configuration_aliases?.includes(selected.value));
    if (existing) selected.value = existing.configuration_id;
    previewAvailable.value = result.preview_available === true;
    cloningEnabled.value = result.cloning_enabled !== false;
    registrationAvailable.value = result.registration_available === true;
    registrationReason.value = result.registration_reason || '';
    unbound.value = result.items.filter((row: Record<string, any>) => row.owned && row.status === 'completed' && !row.configuration_id);
  } catch (e) { if (revision === epoch) error.value = (e as Error).message; }
  finally { if (revision === epoch) loading.value = false; }
}
async function enableVoice(id: string, revision: number) {
  const client = store.businessClient(); if (!client) throw new Error('请先登录。');
  status.value = '正在启用音色…';
  const job = await client.write('/voices/' + encodeURIComponent(id) + '/binding', 'POST', {});
  if (revision !== epoch) return;
  await voiceJob(job, () => {
    if (revision === epoch) status.value = '音色注册成功，正在同步启用，完成后会自动显示。此过程可能需要几分钟。';
  }, () => {}, { signal: observation.signal, waitUntilTerminal: true });
  if (revision !== epoch) return;
  await load();
  if (revision + 1 !== epoch) return;
  const row = rows.value.find(row => row.id === id && row.available);
  if (row) { selected.value = row.configuration_id; status.value = '音色已就绪，点击“使用该音色”即可。'; }
  else status.value = '音色已启用，请刷新音色列表查看。';
}
async function resumeVoice(id: string) {
  if (uploading.value || loading.value) return;
  const revision = ++epoch; stop(); uploading.value = true; error.value = '';
  try { await enableVoice(id, revision); }
  catch (e) { if (revision === epoch) { status.value = ''; error.value = (e as Error).message; } }
  finally { if (revision === epoch || revision + 1 === epoch) uploading.value = false; }
}
async function upload(event: Event) {
  const input = event.target as HTMLInputElement, file = input.files?.[0]; input.value = '';
  if (!file || uploading.value || loading.value || !registrationAvailable.value) return;
  if (!file.size || file.size > 5 * 1024 * 1024) { error.value = '请选择非空且不超过 5 MB 的音频。'; return; }
  const mime = ({wav:'audio/wav',mp3:'audio/mpeg',m4a:'audio/mp4'} as Record<string,string>)[file.name.split('.').pop()?.toLowerCase() || ''];
  if (!mime) { error.value = '请选择 WAV、MP3 或 M4A 音频。'; return; }
  const revision = ++epoch; stop(); uploading.value = true; error.value = ''; status.value = '正在上传并注册音色…';
  try {
    const bytes = new Uint8Array(await file.arrayBuffer()); let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    if (revision !== epoch) return;
    const client = store.businessClient(); if (!client) throw new Error('请先登录。');
    const job = await client.write('/voices/registrations', 'POST', {
      name: (uploadName.value.trim() || file.name).slice(0, 80), data: btoa(binary), mime,
      model: 'cosyvoice-v3.5-plus',
    });
    if (revision !== epoch) return;
    const registered = await voiceJob(job);
    if (revision !== epoch) return;
    // Binding is a separate durable operation: never repeat enrollment on binding failure.
    unbound.value.push({id: registered.id, name: uploadName.value.trim() || file.name});
    await enableVoice(registered.id, revision);
  } catch (e) { if (revision === epoch) { status.value = ''; error.value = (e as Error).message; } }
  finally { if (revision === epoch || revision + 1 === epoch) uploading.value = false; }
}
async function choose(row: Record<string, any>) {
  if (!row.available || uploading.value) return;
  selected.value = row.configuration_id;
  const text = previewText.value.trim();
  if (playing.value === row.id && text === lastPreviewText) { ++epoch; stop(); status.value = ''; return; }
  if (!text || text.length > 200) { error.value = '请输入 1～200 字符的试听文本。'; previewInput.value?.focus(); return; }
  const revision = ++epoch; stop(); error.value = '';
  if (!previewAvailable.value) { status.value = '当前音色可选择，试听暂不可用。'; return; }
  playing.value = row.id; status.value = '正在准备试听…';
  lastPreviewText = text;
  let generated = false, playbackActive = false;
  const stream = previewStream = new VoiceStream(active => {
    playbackActive = active;
    if (revision !== epoch) return;
    if (active) { playing.value = row.id; status.value = '正在试听'; }
    else if (generated) { playing.value = ''; status.value = ''; }
  });
  try {
    await stream.prepare();
    const job = await stream.start('/voices/tts', { voice_id: row.id, text });
    if (revision !== epoch) return;
    const url = await stream.play(job.id);
    URL.revokeObjectURL(url);
    if (revision !== epoch) return;
    generated = true;
    if (!playbackActive) { playing.value = ''; status.value = ''; }
  } catch (e) { if (revision === epoch) { stop(); status.value = ''; error.value = (e as Error).message; } }
}
watch(() => store.app.key, () => { ++epoch; stop(); emit('close'); });
onMounted(() => { opener = document.activeElement as HTMLElement; dialog.value?.showModal(); void load(); });
onBeforeUnmount(() => { epoch++; observation.abort(); stop(); dialog.value?.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); });
</script>
<template>
  <Teleport to="body"><dialog ref="dialog" class="authoring-voice-dialog glass" aria-labelledby="authoring-voice-title" @cancel.prevent="emit('close')" @click="($event.target === dialog) && emit('close')">
  <section class="authoring-voices">
    <header><h2 id="authoring-voice-title">选择音色</h2><button type="button" class="icon-button" aria-label="关闭音色选择" @click="emit('close')"><X :size="20" /></button></header>
    <div class="glass voice-current"><Volume2 :size="20" /><div><h3>当前音色</h3><p>{{ currentName }}</p></div></div>
    <label class="voice-preview-text">试听文本<textarea ref="previewInput" v-model="previewText" rows="3" maxlength="200" placeholder="写一句角色常说的台词，例如「末班车到了，慢慢走」。" aria-describedby="authoring-voice-preview-hint" /></label>
    <p id="authoring-voice-preview-hint" class="advanced-help">{{ previewText.length }}/200 · 输入文本后，点选下方音色即可试听。</p>
    <h3>音色库（点选即试听）</h3>
    <p><button type="button" class="quiet" :disabled="loading || uploading" @click="stop(); load()">刷新音色</button></p>
    <fieldset v-if="cloningEnabled" :disabled="uploading || loading || !registrationAvailable" class="voice-upload">
      <legend>上传注册新音色</legend>
      <label>音色名称（可选）<input v-model="uploadName" maxlength="80" placeholder="例如「夜班值守员」，留空沿用录音文件名。" /></label>
      <label>上传录音<input type="file" accept=".wav,.mp3,.m4a,audio/wav,audio/mpeg,audio/mp4" @change="upload" /></label>
      <p class="advanced-help">录音至少 10 秒，建议 10～20 秒，并包含超过 5 秒的连续讲话。支持 WAV（16bit PCM）、MP3、M4A，采样率至少 16kHz，不超过 5 MB。上传后自动注册并启用，无需离开当前页面。</p>
    </fieldset>
    <p v-if="cloningEnabled && !loading && !registrationAvailable" class="advanced-help">{{ registrationReason || '暂时无法注册音色。' }}</p>
    <p v-if="uploading" role="status">正在处理，请勿重复上传。关闭窗口不会取消已提交的任务，稍后可刷新查看。</p>
    <div v-for="row in unbound" :key="row.id"><span>{{ row.name }}</span><button type="button" class="button" :disabled="uploading || loading" @click="resumeVoice(row.id)">启用已注册音色</button></div>
    <p v-if="loading" role="status">正在加载音色…</p>
    <p v-if="error" class="advanced-error" role="alert">{{ error }}</p>
    <button v-if="error && !rows.length" type="button" class="button" @click="load">重新加载</button>
    <p v-if="!loading && !error && !rows.length" class="advanced-help">当前账号暂无可用音色。</p>
    <div class="voice-grid">
      <button v-for="row in rows" :key="row.id" class="glass voice-option" type="button" :class="{ selected: selected === row.configuration_id }" :aria-pressed="selected === row.configuration_id" :disabled="!row.available || uploading" @click="choose(row)">
        <Pause v-if="playing === row.id" :size="20" /><Play v-else :size="20" /><strong>{{ row.name }}</strong><small>{{ row.description || (row.available ? '已授权音色' : '当前不可用') }}</small>
      </button>
    </div>
    <p v-if="status" role="status">{{ status }}</p>
    <footer class="glass"><button type="button" class="button quiet" @click="stop(); emit('select', '', '')">关闭主角声音</button><button type="button" class="button primary" :disabled="loading || uploading || !selectedRow" @click="emit('select', selected, selectedRow?.name || '')">使用该音色</button></footer>
  </section></dialog></Teleport>
</template>
<style scoped>
.authoring-voices { display: grid; gap: 3cqi; container-type: inline-size; padding-bottom: 4%; }
.authoring-voice-dialog { width: min(92%, 38em); max-height: 85dvh; overflow: auto; padding: 3.3%; margin: auto; border-radius: 23px; color: var(--ink); }
.authoring-voice-dialog::backdrop { background: color-mix(in srgb, var(--ink) 35%, transparent); backdrop-filter: blur(3px); }
header { justify-content: space-between; }
header .icon-button { flex: none; }
header, .voice-current, footer { display: flex; align-items: center; gap: 3%; }
h2 { font-size: var(--text-15); font-weight: 600; } h3 { font-size: var(--text-13); font-weight: 500; }
.voice-current { padding: 3.3%; border-radius: 23px; }
.voice-current p, small { color: var(--muted); font-size: var(--text-12); }
.voice-preview-text { display: grid; gap: .5em; }
.voice-preview-text textarea { width: 100%; min-width: 0; resize: vertical; }
.voice-upload { display: grid; gap: 0.8em; min-width: 0; border-radius: 14px; }
.voice-upload label { display: grid; gap: 0.4em; }
.voice-upload input, .voice-upload select { max-width: 100%; min-width: 0; }
.voice-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 3cqi; }
.voice-option { display: grid; justify-items: center; gap: 3cqi; padding: 8%; border-radius: 23px; color: var(--ink); cursor: pointer; }
.voice-option strong { font-size: var(--text-13); font-weight: 500; overflow-wrap: anywhere; }
.voice-option.selected { border-color: var(--accent); background: var(--soft); }
footer { position: sticky; bottom: 0; padding: 3.3%; justify-content: flex-end; border-radius: 14px; }
</style>
