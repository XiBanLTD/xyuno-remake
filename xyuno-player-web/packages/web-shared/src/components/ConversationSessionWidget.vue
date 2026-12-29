<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { conversationAppearanceKey } from '../services/conversation-appearance';
import { conversationAudioFocus } from '../services/conversation-audio-focus';
import type { SessionWidget } from '../services/conversation-player';
import PreviewWidgetFrame from './PreviewWidgetFrame.vue';
import { xyunoContextKey } from '../services/xyuno-context';

const props = defineProps<{ widget: SessionWidget; scope: string }>();
const emit = defineEmits<{ settled: [] }>();
const appearance = inject(conversationAppearanceKey, undefined);
const context = inject(xyunoContextKey, undefined);
const preview = computed(() => context?.value.formal === false);
const muted = computed(() => appearance?.value.muted === true);
const anchor = ref<HTMLElement>();
const surface = shallowRef<Element | null>(null);
const frame = ref<HTMLIFrameElement>();
const hidden = 'inset(50%)';
const clip = ref(hidden);
const failed = ref(false);
const revision = ref(0);
const previewFrame = ref<InstanceType<typeof PreviewWidgetFrame>>();
const storageKey = computed(() => 'xyuno.session-widget.v1.' + props.scope + '.' + props.widget.kind);
let port: MessagePort | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
const audio = conversationAudioFocus(() => {
  if (preview.value) previewFrame.value?.send({ type: 'pause' });
  else port?.postMessage({ type: 'pause' });
});

