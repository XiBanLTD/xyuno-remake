<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { ArrowLeft, ArrowRight, List, X } from '@lucide/vue';
import { app, businessClient, navigate } from '../../../../packages/web-shared/src/store';
import GuideNotice from './GuideNotice.vue';
import {
  chapters as readerChapters, steps as readerSteps, creatorSteps, readGuide, saveGuide,
  loginRevision, noticeStatus, setNotice, type Guide, type Scene, type Progress,
} from '../services/registration-guide';

const { kind } = defineProps<{ kind: Guide }>();
const creator = kind === 'creator';
const chapters = creator ? ['我的创作'] : readerChapters;
const steps = creator ? creatorSteps : readerSteps;
const notice = ref(false);
const replay = ref(false);
const replayButton = ref<HTMLButtonElement>();
watch(replay, (visible, _, onCleanup) => {
  if (!visible) return;
  const dismissOutside = (event: MouseEvent) => {
    if (!replayButton.value?.contains(event.target as Node)) replay.value = false;
  };
  const timeout = window.setTimeout(() => { replay.value = false; }, 3000);
  document.addEventListener('click', dismissOutside, true);
  onCleanup(() => {
    clearTimeout(timeout);
    document.removeEventListener('click', dismissOutside, true);
  });
});

const dialog = ref<HTMLDialogElement>();
const tip = ref<HTMLElement>();
const directory = ref(false);
const index = ref(-1);
const current = computed(() => steps[index.value]);
const chapterSteps = computed(() => steps.filter(s => s.chapter === current.value?.chapter));
const area = ref<HTMLElement | string>('body');
const description = ref('');
const ring = ref({});
const position = ref({});
const ready = ref(false);
let owner = '';
let progress: Progress | undefined;
let target: HTMLElement | undefined;
let timer = 0;
let observer: MutationObserver | undefined;
let resize: ResizeObserver | undefined;
const query = (selector: string) => document.querySelector<HTMLElement>(selector);

function scene(): Scene | undefined {
  if (query('dialog[open]:not(.tour), .modal-scrim, .filter-drawer-scrim, .settings-unsaved-dialog')) return;
  switch (app.route.page) {
    case 'discover': return 'discover';
    case 'myCreation': return 'myCreation';
    case 'cardDetail': return 'detail';
    case 'messages': return 'messages';
    case 'chatRoom':
    case 'reader':
    case 'readerMenu':
      if (query('.conversation-settings-drawer')) return 'settings';
      if (query('.reader-commands')) return 'commands';
      if (query('.composer-tools-sheet')) return 'tools';
      if (query('.conversation-panel:not(.embedded) .composer textarea')) return 'chat';
  }
}
function find(i: number) {
  const selector = steps[i].target;
  const row = selector === '阅读偏好' || selector === '身份面具';
  const nodes = row ? document.querySelectorAll<HTMLElement>('.conversation-settings-drawer .drawer-row')
    : selector.split(', ').flatMap(part => [...document.querySelectorAll<HTMLElement>(part)]);
  return [...nodes].find(el => (!row || el.textContent?.trim() === selector) &&
    el.offsetWidth && el.offsetHeight && getComputedStyle(el).visibility !== 'hidden');
}
function stop() {
  ready.value = false;
  resize?.disconnect();
  dialog.value?.close();
  index.value = -1;
  target = undefined;
  directory.value = false;
}
function dispose() {
  replay.value = false;
  notice.value = false;
  unlisten();
}
function unlisten() {
  clearTimeout(timer);
  timer = 0;
  observer?.disconnect();
  window.removeEventListener('scroll', layout, true);
  window.removeEventListener('resize', layout);
  stop();
}
function pendingOnPage() {
  const page = app.route.page;
  const scenes = ['chatRoom', 'reader', 'readerMenu'].includes(page)
    ? ['chat', 'settings', 'tools', 'commands']
    : [page === 'cardDetail' ? 'detail' : page];
  return progress && !progress.closed && steps.some((s, i) => scenes.includes(s.scene) && !progress?.seen.includes(i));
}
function scan() {
  if (!pendingOnPage()) { unlisten(); return; }
  const active = scene();
  if (current.value && (active !== current.value.scene || !target?.isConnected)) stop();
  if (!progress || progress.closed || !active || current.value) return;
  const i = steps.findIndex((s, n) => s.scene === active && !progress?.seen.includes(n) && !!find(n));
  if (i >= 0) void show(i);
}
watch(() => [app.key, loginRevision.value, app.route.page, app.route.id, app.workspaceStatus, app.ready], () => {
  const account = businessClient()?.account?.account_id || '';
  const entry = app.route.page === (creator ? 'myCreation' : 'discover');
  if (notice.value && entry && account === owner && app.ready && app.workspaceStatus !== 'error') return;
  dispose();
  owner = account;
  if (!owner || !app.ready || ['loading','error'].includes(app.workspaceStatus)) return;
  const status = noticeStatus(owner, kind);
  if (status === 'pending') {
    notice.value = entry;
    return;
  }
  if (!status || status === 'read') listen();
}, { immediate: true, flush: 'post' });
onBeforeUnmount(dispose);

