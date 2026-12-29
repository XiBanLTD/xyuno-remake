<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { SessionWidget } from '../services/conversation-player';
// @ts-expect-error shared runtime module is serialized into the sandbox document.
import { prepareAuthorRealm } from '../../../contracts/runtime/author-api.mjs';

const props = defineProps<{
  widget: SessionWidget;
  scope: string;
  muted?: boolean;
  clip?: string;
}>();
const emit = defineEmits<{
  settled: [];
  message: [packet: Record<string, unknown>];
  error: [code: string];
}>();

const frame = ref<HTMLIFrameElement>();
const srcdoc = ref('');
const loaded = ref(false);
const failed = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
let disposed = false;
let generation = 0;
let settled = false;
let messageWindow: Window | undefined;
const hidden = 'inset(50%)';
const storageKey = computed(() => 'xyuno.session-widget.v1.' + props.scope + '.' + props.widget.kind);

function publicState(value: unknown) {
  if (!value || typeof value !== 'object') return undefined;
  const { expanded, tab, track } = value as { expanded?: unknown; tab?: unknown; track?: unknown };
  if (typeof expanded === 'boolean' && Number.isInteger(tab) && Number(tab) >= 0 && Number(tab) < 64 &&
      Number.isInteger(track) && Number(track) >= 0 && Number(track) < 1024)
    return { expanded, tab, track };
  return undefined;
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
function escapeScript(source: string) {
  return source.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
}
function escapeStyle(source: string) {
  return source.replace(/<\/style/gi, '<\\/style');
}
function serialize(value: unknown) {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, ch => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026', '\u2028': '\\u2028', '\u2029': '\\u2029' }[ch] || ch));
}
function guardScript() {
  return `window.xyunoPrepareAuthor=${prepareAuthorRealm.toString()};`;
}
function buildDocument(overlays: string, runtime: string) {
  const widget = props.widget;
  const init = {
    kind: widget.kind,
    script: widget.script,
    scripts: widget.scripts ? Array.from(widget.scripts) : undefined,
    markup: widget.markup,
    css: widget.css,
    registry: widget.kind === 'registered-overlay' ? savedRegistry() : undefined,
    state: savedState(),
    muted: props.muted === true,
  };
  // The outer frame is an opaque-origin sandbox. Author data remains in the
  // packet and is parsed by the existing runtime instead of being HTML-joined.
  const packet = serialize(init);
  const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https:; font-src https: data:; connect-src 'none'; img-src data: blob: https:; media-src blob: data: https:; form-action 'none'; base-uri 'none'; object-src 'none'; worker-src 'none'";
  const scriptEnd = '<' + '/script>';
  return '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${csp}">` +
    `<style>html,body{margin:0;background:transparent;overflow:hidden}${escapeStyle(widget.css || '')}</style></head><body>` +
    `<script>${guardScript()}window.__xyunoPreviewInit=${packet};${scriptEnd}` +
    `<script>${escapeScript(overlays)}${scriptEnd}` +
    `<script>${escapeScript(runtime)}${scriptEnd}` +
    '</body></html>';
}
function clearDeadline() { if (timer) clearTimeout(timer); timer = undefined; }
function fail(code: string) {
  if (failed.value || disposed) return;
  failed.value = true;
  clearDeadline();
  emit('error', code);
}
function handleMessage(event: MessageEvent) {
  if (disposed || event.source !== frame.value?.contentWindow) return;
  const packet = event.data;
  if (!packet || typeof packet !== 'object' || typeof packet.type !== 'string') return;
  const data = packet as Record<string, unknown>;
  if (data.type === 'mounted') {
    clearDeadline();
    if (!settled) { settled = true; emit('settled'); }
  } else if (data.type === 'error') {
    fail(typeof data.code === 'string' ? data.code : 'OVERLAY_FALLBACK');
    return;
  } else if (data.type === 'state') {
    const state = publicState(data.state);
    if (state) try { sessionStorage.setItem(storageKey.value, JSON.stringify(state)); } catch { /* optional */ }
  } else if (data.type === 'registry' && props.widget.kind === 'registered-overlay') {
    try { sessionStorage.setItem(storageKey.value + '.registry', JSON.stringify(registry(data.items))); } catch { /* optional */ }
  }
  emit('message', data);
}
function send(packet: Record<string, unknown>) {
  if (!disposed) frame.value?.contentWindow?.postMessage(packet, '*');
}
function removeMessageListener() {
  messageWindow?.removeEventListener('message', handleMessage);
  messageWindow = undefined;
}
function addMessageListener() {
  removeMessageListener();
  messageWindow = frame.value?.ownerDocument.defaultView || undefined;
  messageWindow?.addEventListener('message', handleMessage);
}
function dispose() {
  if (disposed) return;
  generation++;
  clearDeadline();
  frame.value?.contentWindow?.postMessage({ type: 'dispose' }, '*');
  disposed = true;
  removeMessageListener();
}
function onLoad() {
  loaded.value = true;
}
async function prepare() {
  const token = ++generation;
  disposed = false;
  failed.value = false;
  loaded.value = false;
  settled = false;
  clearDeadline();
  try {
    const [overlaysModule, runtimeModule] = await Promise.all([
      import('../../../../tools/web/card-widget-overlays.js?raw') as Promise<{ default: string }>,
      import('../../../../tools/web/card-widget-runtime.js?raw') as Promise<{ default: string }>,
    ]);
    if (disposed || token !== generation) return;
    srcdoc.value = buildDocument(overlaysModule.default, runtimeModule.default);
    await nextTick();
    addMessageListener();
    timer = setTimeout(() => fail('CARD_TIMEOUT'), 3000);
  } catch {
    if (!disposed && token === generation) fail('OVERLAY_FALLBACK');
  }
}
watch(() => [props.widget, props.scope] as const, () => {
  dispose();
  srcdoc.value = '';
  prepare();
}, { deep: true });
watch(() => props.muted, value => send({ type: 'mute', muted: value === true }));
onMounted(() => {
  prepare();
});
onBeforeUnmount(() => {
  dispose();
  removeMessageListener();
});
defineExpose({ send, dispose });
</script>
<template>
  <iframe v-if="srcdoc && !failed" ref="frame" data-preview-session-widget :data-session-widget="widget.kind"
    class="session-widget" :title="widget.kind === 'censy-dynamic-island' ? '角色卡悬浮播放器' : '角色卡挂件'"
    :srcdoc="srcdoc" :style="{ clipPath: clip || hidden }" sandbox="allow-scripts"
    allow="autoplay; clipboard-write" referrerpolicy="no-referrer" @load="onLoad" />
</template>
<style scoped>
.session-widget { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; z-index: 9; background: transparent; }
</style>
