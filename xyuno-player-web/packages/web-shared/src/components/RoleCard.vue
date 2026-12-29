<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { RoleCard as Role } from '../../../contracts/types';
import { useCoverVisibility } from '../services/cover-visibility';
import { cachedCover, coverKey, invalidateCover, loadCover } from '../services/role-cover';
import { app, resolvePortrait } from '../store';
import { Ellipsis, Flame } from '@lucide/vue';
import PublicationLikeButton from './PublicationLikeButton.vue';
import { artworkStyle } from '../../../contracts/runtime/artwork-crop.mjs';

function trackMenu(event: Event) {
  const menu=event.currentTarget as HTMLDetailsElement;
  if(!menu.open)return;
  const close=(e:Event)=>{
    if(!menu.contains(e.target as Node))menu.open=false;
  };
  document.addEventListener('pointerdown',close,true);
  document.addEventListener('focusin',close,true);
  stopMenu=()=>{
    document.removeEventListener('pointerdown',close,true);
    document.removeEventListener('focusin',close,true);
  };
  menu.addEventListener('toggle',stopMenu,{once:true});
}
let stopMenu: (()=>void)|undefined;
onBeforeUnmount(()=>stopMenu?.());
const props = withDefaults(
  defineProps<{
    role: Role;
    variant?: 'studio' | 'shelf' | 'discover';
    holo?: boolean;
    managedHolo?: boolean;
    preview?: boolean;
    disabled?: boolean;
    still?: boolean;
    status?: string;
    sourceLabel?: string;
    likeCount?: number;
    liked?: boolean;
    heat?: number;
    engagement?: boolean;
    likeDisabled?: boolean;
    aspect?: number;
    featured?: boolean;
  }>(),
  { variant: 'studio', holo: true, status: 'draft', sourceLabel: '', engagement: true, aspect: .75 },
);
const emit = defineEmits<{
  open: [];
  edit: [];
  remove: [];
  like: [cancel?: boolean];
}>();
function openInfo(event: MouseEvent) {
  if (props.preview || props.disabled || props.variant !== 'discover') return;
  // Text overlays share the cover's action; nested controls keep their own.
  if ((event.target as Element).closest('button, a, input, select, textarea, [role="button"]')) return;
  emit('open');
}
const card = ref<HTMLElement>();
const coverReady = useCoverVisibility(card, () => props.variant === 'discover');
const cover = ref<HTMLImageElement>();
const stillCanvas = ref<HTMLCanvasElement>();
const dimensions = ref([0,0]);
const coverStyle = computed(() => artworkStyle(dimensions.value[0], dimensions.value[1], props.aspect, props.role.artwork?.cover));
const motion = window.matchMedia('(prefers-reduced-motion: reduce)'), motionPaused = ref(motion.matches);
const paused = computed(() => props.still || motionPaused.value || app.data.preferences.reducedMotion);
const tiltEnabled = computed(() => app.data.preferences.tilt && !paused.value && !props.preview && props.variant !== 'shelf');
function resetTilt() {
  card.value?.style.removeProperty('--card-tilt-x');
  card.value?.style.removeProperty('--card-tilt-y');
}
function tiltWithPointer(event: PointerEvent) {
  if (!tiltEnabled.value || event.pointerType !== 'mouse' || !card.value) return;
  const { left, top, width, height } = card.value.getBoundingClientRect();
  const x = clamp((event.clientX - left) / width * 2 - 1);
  const y = clamp((event.clientY - top) / height * 2 - 1);
  card.value.style.setProperty('--card-tilt-x', (-y * 3).toFixed(2) + 'deg');
  card.value.style.setProperty('--card-tilt-y', (x * 3).toFixed(2) + 'deg');
}
watch(tiltEnabled, enabled => { if (!enabled) resetTilt(); });
const motionChanged = () => { motionPaused.value = motion.matches; void nextTick(freezeFrame); };
motion.addEventListener('change', motionChanged);
onBeforeUnmount(() => motion.removeEventListener('change', motionChanged));
function freezeFrame() {
  const image = cover.value, canvas = stillCanvas.value;
  if (image?.naturalWidth) dimensions.value = [image.naturalWidth,image.naturalHeight];
  if (!paused.value || !image?.naturalWidth || !canvas) return;
  const scale = Math.min(1, 1024 / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = image.naturalWidth * scale; canvas.height = image.naturalHeight * scale;
  canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
}
const resolvedCover = ref('');
watch(() => [paused.value, resolvedCover.value, cover.value], () => void nextTick(freezeFrame));
const coverFailed = ref(false);
// URL and readable tone are applied together after preload. If OSS prevents
// canvas reads, use the dark treatment; empty covers follow the platform theme.
const tone = ref<'dark' | 'light'>('dark');
const hasCover = computed(() => Boolean(resolvedCover.value) && !coverFailed.value);
const statusText = computed(() =>
  props.status === 'pending'
    ? '审核中'
    : props.status === 'approved'
      ? '已发布'
      : props.status === 'rejected'
        ? '未通过'
        : props.status === 'withdrawn' ? '已下架' : props.status === 'local' ? '本地' : '草稿',
);
let orientation: ((event: DeviceOrientationEvent) => void) | undefined;
let pointer: ((event: PointerEvent) => void) | undefined;
let gesture: ((event: PointerEvent) => void) | undefined;
let orientationPermissionRequested = false;
let orientationPermission: 'granted' | 'denied' | undefined;
let animation = 0;
let last: { beta: number; gamma: number } | undefined;
let baseBeta: number | undefined;
let speed = 0;
let hx = 0;
let hy = 0;
let flash = 0;
let coverRevision = 0;
let mounted = false;
let active = true;
let coverRequest: Promise<void> | undefined;
let coverRetried = false;
let identity = '';
let owner = '';
let cacheKey = '';

function resolveCover() {
  if (!coverReady.value || !active || (!props.role.imageId && !props.role.cover) || coverRequest) return;
  const revision = coverRevision;
  const requestOwner = app.key;
  const imageId = props.role.imageId;
  const source = props.role.cover || '';
  const key = cacheKey;
  const isCurrent = () => active && revision === coverRevision && requestOwner === app.key;
  const request = (async () => {
    while (isCurrent()) {
      try {
        const value = await loadCover(key, () => imageId ? resolvePortrait(imageId) : Promise.resolve(source));
        if (!isCurrent()) return;
        resolvedCover.value = value.url;
        tone.value = value.tone;
        coverFailed.value = false;
        return;
      } catch {
        // Retain the displayed image while renewing its signature. At most one
        // retry; a persistent failure can resume on re-entry/online/foreground.
        if (!isCurrent() || coverRetried || !imageId) return;
        coverRetried = true;
      }
    }
  })();
  coverRequest = request;
  void request.finally(() => {
    if (coverRequest === request) coverRequest = undefined;
  });
}

function resetCover() {
  const nextIdentity = props.role.imageId || props.role.cover || '';
  const changed = owner !== app.key || identity !== nextIdentity;
  if (!changed && cacheKey) { resolveCover(); return; }
  coverRevision++;
  coverRequest = undefined;
  coverRetried = false;
  coverFailed.value = false;
  owner = app.key;
  identity = nextIdentity;
  cacheKey = coverKey(owner, props.role.imageId || '', props.role.cover || '');
  const cached = cachedCover(cacheKey);
  resolvedCover.value = cached?.url || '';
  tone.value = cached?.tone || 'dark';
  resolveCover();
}

function onCoverError(event: Event) {
  if (!active || event.currentTarget !== cover.value) return;
  invalidateCover(cacheKey, resolvedCover.value);
  coverFailed.value = true;
  // The initial resolution may still replace the failed cached URL.
  if (coverRequest || coverRetried) return;
  coverRetried = true;
  resolveCover();
}

function resumeCover() {
  if (document.visibilityState === 'hidden') return;
  coverRetried = false;
  resolveCover();
}

watch(
  () => [coverReady.value, app.key, props.role.id, props.role.cover, props.role.imageId] as const,
  resetCover,
  { immediate: true, flush: 'sync' },
);
watch(hasCover, (value) => {
  if (!mounted) return;
  clearHolo();
  if (value) setupHolo();
});
watch([() => props.holo, () => props.managedHolo], () => {
  if (!mounted) return;
  clearHolo();
  if (props.holo) setupHolo();
});
const reducedMotion = () =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const clamp = (value: number, min = -1, max = 1) =>
  Math.min(max, Math.max(min, value));
function flush() {
  const node = card.value;
  if (!node) return;
  const nextFlash = Math.min(1, speed / 5);
  if (Math.abs(nextFlash - flash) >= 0.006 || nextFlash === 0) {
    flash = nextFlash;
    node.style.setProperty('--flash', flash.toFixed(3));
    node.style.setProperty('--hx', hx.toFixed(1));
    node.style.setProperty('--hy', hy.toFixed(1));
  }
}
function decay() {
  speed *= 0.9;
  if (speed < 0.02) {
    speed = 0;
    animation = 0;
    flush();
    return;
  }
  flush();
  animation = requestAnimationFrame(decay);
}
function trigger(beta: number, gamma: number, delta: number) {
  speed = speed * 0.72 + Math.min(30, delta) * 0.28;
  hx = clamp(gamma / 30) * 60;
  hy = clamp((beta - (baseBeta ?? beta)) / 25) * 60;
  if (!animation) animation = requestAnimationFrame(decay);
  flush();
}
function onOrientation(event: DeviceOrientationEvent) {
  if (event.beta == null || event.gamma == null) return;
  if (!last) {
    baseBeta = event.beta;
    last = { beta: event.beta, gamma: event.gamma };
    return;
  }
  const delta = Math.abs(event.beta - last.beta) + Math.abs(event.gamma - last.gamma);
  last = { beta: event.beta, gamma: event.gamma };
  trigger(event.beta, event.gamma, delta);
}
function onPointer(event: PointerEvent) {
  const node = card.value;
  if (!node) return;
  const rect = node.getBoundingClientRect();
  const x = ((event.clientX - rect.left) / rect.width - 0.5) * 2;
  const y = ((event.clientY - rect.top) / rect.height - 0.5) * 2;
  hx = clamp(x) * 60;
  hy = clamp(y) * 60;
  trigger(y * 25, x * 30, Math.abs(x) * 3 + Math.abs(y) * 3);
}
function clearHolo() {
  if (orientation) window.removeEventListener('deviceorientation', orientation);
  if (pointer && card.value) card.value.removeEventListener('pointermove', pointer);
  if (gesture && card.value) card.value.removeEventListener('pointerdown', gesture);
  orientation = undefined;
  pointer = undefined;
  gesture = undefined;
  if (animation) cancelAnimationFrame(animation);
  animation = 0;
  speed = 0;
  flush();
}
function setupHolo() {
  if (props.managedHolo || !props.holo || !hasCover.value || reducedMotion()) return;
  orientation = onOrientation;
  const orientationApi = window.DeviceOrientationEvent as typeof DeviceOrientationEvent & {
    requestPermission?: () => Promise<'granted' | 'denied'>;
  };
  if (typeof orientationApi?.requestPermission === 'function' && orientationPermission !== 'granted') {
    gesture = () => {
      if (orientationPermissionRequested) return;
      orientationPermissionRequested = true;
      void orientationApi.requestPermission!().then((permission) => {
        orientationPermission = permission;
        if (permission === 'granted' && orientation && active)
          window.addEventListener('deviceorientation', orientation, { passive: true });
      }).catch(() => undefined);
    };
    card.value?.addEventListener('pointerdown', gesture, { passive: true, once: true });
  } else {
    window.addEventListener('deviceorientation', orientation, { passive: true });
  }
  pointer = onPointer;
  card.value?.addEventListener('pointermove', pointer, { passive: true });
}
onMounted(() => {
  mounted = true;
  document.addEventListener('visibilitychange', resumeCover);
  window.addEventListener('online', resumeCover);
  setupHolo();
});
onBeforeUnmount(() => {
  active = false;
  coverRevision++;
  document.removeEventListener('visibilitychange', resumeCover);
  window.removeEventListener('online', resumeCover);
  clearHolo();
});
</script>

<template>
  <article
    ref="card"
    :data-tilt="tiltEnabled || undefined"
    @pointermove="tiltWithPointer"
    @pointerleave="resetTilt"
    class="role-card studio-work-card"
    :class="`role-card--${variant}`"
    :style="{ aspectRatio: String(aspect) }"
    :data-tone="hasCover ? tone : 'none'"
    :data-status="status"
    :data-holo="holo && hasCover ? 'on' : 'off'"
  >
    <component :is="preview ? 'div' : 'button'" class="role-card__cover studio-work-image" :type="preview ? undefined : 'button'" :disabled="!preview && disabled" :aria-label="preview ? undefined : '打开' + (role.name || '未命名角色')" @click="!preview && !disabled && emit('open')">
      <img
        v-if="hasCover"
        ref="cover"
        :src="resolvedCover"
        :class="{ 'role-card__paused': paused }"
        :style="coverStyle"
        :alt="role.name"
        width="2"
        height="3"
        loading="lazy"
        @load="freezeFrame"
        @error="onCoverError"
      />
      <canvas v-if="hasCover && paused" ref="stillCanvas" :style="coverStyle" class="role-card__still" :aria-label="role.name + '封面静帧'" role="img" />
      <span v-if="!hasCover">{{ (role.name || '').slice(0, 1) || '未' }}</span>
    </component>
    <span v-if="!preview && (variant==='discover' || status!=='draft') && (role.stories?.length || role.storyCount || 0)>1" class="role-story-count">{{ role.stories?.length || role.storyCount }} 个故事</span>
    <div v-if="hasCover && holo && role.artwork?.holo !== false" class="holo" :class="{ 'holo--preview': preview }" aria-hidden="true">
      <div class="holo__foil"></div>
      <div class="holo__sheen"></div>
    </div>
    <span v-if="!preview && status"
      class="studio-publication chip"
      :class="{ 'studio-publication--rejected': status === 'rejected' }"
      aria-label="作品状态"
    >{{ statusText }}</span>
    <span v-if="variant === 'discover' && !status && sourceLabel" class="role-card__source">{{ sourceLabel }}</span>
    <span v-if="engagement && (variant === 'discover' || heat != null)" class="role-card__heat" :aria-label="heat == null ? '热度待同步' : '热度 ' + heat" :title="heat == null ? '服务尚未返回热度数据' : '热度'"><Flame :size="18" aria-hidden="true" />{{ heat == null ? '—' : heat >= 10000 ? (heat / 10000).toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + '万' : heat.toLocaleString('zh-CN') }}</span>
    <details v-if="variant==='studio' && status==='approved' && $slots.actions" class="work-options"
      @click.stop @keydown.esc="($event.currentTarget as HTMLDetailsElement).open=false"
      @toggle="trackMenu">
      <summary :aria-label="'作品操作 '+role.name" title="作品操作"><Ellipsis :size="16"/>管理</summary>
      <div class="work-menu"><slot name="actions" /></div>
    </details>
    <div class="card-info" @click="openInfo">
      <slot name="portrait" />
      <div class="role-card__title-row">
        <h2 :class="{ 'role-card__title--featured': featured ?? role.featured }">{{ role.name || '未命名角色' }}</h2>
        <span v-if="featured ?? role.featured" class="role-card__featured-mark" aria-label="加精作品" title="加精作品">精</span>
      </div>
      <p class="card-desc">{{ role.subtitle || role.introduction || '还没有写下简介' }}</p>
      <div v-if="variant === 'discover' || role.tags?.length || sourceLabel" class="role-card__foot">
        <div class="role-card__tags">
          <span v-if="sourceLabel && variant !== 'discover'" class="chip role-card__tag">{{ sourceLabel }}</span>
          <span v-for="tag in role.tags?.slice(0, 2)" :key="tag" class="chip role-card__tag">{{ tag }}</span>
        </div>
        <PublicationLikeButton
          v-if="variant === 'discover' && engagement"
          class="role-card__like"
          :liked="liked"
          :disabled="disabled || likeDisabled"
          :count="likeCount || 0"
          @like="cancel => emit('like', cancel)"
        />
      </div>
      <div v-if="$slots.actions && !(variant==='studio' && status==='approved')" class="role-card__actions">
        <slot name="actions" />
      </div>
    </div>
  </article>
</template>

<style scoped>
.role-card.role-card { aspect-ratio: 3 / 4; }
.role-card__cover { overflow: hidden; }
.role-story-count { position:absolute; right:12px; bottom:12px; pointer-events:none; border-radius:999px; padding:3px 8px; color:var(--ink); background:var(--paper); font-size:var(--text-12); }
.role-card__cover img, .role-card__cover canvas { transform: none !important; }
.role-card__source, .role-card__heat { position: absolute; top: 3%; z-index: 3; display: inline-flex; align-items: center; gap: .25em; max-width: 48%; font-size: var(--text-12); line-height: 1.5; color: var(--card-info-fg); pointer-events: none; }
.role-card__source { padding: .3em .55em; border: 1px solid var(--border); border-radius: 11px; background: hsl(var(--hue) calc(var(--saturation) * .42) 99% / calc(.46 + .54 * var(--glass-k))); backdrop-filter: blur(var(--glass-blur)); -webkit-backdrop-filter: blur(var(--glass-blur)); }
.role-card[data-tone='dark'] .role-card__source { background: rgb(0 0 0 / calc(.46 + .54 * var(--glass-k))); border-color: rgba(255,255,255,.18); }
.role-card__source { left: 3%; max-width: 43%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; display: block; }
.role-card__heat { right: 5.5%; white-space: nowrap; font-size: var(--text-12); padding: .3em 0; text-shadow: 0 1px 6px #0006; }
.role-card__heat svg { width: 1.3em; height: 1.3em; }
.role-card--discover .role-card__like { font-size: var(--text-12); font-weight: 400; line-height: 1.3; }
.role-card--discover .role-card__like :deep(svg) { width: 14px; height: 14px; }
.role-card__foot { display: flex; align-items: center; gap: 8px; min-width: 0; }
.role-card--discover .role-card__foot { position: relative; padding-right: 42px; }
.role-card--discover .role-card__like { margin-left: auto; min-height: 44px; font-family: var(--font-num); }
.role-card--discover .role-card__like { position: absolute; right: 0; bottom: 0; margin: 0; }
.role-card--discover .role-card__like[aria-pressed='true'] { color: var(--card-info-fg); }
.role-card--discover .role-card__tags { min-width: 0; min-height: 2em; align-items: center; align-content: center; flex: 1 1 auto; flex-wrap: nowrap; overflow: hidden; }
.role-card--discover .role-card__tag { min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--text-12); padding-inline: .4em; }
.role-card--discover .card-info { height: auto; min-height: 42%; padding-bottom: 3.3%; padding-top: 8%; }
.role-card--discover .card-info > * { cursor: pointer; }
.role-card--discover .card-desc { display: block; line-clamp: 2; white-space: normal; height: 3.2em; min-height: 3.2em; max-height: 3.2em; flex-shrink: 0; overflow-wrap: anywhere; }
.role-card[data-tone='light'] {
  --like-accent: hsl(var(--hue) calc(var(--saturation) * 1.06) 30%);
  --card-info-fg: hsl(var(--hue) calc(var(--saturation) * .28) 22%);
  --card-info-muted: hsl(var(--hue) calc(var(--saturation) * .20) 28%);
  --card-info-gradient: linear-gradient(to top, rgba(255,255,255,.90) 0%, rgba(255,255,255,.82) 22%, rgba(255,255,255,.58) 45%, rgba(255,255,255,.16) 70%, rgba(255,255,255,0) 100%);
}
.role-card {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  border-radius: 23px;
  aspect-ratio: 3 / 4;
  min-width: 0;
  background: var(--surface);
  --card-info-fg: var(--ink);
  --card-info-muted: var(--muted);
  --card-info-gradient: linear-gradient(
    to top,
    color-mix(in srgb, var(--paper) 94%, transparent) 0%,
    color-mix(in srgb, var(--paper) 82%, transparent) 22%,
    color-mix(in srgb, var(--paper) 48%, transparent) 45%,
    color-mix(in srgb, var(--paper) 14%, transparent) 70%,
    transparent 100%
  );
}
.role-card[data-tone='dark'] {
  --like-accent: hsl(var(--hue) calc(var(--saturation) * 1.06) 78%);
  --card-info-fg: #fff;
  --card-info-muted: rgba(255, 255, 255, .92);
  --card-info-gradient: linear-gradient(
    to top,
    rgb(0 0 0 / .88) 0%, rgb(0 0 0 / .80) 22%,
    rgb(0 0 0 / .58) 45%, rgb(0 0 0 / .16) 70%, transparent 100%
  );
}
.role-card.role-card .role-card__cover {
  position: absolute;
  inset: 0;
  z-index: 0;
  width: 100%;
  height: 100%;
  aspect-ratio: auto;
  padding: 0;
  display: grid;
  place-items: center;
  overflow: hidden;
  background: color-mix(in srgb, currentColor 6%, transparent);
  color: var(--accent);
  font-size: var(--text-22);
  touch-action: manipulation;
}
.role-card__cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform var(--dur-slow) var(--ease-emphasis);
}
.role-card__cover:hover img { transform: scale(1.035); }
.role-card__cover img.role-card__paused { visibility: hidden; }
.role-card__still { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.holo {
  position: absolute;
  inset: -20%;
  z-index: 1;
  pointer-events: none;
  opacity: var(--flash, 0);
  transition: opacity var(--dur-normal) var(--ease-out);
}
.role-card[data-holo='off'] .holo { opacity: 0; }
.holo--preview { animation: preview-glint .9s ease-out; }
@keyframes preview-glint { 0%, 100% { opacity: 0; } 40% { opacity: .45; } }
@media (prefers-reduced-motion: reduce) { .holo--preview { animation: none; } }
.holo__foil {
  position: absolute;
  inset: -30%;
  background: linear-gradient(108deg,
    transparent 0%, transparent 41%,
    rgba(255, 233, 176, .28) 45%,
    rgba(255, 250, 240, .92) 50%,
    rgba(255, 233, 176, .28) 55%,
    transparent 59%, transparent 100%);
  filter: blur(6px) saturate(1.1);
  mix-blend-mode: overlay;
  transform: translate3d(calc(var(--hx, 0) * 2px), calc(var(--hy, 0) * 2px), 0);
  will-change: transform;
}
.holo__sheen {
  position: absolute;
  inset: 0;
  background: radial-gradient(circle at 50% 50%,
    rgba(255, 248, 226, .42) 0%,
    rgba(255, 226, 160, .10) 16%, transparent 32%);
  mix-blend-mode: screen;
  transform: translate3d(calc(var(--hx, 0) * 1.8px), calc(var(--hy, 0) * 1.8px), 0);
  will-change: transform;
}
.role-card[data-tone='light'] .holo__foil { mix-blend-mode: soft-light; }
.studio-publication {
  position: absolute;
  z-index: 4;
  top: 10px;
  left: 10px;
  pointer-events: none;
  font-size: var(--text-12);
  font-weight: 400;
  color: var(--ink);
  background: var(--surface-solid);
  border: 1px solid var(--line);
  backdrop-filter: blur(8px);
}
.studio-publication--rejected {
  background: var(--danger);
  border-color: var(--danger);
  color: white;
}
.role-card[data-status='approved'] .studio-publication { background: var(--btn); color: white; }
.role-card[data-status='pending'] .studio-publication { background: var(--soft); color: var(--ink); }
.card-info {
  position: absolute;
  z-index: 2;
  inset-inline: 0;
  bottom: 0;
  min-height: 34%;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  gap: 5px;
  padding: 0 12px 10px;
  pointer-events: none;
  color: var(--card-info-fg);
  background: var(--card-info-gradient);
}
.role-card--studio .card-info { padding-right: 56px; }
.role-card--studio[data-status="approved"] .card-info{padding-right:12px}
.work-options{position:absolute;z-index:5;top:8px;right:8px;color:var(--ink);pointer-events:auto}
.work-options summary{display:flex;align-items:center;gap:3px;cursor:pointer;padding:0 9px;height:34px;font-size:12px;list-style:none;border:1px solid var(--line);background:var(--paper);border-radius:18px}
.work-options summary::-webkit-details-marker{display:none}
.work-menu{position:absolute;right:0;top:36px;display:grid;width:118px;border:1px solid var(--line);border-radius:14px;padding:4px;background:var(--paper);box-shadow:0 4px 16px #0003}
.work-menu :deep(.button){display:flex;justify-content:flex-start;gap:8px;min-height:36px;width:100%;border:0;padding:6px 12px;box-shadow:none;background:none;color:var(--ink)}
.work-menu :deep(.button:hover){background:var(--soft)}
.work-menu :deep(.button.danger){color:var(--danger-text)}
.card-info > * { pointer-events: auto; }
.role-card__title-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.role-card__title-row h2 {
  min-width: 0;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-12);
  font-weight: 600;
  line-height: 1.5;
}
.role-card__title-row h2.role-card__title--featured {
  font-family: XinFeatured, var(--serif);
  font-weight: 700;
}
.role-card__featured-mark {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 1.65em;
  height: 1.65em;
  font-size: var(--text-12);
  font-weight: 700;
  line-height: 1;
}
.card-desc {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--card-info-muted);
  font-size: var(--text-12);
  line-height: 1.6;
}
.role-card__tags { display: flex; gap: 5px; overflow: hidden; }
.role-card__tag {
  flex: none;
  height: 2em;
  padding-inline: .76em;
  font-size: var(--text-12);
  font-weight: 400;
  color: inherit;
  position: relative;
  isolation: isolate;
  background: transparent;
}
/* A separate alpha layer works without color-mix and leaves label text opaque. */
.role-card__tag::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  background: currentColor;
  opacity: .12;
  pointer-events: none;
}
.role-card__actions { display: flex; gap: 6px; flex-wrap: wrap; }
.role-card__actions :deep(.button) { pointer-events: auto; }
.role-card--studio .role-card__actions {
  position: absolute;
  right: 10px;
  bottom: 10px;
  z-index: 3;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 18px;
}
.role-card--studio .role-card__actions :deep(.button) {
  min-width: 44px;
  min-height: 0;
  height: 26px;
  padding-inline: 9px;
  border-radius: 999px;
  white-space: nowrap;
  font-size: var(--text-12);
  background: hsl(var(--hue) calc(var(--saturation) * .12) var(--overlay-lit) / .92);
  color: var(--ink);
  box-shadow: none;
}
.role-card--studio .role-card__actions :deep(.button.danger) { color: var(--danger-text); }
.role-card--studio .role-card__actions :deep(.button::after) { inset: -9px 0; }
.role-card--studio .role-card__actions :deep(.studio-delete-confirm) {
  position: absolute;
  right: 0;
  bottom: calc(100% + 8px);
  width: 170px;
  z-index: 4;
  color: var(--ink);
}
.role-card__like {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: 0;
  padding: 0;
  color: inherit;
  background: transparent;
  font-size: var(--text-13);
}
.role-card__like small { font-size: var(--text-12); }
@media (prefers-reduced-motion: reduce) {
  .holo { display: none; }
  .role-card__cover img { transition: none; }
}
@media (max-width: 700px) {
  /* Compact the discovery overlay on phones; the global chip minimum is
     intended for standalone controls and makes card tags too heavy. */
  .role-card--discover :is(.role-card__title-row h2, .card-desc) { font-size: var(--text-12); }
  .role-card--discover :is(.role-card__source, .role-card__heat, .role-card__tag, .role-card__like) { font-size: var(--text-12); }
  .role-card--discover .role-card__source { padding: .18em .46em; border-radius: var(--r-s); }
  .role-card--discover .role-card__heat { padding-block: .18em; }
  .role-card--discover .role-card__heat svg { width: 1.1em; height: 1.1em; }
  .role-card--discover .card-info { min-height: 40%; padding: 0 9px 8px; gap: 3px; }
  .role-card--discover .role-card__title-row h2 { line-height: 1.35; }
  .role-card--discover .card-desc { line-height: 1.45; height: 2.9em; min-height: 2.9em; max-height: 2.9em; }
  .role-card--discover .role-card__tag { min-height: 0; height: 1.65em; padding: 0 .42em; border-radius: var(--r-s); line-height: 1.25; }
  .role-card--discover .role-card__like { min-height: 30px; }
  .role-card--discover .role-card__like :deep(svg) { width: 12px; height: 12px; }
}
@media (hover: hover) and (prefers-reduced-motion: no-preference) {
  .role-card[data-tilt='true']:hover {
    transform: perspective(950px) rotateX(var(--card-tilt-x, 0deg)) rotateY(var(--card-tilt-y, 0deg));
  }
}
</style>