function dismissNotice(confirmed: boolean) {
  notice.value = false;
  setNotice(owner, kind, confirmed ? 'read' : 'dismissed');
  if (!confirmed) return;
  if (!readGuide(owner, kind)) saveGuide(owner, kind, { seen: [] });
  listen();
}
function listen() {
  progress = readGuide(owner, kind);
  if (!pendingOnPage()) return;
  const schedule = () => {
    if (timer) return;
    timer = window.setTimeout(() => { timer = 0; scan(); }, 280);
  };
  observer = new MutationObserver(records => {
    if (records.some(record => !(record.target as Element).closest?.('.conversation-entries'))) schedule();
  });
  observer.observe(document.body, { subtree: true, childList: true });
  window.addEventListener('scroll', layout, true);
  window.addEventListener('resize', layout);
  schedule();
}

function endSection() {
  stop();
  if (!pendingOnPage()) unlisten();
  if (!['myCreation', 'messages', 'discover'].includes(app.route.page)) return;
  replay.value = true;
}
function restart() {
  dispose();
  saveGuide(owner, kind, { seen: [] });
  if (!creator && app.route.page !== 'discover') navigate('discover');
  else listen();
}

async function show(i: number) {
  const el = find(i);
  if (!el) return;
  replay.value = false;
  target = el;
  description.value = el.querySelector('[role="switch"]:disabled')
    ? (el.matches('.pure-chat-row') ? '当前作品未开放纯聊模式。支持的作品可以在这里切换聊天样式。' : '当前会话暂不可开启内心 OS。开启后可以看到角色的心声。')
    : steps[i].text;
  index.value = i;
  directory.value = false;
  area.value = el.closest<HTMLElement>('.conversation-settings-drawer') || 'body';
  const rect = el.getBoundingClientRect();
  if (rect.top < 20 || rect.bottom > innerHeight - 16 || area.value !== 'body')
    el.scrollIntoView({ block: rect.height >= innerHeight * .75 ? 'start' : 'center', behavior: 'instant' });
  await nextTick();
  if (el !== target || !dialog.value || !tip.value) return;
  if (!dialog.value.open) dialog.value.showModal();
  const scene = steps[i].scene;
  if (progress && !progress.started?.includes(scene)) {
    progress.started = [...(progress.started || []), scene];
    saveGuide(owner, kind, progress);
  }
  resize?.disconnect();
  resize = new ResizeObserver(layout);
  resize.observe(el);
  resize.observe(tip.value);
  layout();
  ready.value = true;
  dialog.value.querySelector<HTMLElement>('.tour-next')?.focus({ preventScroll: true });
}
function advance(direction: number) {
  if (!progress || !current.value) return;
  if (direction === 1 && !progress.seen.includes(index.value)) {
    progress.seen.push(index.value);
    saveGuide(owner, kind, progress);
  }
  for (let i = index.value + direction; steps[i]; i += direction) {
    if (steps[i].scene === current.value.scene && find(i)) { void show(i); return; }
  }
  if (direction > 0) endSection();
}
function finish(all: boolean) {
  if (!progress) return;
  if (all) progress.closed = true;
  else steps.forEach((s,i) => {
    if (s.scene === current.value.scene && !progress?.seen.includes(i)) progress?.seen.push(i);
  });
  saveGuide(owner, kind, progress);
  if (all) dispose();
  else endSection();
}