// Hostnames must differ as browser cookies may be shared across ports.
function displayUrl() {
  const raw = import.meta.env.VITE_CARD_WIDGET_ORIGIN;
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.hostname === location.hostname || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return '';
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && location.protocol === 'http:')) return '';
    return new URL('/v1/session-widget', url).href;
  } catch { return ''; }
}
const src = displayUrl();
type WidgetState = { expanded: boolean; tab: number; track: number };
function publicState(value: unknown): WidgetState | undefined {
  if (!value || typeof value !== 'object') return;
  const { expanded, tab, track } = value as WidgetState;
  if (typeof expanded === 'boolean' && Number.isInteger(tab) && tab >= 0 && tab < 64 &&
      Number.isInteger(track) && track >= 0 && track < 1024) return { expanded, tab, track };
}
function savedState() {
  try { return publicState(JSON.parse(sessionStorage.getItem(storageKey.value) || 'null')); }
  catch { return undefined; }
}
type Registration = { id: string; source: string; shadow: boolean; safeArea: boolean };
function registry(value: unknown): Registration[] {
  if (!Array.isArray(value) || value.length > 32) return [];
  let chars = 0;
  const result: Registration[] = [];
  for (const entry of value) {
    if (!entry || typeof entry.id !== 'string' || !entry.id || entry.id.length > 128 ||
      typeof entry.source !== 'string' || (chars += entry.source.length) > 131072) return [];
    result.push({ id: entry.id, source: entry.source, shadow: entry.shadow !== false, safeArea: entry.safeArea !== false });
  }
  return result;
}
function savedRegistry() {
  try { return registry(JSON.parse(sessionStorage.getItem(storageKey.value + '.registry') || '[]')); }
  catch { return []; }
}
function disconnect() {
  clearTimeout(timer);
  if (preview.value) previewFrame.value?.dispose();
  if (port) {
    port.postMessage({ type: 'dispose' });
    port.close();
    port = undefined;
  }
  clip.value = hidden;
}
function unavailable(code: string) {
  disconnect();
  failed.value = true;
  console.warn('[xyuno.overlay]', code);
  emit('settled');
}
function startDeadline() {
  clearTimeout(timer);
  timer = setTimeout(() => unavailable('WIDGET_TIMEOUT'), 3000);
}
function updateClip(rects: unknown) {
  if (!Array.isArray(rects) || rects.length > 32) return;
  const host = frame.value || surface.value;
  if (!host) return;
  const {clientWidth: width, clientHeight: height} = host as HTMLElement;
  const paths: string[] = [];
  for (const r of rects) {
    if (!r || ![r.left, r.top, r.right, r.bottom].every(Number.isFinite)) return;
    const l = Math.max(0, Math.floor(r.left)), t = Math.max(0, Math.floor(r.top));
    const b = Math.min(height, Math.ceil(r.bottom)), e = Math.min(width, Math.ceil(r.right));
    if (e > l && b > t) paths.push(`M${l} ${t}H${e}V${b}H${l}Z`);
  }
  // Disjoint widgets keep the chat between them available for scrolling and taps.
  clip.value = paths.length ? 'path("' + paths.join(' ') + '")' : hidden;
}
function connect() {
  const element = frame.value, target = element?.contentWindow;
  if (!target || !element || !src || failed.value) return;
  disconnect();
  startDeadline();
  const {port1, port2} = new MessageChannel();
  port = port1;
  let initialized = false;
  port1.onmessage = ({data}) => {
    if (port !== port1 || !data || typeof data !== 'object') return;
    if (data.type === 'ready' && !initialized) {
      initialized = true;
      const w = props.widget;
      port1.postMessage({ type: 'init', kind: w.kind, script: w.script, scripts: w.scripts && Array.from(w.scripts),
        markup: w.markup, css: w.css, registry: w.kind === 'registered-overlay' ? savedRegistry() : undefined,
        state: savedState(), muted: appearance?.value.muted === true });
    } else if (initialized) {
      if (data.type === 'rect') {
        updateClip([data]);
      } else if (data.type === 'rects') {
        updateClip(data.rects);
      } else if (data.type === 'registry' && props.widget.kind === 'registered-overlay') {
        try { sessionStorage.setItem(storageKey.value + '.registry', JSON.stringify(registry(data.items))); } catch { /* Storage is optional. */ }
      } else if (data.type === 'mounted') {
        clearTimeout(timer);
        emit('settled');
      } else if (data.type === 'media' && data.playing === true) {
        audio.playing();
      } else if (data.type === 'state') {
        const state = publicState(data.state);
        if (state) {
          try { sessionStorage.setItem(storageKey.value, JSON.stringify(state)); } catch { /* Storage is optional. */ }
        }
      } else if (data.type === 'warning' && ['OVERLAY_UNTRACKED','OVERLAY_FALLBACK'].includes(data.code)) {
        console.warn('[xyuno.overlay]', data.code);
      } else if (data.type === 'error') unavailable(data.code === 'CARD_TIMEOUT' ? 'CARD_TIMEOUT' : 'OVERLAY_FALLBACK');
    }
  };
  target.postMessage({ type: 'xyuno.widget.connect' }, new URL(src).origin, [port2]);
}
function previewMessage(data: Record<string, unknown>) {
  if (data.type === 'rect') updateClip([data]);
  else if (data.type === 'rects') updateClip(data.rects);
  else if (data.type === 'media' && data.playing === true) audio.playing();
  else if (data.type === 'warning' && ['OVERLAY_UNTRACKED', 'OVERLAY_FALLBACK'].includes(String(data.code))) {
    console.warn('[xyuno.overlay]', data.code);
  } else if (data.type === 'error') unavailable(String(data.code || 'OVERLAY_FALLBACK'));
}
function previewError(code: string) { unavailable(code || 'OVERLAY_FALLBACK'); }
function previewSettled() {
  clearTimeout(timer);
  emit('settled');
}
watch(() => appearance?.value.muted, muted => {
  const packet = { type: 'mute', muted: muted === true };
  if (preview.value) previewFrame.value?.send(packet);
  else port?.postMessage(packet);
});
watch(() => props.widget, () => {
  disconnect();
  failed.value = false;
  revision.value++;
  if (preview.value || src) startDeadline();
  else emit('settled');
});
onMounted(() => {
  surface.value = anchor.value?.closest('.conversation-surface') || null;
  if ((preview.value || src) && surface.value) startDeadline();
  else unavailable('OVERLAY_FALLBACK');
});
onBeforeUnmount(() => { disconnect(); audio.dispose(); });
</script>
<template>
  <span ref="anchor" hidden></span>
  <Teleport v-if="surface" :to="surface">
    <PreviewWidgetFrame v-if="preview && !failed" ref="previewFrame" :key="revision"
      :widget="widget" :scope="scope" :muted="muted" :clip="clip"
      @message="previewMessage" @settled="previewSettled" @error="previewError" />
    <iframe v-else-if="src && !failed" ref="frame" :key="revision" :data-session-widget="widget.kind"
      class="session-widget" :title="widget.kind === 'censy-dynamic-island' ? '角色卡悬浮播放器' : '角色卡挂件'" :src="src" :style="{ clipPath: clip }"
      sandbox="allow-scripts allow-same-origin" allow="autoplay; clipboard-write" referrerpolicy="no-referrer" credentialless @load="connect" />
    <small v-else class="session-widget-status" role="status">角色卡挂件暂不可用</small>
  </Teleport>
</template>
<style scoped>
.session-widget { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; z-index: 9; background: transparent; }
.session-widget-status { position: absolute; top: 60px; right: 8px; z-index: 2; pointer-events: none; color: var(--muted); }
</style>
