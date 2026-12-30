<script setup lang="ts">
import { ref, onBeforeUnmount } from 'vue';
import { FileUp, X, Upload, TriangleAlert, CircleAlert, Check, Minus } from '@lucide/vue';
import { app, businessClient, navigate } from '../../../../packages/web-shared/src/store';
import { requestId } from '../../../../packages/web-shared/src/services/business';
import { operationError } from '../../../../packages/web-shared/src/services/error-feedback';
import { ApiError } from '../../../../packages/web-shared/src/services/api';
import { bindImportedStatus } from '../../../../packages/web-shared/src/services/import-status.mjs';

defineProps<{ home: boolean }>();
const dialog = ref<HTMLDialogElement>(), input = ref<HTMLInputElement>();
const fragments = ref<{id:string;story:number;excerpt:string}[]>([]);
const placements = ref<Record<string,string>>({});
type ImportWarning = {code:string; detail:string; field?:string; before?:string; after?:string};
const regexWarnings = ref<string[]>([]), conversionNotes = ref<ImportWarning[]>([]);
const conversionCodes = new Set(['DIALOGUE_RULE_ADAPTED', 'LUMEOW_SOURCE_DIFFERENCE', 'LUMEOW_UNSUPPORTED']);
const busy = ref(false), slow = ref(false), error = ref('');
const errorDetail = ref('');
const saved = ref<{id:string;fields:[string,boolean][];notes:string[]}>();
function finish() {
  dialog.value?.close();
  if (saved.value) navigate({page:'createProModel',id:saved.value.id});
}
let timer: ReturnType<typeof setTimeout> | undefined;
let previous: File | undefined, key = '';
async function fileBase64(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}
onBeforeUnmount(() => clearTimeout(timer));
function open() {
  saved.value = undefined;
  error.value = '';
  errorDetail.value = '';
  previous = undefined; fragments.value = []; placements.value = {}; regexWarnings.value = []; conversionNotes.value = [];
  dialog.value?.showModal();
}
async function select(files?: FileList | null) {
  if (busy.value || !files?.length) return;
  fragments.value = []; placements.value = {}; regexWarnings.value = []; conversionNotes.value = [];
  await upload(files[0],files.length,true);
}
async function upload(file:File, count = 1, preview = false) {
  errorDetail.value = '';
  if (count !== 1) { error.value = '一次只能导入一个角色卡文件。'; return; }
  const client = businessClient();
  if (!client) return;
  if (!previous || previous.name !== file.name || previous.size !== file.size || previous.lastModified !== file.lastModified)
    key = requestId();
  previous = file;
  busy.value = true; error.value = ''; slow.value = false;
  timer = setTimeout(() => { slow.value = true; },8000);
  // v1 takes the file as base64 inside a JSON body (the connection has no multipart path).
  const data: Record<string,unknown> = {name:file.name, data:await fileBase64(file)};
  try {
    if (preview) {
      const preview = await client.api.request('/api/v1/card/import','POST',{...data,dry_run:true});
      if (client !== businessClient()) return;
      // A card that cannot be saved is explained before anything is created.
      if (preview.report?.validation?.valid === false) {
        error.value = preview.report.validation.code === 'character_card_too_large'
          ? '这张卡的内容超出了单张卡能装下的量，请删减后再导入。' : preview.report.validation.message;
        return;
      }
      const warnings: ImportWarning[] = preview.report?.warnings || [];
      regexWarnings.value = warnings.filter(item => item.code === 'UNSUPPORTED_PANEL_REGEX').map(item => item.detail);
      const notes = new Map<string,ImportWarning>();
      const omittedStories: ImportWarning[] = (preview.report?.dropped || []).filter((w:ImportWarning) => w.code === 'STORY_LIMIT');
      for (const item of [...warnings.filter(w => conversionCodes.has(w.code)), ...omittedStories]) {
        const group = item.code === 'DIALOGUE_RULE_ADAPTED'
          ? JSON.stringify([item.code,item.before,item.after]) : JSON.stringify([item.code,item.field,item.detail]);
        const prior = notes.get(group);
        if (prior && item.field) prior.field = [prior.field,item.field].filter(Boolean).join('、');
        else notes.set(group,{...item});
      }
      conversionNotes.value = [...notes.values()];
      if (preview.needsPlacement && preview.report?.placementOptions?.length) {
        fragments.value = preview.report.placementOptions;
        placements.value = Object.fromEntries(fragments.value.map(block=>[block.id,'body']));
      }
      if (fragments.value.length) return;
    }
    const result = await client.api.request('/api/v1/card/import','POST',data,key);
    if (client !== businessClient()) return;
    const path = '/works/'+encodeURIComponent(result.work_id);
    let row = await client.read(path);
    // Complete a newly imported work through the ordinary revision-checked
    // editor API. Preserve independent assets supplied by the original card.
    const content = row.content;
    const cover = content.imageId || content.artwork?.avatar?.imageId || content.backgroundImageId;
    if (client === businessClient() && row.revision === 0) {
      const status = bindImportedStatus(content);
      const images = cover && (!content.imageId || !content.artwork?.avatar?.imageId || !content.backgroundImageId) ? {
        imageId:cover, backgroundImageId:content.backgroundImageId || cover,
        artwork:{...content.artwork,avatar:content.artwork?.avatar?.imageId ? content.artwork.avatar :
          {imageId:cover,origin:'cover',crop:{x:.5,y:.5,zoom:1}}},
      } : undefined;
      if (status || images) {
        const stories = content.stories?.map((line:Record<string,any>)=>({...line,
          ...(images && !line.backgroundImageId ? {backgroundImageId:images.backgroundImageId}:{}),
          ...(status && line.presentation?.before === content.presentation?.before && line.presentation?.after === content.presentation?.after
            ? {presentation:{...line.presentation,before:status.presentation.before,after:status.presentation.after}}:{}),
        }));
        row = await client.write(path,'PATCH',{revision:row.revision,content:{...content,...images,...status,stories}});
      }
    }
    if (client !== businessClient()) return;
    const role = client.adoptWork(row);
    if (!app.data.roles.some(r=>r.id===role.id)) app.data.roles.push(role);
    const c = row.content;
    const lines = [c,...(c.stories || [])];
    const has = (...keys:string[]) => lines.some(line => keys.some(k => !!line[k]?.length));
    saved.value = {id:role.id,fields:[
      ['作品名／角色名',!!row.name],['来源作者',!!c.sourceAuthor],['作品标签',!!c.tags?.length],
      ['卡图／头像',!!(c.imageId || c.artwork?.avatar?.imageId)],['角色设定',has('identity','personality')],
      ['故事设定／故事走向',has('scenario','plotRules')],['创作者说明',has('authorNote')],
      ['开场白',has('opening')],['主提示词',has('prompt')],['后置指令',has('postHistoryInstruction')],
      ['示例对话／回复文风',has('replyStyle','exampleDialogue')],['世界书',!!c.worldBook?.length],
      ['正则脚本',!!c.regexScripts?.length],['来源格式',!!result.report?.source],
      ['美化代码',lines.some(line=>['css','before','after','bodyCode','showcase'].some(k=>!!line.presentation?.[k]?.trim()))],
    ],notes:[...new Set<string>((result.report?.warnings || []).filter((w:ImportWarning)=>w.code !== 'IMAGE_IMPORTED').map((w:ImportWarning)=>w.detail))]};
  } catch (e) {
    error.value = e instanceof ApiError && e.code === 'character_card_too_large'
      ? '这张卡的内容超出了单张卡能装下的量，请删减后再导入。' : operationError(e);
    if (e instanceof ApiError && e.code === 'PNG_WITHOUT_CARD_DATA') {
      error.value = '这个文件里没有找到角色卡数据。它可能只是一张普通图片，或文件已损坏。请改传原平台导出的 JSON，或带卡数据的 PNG。';
      errorDetail.value = '这个 PNG 只包含图片。请从原平台重新导出带角色卡数据的 PNG，或选择导出的 JSON 或 XML。';
    }
  }
  finally { clearTimeout(timer); busy.value=false; if(input.value) input.value.value=''; }
}
</script>
<template>
  <button type="button" data-guide-import class="studio-create-card glass" :disabled="!app.businessMode" @click="open">
    <span class="tool__head"><span class="tool__icon"><component :is="home ? Upload : FileUp" :size="16" :stroke-width="1.5" aria-hidden="true"/></span><span class="tool__name">导入角色卡</span></span>
    <span class="tool__desc">从其他平台迁移<br v-if="home" /><template v-else>，</template>支持 JSON / PNG / XML</span>
  </button>
  <dialog ref="dialog" :aria-label="saved ? '导入结果' : '导入角色卡'" class="glass modal import-dialog" @cancel.prevent="!busy && finish()">
    <header><h2>{{ saved ? '导入结果' : '导入角色卡' }}</h2><button type="button" class="icon-button" aria-label="关闭" :disabled="busy" @click="finish"><X :size="18"/></button></header>
    <template v-if="saved">
      <p class="import-success" role="status">导入成功</p>
      <ul class="import-fields"><li v-for="[label,ok] in saved.fields" :key="label">
        <component :is="ok ? Check : Minus" :class="{present:ok}" :size="16" :aria-label="ok ? '已导入' : '未导入'" role="img"/>{{ label }}
      </li></ul>
      <details v-if="saved.notes.length"><summary>导入说明</summary><ul><li v-for="note in saved.notes" :key="note">{{ note }}</li></ul></details>
      <button type="button" class="button import-retry" @click="finish">关闭</button>
    </template>
    <template v-else>
    <p class="import-description">支持 JSON、PNG、XML 三种卡片文件。带卡数据的 PNG 最完整——内容和封面一次拿全。</p>
    <!-- A mixed image/document filter can open a gallery-only picker in mobile WebViews. -->
    <input ref="input" hidden type="file" @change="select(input?.files)" />
    <div v-if="busy" class="import-progress" role="status">
      <span class="import-spinner" aria-hidden="true"></span>正在导入角色卡…
      <small v-if="slow">仍在处理，PNG 卡较大时会慢一些</small>
    </div>
    <template v-else-if="error">
      <div class="import-error" role="alert"><CircleAlert :size="16" aria-hidden="true"/><p>{{ error }}</p></div>
      <button type="button" class="button import-retry" @click="input?.click()">重新选择文件</button>
    </template>
    <div v-else-if="fragments.length || regexWarnings.length || conversionNotes.length" class="placement">
      <section v-if="conversionNotes.length" aria-label="导入转换预览">
        <h3>导入转换预览</h3>
        <div v-for="(item,index) in conversionNotes" :key="index" class="import-conversion">
          <p>{{ item.detail }}</p>
          <code v-if="item.field">{{ item.field }}</code>
          <template v-if="item.before && item.after">
            <small>原文</small><code>{{ item.before }}</code>
            <small>导入后</small><code>{{ item.after }}</code>
          </template>
        </div>
      </section>
      <div v-if="regexWarnings.length" role="status">
        <p>以下展示正则将跳过，未匹配的 XML 字段会按名称和值显示。</p>
        <ul><li v-for="(warning,index) in regexWarnings" :key="index">{{ warning }}</li></ul>
      </div>
      <p v-if="fragments.length">这些开场片段应显示在哪里？</p>
      <label v-for="block in fragments" :key="block.id">
        <span>世界线 {{ block.story }} · <code>{{ block.excerpt }}</code></span>
        <select v-model="placements[block.id]">
          <option value="body">保留在正文原位置</option><option value="before">前置状态栏</option>
          <option value="after">后置状态栏</option><option value="showcase">开场卡片</option>
        </select>
      </label>
      <button class="button" type="button" @click="previous && upload(previous)">确认并导入</button>
    </div>
    <button v-else type="button" class="import-drop" @click="input?.click()" @dragover.prevent @drop.prevent="select($event.dataTransfer?.files)">
      <span class="import-upload"><Upload :size="20" aria-hidden="true"/></span>
      <span>选择或拖入 JSON / PNG / XML 文件</span><small>JSON ≤ 5 MB · PNG、XML ≤ 10 MB</small>
    </button>
    <aside class="import-notice"><TriangleAlert :size="16" aria-hidden="true"/><p>只可导入你自己拥有权利的角色卡。用他人设定公开上架是不被允许的；若要把导入作品公开，需要先完成创作者本人认证，认证信息会对所有用户展示。</p></aside>
    <details v-if="errorDetail"><summary>查看详情（1）</summary><p>{{ errorDetail }}</p></details>
    </template>
  </dialog>