function layout() {
  if (!target || !tip.value || !dialog.value?.open) return;
  const r = target.getBoundingClientRect();
  const w = dialog.value.clientWidth, h = dialog.value.clientHeight;
  const tw = tip.value.offsetWidth, th = tip.value.offsetHeight;
  const clamp = (n:number, max:number) => Math.max(12, Math.min(n, max - 12));
  const x = Math.max(3, r.left - 5);
  let y = Math.max(3, r.top - 5);
  const right = Math.min(w - 3, r.right + 5);
  let bottom = Math.min(h - 3, r.bottom + 5);
  let tx = clamp((x + right - tw) / 2, w - tw);
  let ty = clamp((y + bottom - th) / 2, h - th);
  if (x > tw + 44) tx = x - tw - 24;
  else if (w - right > tw + 44) tx = right + 24;
  else if (y > th + 40 || (bottom > h - th - 40 && y > h - bottom)) {
    y = Math.max(y, th + 28);
    ty = Math.max(12, y - th - 24);
  }
  else {
    bottom = Math.min(bottom, h - th - 40);
    ty = bottom + 24;
  }
  ring.value = { left:x+'px', top:y+'px', width:(right-x)+'px', height:Math.max(0,bottom-y)+'px' };
  position.value = { left:tx+'px', top:ty+'px' };
}
const nearby = (direction:number) => steps.some((s,i) => s.scene === current.value.scene &&
  (i-index.value)*direction > 0 && !!find(i));
</script>

<template>
  <GuideNotice v-if="notice" :kind="kind" @shown="setNotice(owner, kind, 'shown')" @dismiss="dismissNotice" />
  <Teleport v-if="replay" to="body">
    <button ref="replayButton" class="tour-replay" type="button" @click="restart">✦ 再看一遍</button>
  </Teleport>
  <Teleport v-if="current" :to="area">
    <dialog ref="dialog" class="tour" :aria-label="creator ? '创作引导' : '新手引导'" :class="{ready}" :data-guide="kind" :data-step="index+1"
      @cancel.prevent="directory ? directory=false : finish(false)" @keydown.stop>
      <div class="tour-ring" :style="ring" />
      <div v-show="!directory" ref="tip" class="tour-tip" :style="position">
        <div class="tour-heading">
          <button title="引导目录" @click="directory=true"><List :size="16" />{{chapters[current.chapter]}}</button>
          <span>{{chapterSteps.indexOf(current)+1}} / {{chapterSteps.length}}</span>
          <button title="关闭全部引导" aria-label="关闭全部引导" @click="finish(true)"><X :size="17"/></button>
        </div>
        <div class="tour-meter"><i v-for="(_,i) in chapterSteps" :key="i" :class="{filled:i<=chapterSteps.indexOf(current)}" /></div>
        <p :key="index" aria-live="polite">{{description}}</p>
        <div class="tour-actions">
          <button @click="finish(false)">跳过本段</button>
          <button v-if="nearby(-1)" title="上一步" aria-label="上一步" @click="advance(-1)"><ArrowLeft :size="17"/></button>
          <button class="tour-next" @click="advance(1)">{{nearby(1)?'下一步':'知道了'}}<ArrowRight :size="16"/></button>
        </div>
      </div>
      <div v-if="directory" class="tour-tip tour-index">
        <div class="tour-heading"><strong>引导目录</strong><button aria-label="返回引导" title="返回引导" @click="directory=false"><X :size="18"/></button></div>
        <details v-for="(name,n) in chapters" :key="name" :open="current.chapter===n">
          <summary>{{name}} · {{steps.filter(s=>s.chapter===n).length}} 步</summary>
          <template v-for="(s,i) in steps" :key="i">
            <button v-if="s.chapter===n" :disabled="current.scene!==s.scene || !find(i)" @click="show(i)">{{s.text}}</button>
          </template>
        </details>
      </div>
    </dialog>
  </Teleport>
</template>
<style scoped>
.tour-replay {
  position:fixed; left:50%; transform:translateX(-50%); bottom:calc(96px + env(safe-area-inset-bottom, 0px));
  z-index:45; height:40px; padding:0 18px; border:1px solid #ffdc72; border-radius:24px;
  color:#392812; background:#ffdc72; font:500 14px var(--sans); box-shadow:0 4px 20px #24172035; cursor:pointer;
}
dialog.tour[open] {
  --gold:#ffdc72; --paper:#fffaf3; --text:#382e32; --note:#725e62; --rule:#e8deda;
  display:block; position:fixed; inset:0; margin:0; width:100%; height:100%; max-width:none; max-height:none;
  padding:0; border:none; border-radius:0; overflow:hidden; background:transparent!important; box-shadow:none;
  backdrop-filter:none!important; opacity:0; transition:opacity .18s; font:inherit; color:var(--text);
}
dialog.tour[open].ready{opacity:1}
dialog.tour[open]::backdrop{background:transparent!important;backdrop-filter:none!important}
:global([data-theme="dark"] dialog.tour[open]){--paper:#332c30;--text:#fff6ed;--note:#deccc9;--rule:#594f52}
.tour-ring{position:absolute; box-sizing:border-box; border-radius:16px; border:2px solid var(--gold);
 box-shadow:0 0 0 150vmax rgba(17,12,19,.66),0 0 16px #ffc84770 inset;}
.tour-tip{position:absolute; width:min(322px,calc(100% - 24px)); padding:12px 18px 16px; border-radius:22px;
 background:var(--paper); color:var(--text); box-sizing:border-box; box-shadow:0 12px 48px #180f1740;
 max-height:calc(100% - 28px); overflow:auto}
.ready .tour-ring,.ready .tour-tip{transition-property:left,top,width,height;transition-duration:.32s;transition-timing-function:cubic-bezier(.22,.75,.21,1)}
.tour-heading,.tour-actions,.tour button,.tour-meter{display:flex;align-items:center;gap:8px}
.tour button{font:inherit;font-size:14px;min-height:36px;background:transparent;border:0;padding:0;color:inherit;cursor:pointer}
.tour button:focus-visible{outline:2px solid #cc8d16;outline-offset:2px}
.tour-heading{font-size:13px;color:var(--note)}
.tour-heading button:first-child{font-size:15px;font-weight:600;color:var(--text)}
.tour-heading button:last-child{margin-left:auto;min-width:32px;justify-content:center}
.tour-meter{gap:4px;margin:4px 0 12px}
.tour-meter i{flex:1;height:3px;border-radius:3px;background:var(--rule)}
.tour-meter .filled{background:#e1a832}
.tour-tip p{font-size:16px;line-height:1.65;color:inherit;margin:0 0 12px;animation:guide-in .26s ease-out}
.tour-actions{gap:14px}
.tour-actions button:first-child{margin-right:auto;color:var(--note)}
.tour-actions button.tour-next{padding:0 16px;border-radius:100px;background:var(--gold);font-weight:600;color:#392812;min-height:40px}
.tour-index{left:50%;top:50%;transform:translate(-50%,-50%);max-height:80%}
.tour-index summary{cursor:pointer;padding:10px 0;font-size:15px;border-top:1px solid var(--rule)}
.tour-index button:disabled{color:var(--note);cursor:default}
.tour-index details button{padding:6px 0;text-align:left;line-height:1.6}
@keyframes guide-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@media(max-height:480px){
  .tour-tip:not(.tour-index){width:min(460px,calc(100% - 24px));padding:5px 14px 8px;max-height:calc(100% - 96px)}
  .tour-tip p{font-size:14px;line-height:1.4;margin:4px 0}
  .tour-meter{margin:0}
  .tour-actions button.tour-next{min-height:34px}
}
@media(prefers-reduced-motion:reduce){.tour[open],.tour[open] *{transition:none!important;animation:none!important}}
</style>