</template>
<style scoped>
.glass.import-dialog {width:min(420px,calc(100% - 36px));max-height:calc(100dvh - 32px);overflow:auto;margin:auto;box-sizing:border-box;padding:18px;border:1px solid var(--border);border-radius:23px;color:var(--ink)}
.import-dialog:not([open]) {display:none}
.import-dialog::backdrop {background:rgb(8 6 5 / .62);backdrop-filter:blur(3px)}
.import-dialog header {display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.import-dialog h2 {font-size:var(--text-19);line-height:1.5;margin:0;font-weight:600}
.import-dialog header button {width:32px;height:32px;min-width:32px;min-height:32px;border-radius:9px}
.import-dialog p {margin:0}
.import-dialog .import-success {margin:14px 0;color:var(--import-check);font-weight:600}
.import-dialog {--import-check:#207844}
:root[data-theme='dark'] .import-dialog {--import-check:#64d997}
.import-fields {list-style:none;padding:0;margin:0;display:grid;gap:2px}
.import-fields li {display:flex;align-items:center;gap:12px;min-height:27px;font-size:var(--text-14)}
.import-fields svg {color:var(--muted)}.import-fields .present {color:var(--import-check)}
.import-dialog .import-description {font-size:var(--text-13);line-height:1.75;color:var(--muted);margin:9px 0 15px}
.import-drop {width:100%;padding:26px 14px;display:grid;justify-items:center;gap:7px;border:1px dashed var(--muted);border-radius:15px;color:var(--ink);background:color-mix(in srgb,var(--muted) 5%,transparent);font-size:var(--text-13);line-height:1.5}
.import-upload {display:grid;place-items:center;width:42px;height:42px;border-radius:11px;margin-bottom:7px;background:color-mix(in srgb,var(--muted) 10%,transparent)}
.import-dialog small,.import-dialog details {font-size:var(--text-12);color:var(--muted);line-height:1.7}
.import-notice,.import-error {display:flex;align-items:flex-start;gap:9px;padding:10px 12px;border:1px solid;border-radius:12px;font-size:var(--text-12);line-height:1.75}
.import-notice {margin-top:15px;color:hsl(40 calc(var(--saturation) * 1.84) 28%);background:rgba(223,152,12,.10);border-color:rgba(178,124,28,.35)}
:root[data-theme='dark'] .import-notice {color:hsl(40 calc(var(--saturation) * 1.84) 72%);background:rgba(243,169,22,.16);border-color:rgba(215,162,58,.35)}
.import-notice svg,.import-error svg {flex:none;margin-top:2px}
.import-error {color:var(--modal-danger-text);background:var(--danger-soft);border-color:color-mix(in srgb,currentColor 32%,transparent)}
.placement,.placement label {display:grid;gap:8px}.placement label {min-width:0;font-size:var(--text-13)}.placement code {overflow-wrap:anywhere}.placement select {color:var(--ink);background:var(--surface);padding:8px}
.placement h3 {margin:0;font-size:var(--text-15)}.import-conversion {display:grid;gap:4px;margin-block:8px}.import-conversion code {white-space:pre-wrap;font-size:var(--text-12)}
.import-dialog .button.import-retry {display:flex;justify-content:center;width:100%;max-width:none;margin-top:14px}
.import-progress {display:grid;justify-items:center;gap:8px;padding:30px 0 35px;font-size:var(--text-13)}
.import-spinner {width:30px;height:30px;margin-bottom:8px;border:2px solid var(--border);border-top-color:var(--accent);border-radius:50%;animation:import-spin .9s linear infinite}
.import-dialog details {margin-top:12px}
@keyframes import-spin {to{transform:rotate(1turn)}}
@media(prefers-reduced-motion:reduce){.import-spinner {animation:none}}
</style>
