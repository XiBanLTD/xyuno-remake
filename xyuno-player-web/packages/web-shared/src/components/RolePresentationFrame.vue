<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue';
import { conversationAppearanceKey } from '../services/conversation-appearance';
import { islandPresenceKey, xyunoContextKey } from '../services/xyuno-context';
import { frameAudioScript } from '../services/conversation-frame-audio';
import { conversationAudioFocus } from '../services/conversation-audio-focus';
import { renderPresentation, presentationAssetIds } from '../../../contracts/runtime/role-presentation.mjs';
import { proseAssetIds } from '../../../contracts/runtime/semantic-prose.mjs';
import { app, businessClient, resolvePortrait } from '../store';
import { browserCache } from '../services/browser-cache';
import { defaultArtworkImage } from '../services/default-artwork';
import quickRoleFlipLayout from '../defaults/quick-role/flip-layout.css?raw';
import { resolveAssetUrls, invalidateAssetUrl } from '../services/presentation-assets';
import type { RoleCard, RolePresentation } from '../../../contracts/types';
import messageStyles from '../styles/conversation-messages.css?raw';
import interactionStyles from '../styles/message-interaction.css?raw';
import { mountMessageInteraction, messageInteractionScript, dialogueTexts } from '../services/message-interaction';
import { revealReply, replyRevealScript } from '../services/reply-reveal';
import { mountPresentationPages, presentationPagesScript } from '../services/presentation-pages';
import { messagePalette } from '../services/frame-resources.mjs';
import { setFramePalette } from '../services/conversation-brightness';
import { initialFrameHeight, initialFrameLayoutScript } from '../services/presentation-frame-layout';
import { readableReply, patchReply, liveReplyScript, replyLayout } from '../services/live-reply-frame';
import { observeFrameResources, observeOpeningProgress } from '../services/frame-resources.mjs';
import islandViewport from '../services/island-viewport.js?raw';

const props = withDefaults(defineProps<{
  presentation?: RolePresentation;
  workId?: string;
  variables?: RoleCard['variables'];
  values?: Record<string, unknown>;
  agentPanels?: {before:string; after:string};
  character?: string;
  multiCharacter?: boolean;
  text?: string;
  opening?: boolean;
  showcase?: boolean;
  before?: boolean;
  after?: boolean;
  pureChat?: RoleCard['pureChat'];
  styles?: boolean;
  dark?: boolean;
  title?: string;
  assetOwner?: string;
  coverAssetId?: string;
  avatarAssetId?: string;
  playerAvatarId?: string;
  messageId?: string;
  resolveAsset?: (id: string) => Promise<string>;
  unavailableLabel?: string;
  messageRole?: 'user' | 'assistant';
  innerOs?: boolean;
  innerOsText?: string;
  innerOsOpen?: boolean;
  speech?: boolean | 'all';
  speechIndex?: number;
  speechState?: string;
  interactive?: boolean;
  reveal?: boolean;
  live?: boolean;
  measureReply?: boolean;
  waitForLayout?: boolean;
  reachedSlots?: Set<string>;
  freeFraction?: number;
  persistentPlayer?: boolean;
  floatingIsland?: boolean;
}>(), {
  character: '', text: '', showcase: true, before: true, after: true,
  styles: true, dark: undefined, title: '角色展示',
});
const emit = defineEmits<{ readable: []; resized: [reason?: 'after-toggle' | 'layout']; settled: []; reading: []; activate: []; 'toggle-os': []; speak: [index: number] }>();
let interaction: ReturnType<typeof mountMessageInteraction> | undefined;
const frame = ref<HTMLIFrameElement>();
const conversationAppearance = inject(conversationAppearanceKey, undefined);
const xyunoContext = inject(xyunoContextKey, undefined);
const reportIsland = inject(islandPresenceKey, undefined);
const initiallyMuted = conversationAppearance?.value.muted === true;
function shortHash(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}
// A long opening must not be parsed or have its assets fetched again on every reply.
const framePresentation = computed<RolePresentation | undefined>(() => {
  if (props.opening || !props.presentation?.openingHtml) return props.presentation;
  const { openingHtml, ...rest } = props.presentation;
  return rest;
});
function presentationHeightKey() {
  if (!props.messageId || props.live || typeof window === 'undefined') return '';
  const presentation = framePresentation.value || {};
  return 'xyuno:presentation-height:' + shortHash(JSON.stringify([
    props.messageId,
    presentation.version, presentation.runtime, presentation.before,
    presentation.after, presentation.bodyCode, presentation.openingHtml, presentation.css, presentation.shell,
    props.before, props.after, props.innerOsOpen, props.opening, props.pureChat,
    props.text, props.innerOsText, props.values, props.agentPanels,
    app.data.preferences.fontSize, app.data.preferences.mode,
  ]));
}
function readCachedHeight(key: string) {
  if (!key || typeof window === 'undefined') return undefined;
  try {
    const value = Number(sessionStorage.getItem(key + ':' + window.innerWidth));
    return value >= 32 && value <= 12000 ? value : undefined;
  } catch { return undefined; }
}
function cacheHeight(value: number) {
  const key = heightCacheKey.value;
  if (!key || typeof window === 'undefined' || value < 32 || value > 12000) return;
  try { sessionStorage.setItem(key + ':' + window.innerWidth, String(value)); } catch { /* optional browser cache */ }
}
const heightCacheKey = computed(presentationHeightKey);
const height = ref(readCachedHeight(heightCacheKey.value) ?? 128);
const placeholder = ref<HTMLElement>();
const replyFrame = computed(() => props.messageRole === 'assistant');
const stableReply = props.live === true && props.messageRole === 'assistant' && props.showcase === false;
const measuredReply = ref(0);
const waitForReplyLayout = stableReply && props.waitForLayout === true;
const nearReader = ref(false);
watch([placeholder,replyFrame], ([element,reply], _, cleanup) => {
  if (!element || !reply || nearReader.value) return;
  const Observer = element.ownerDocument.defaultView?.IntersectionObserver;
  if (!Observer) { nearReader.value = true; return; }
  // WebKit can retain a lazy srcdoc's placeholder dimensions after layout.
  // Mount nearby replies eagerly and keep the same document when scrolling away.
  const observer = new Observer(entries => {
    if (entries.some(entry => entry.isIntersecting)) {
      nearReader.value = true;
      observer.disconnect();
    }
  }, {root:element.closest('.conversation-history'),rootMargin:'1400px 0px'});
  observer.observe(element);
  cleanup(() => observer.disconnect());
}, {flush:'post'});
const islandClip = ref('inset(50%)');
const openingCard=computed(()=>props.showcase && !props.messageRole && !props.floatingIsland && !props.persistentPlayer);
const progress=ref({revision:0,pixels:0,complete:false});
const isolated = computed(() => props.presentation?.runtime === 'isolated');
const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), n => n.toString(16).padStart(2, '0')).join('');
const nonce = randomToken();
const channel = randomToken();
function postToFrame(data: Record<string, unknown>) {
  const element = frame.value;
  const owner = element?.ownerDocument.defaultView;
  if (!element?.isConnected || !owner) return;
  const message = { ...data, channel };
  if (owner === window) element.contentWindow?.postMessage(message, '*');
  else {
    // Only the trusted preview provides this sender. Never fall back to top or
    // relax source checks inside an opaque author frame.
    (owner as Window & { __xyunoPostToFrame?: (frame: HTMLIFrameElement, message: Record<string, unknown>) => void })
      .__xyunoPostToFrame?.(element, message);
  }
}
const audioFocus = conversationAudioFocus(() => postToFrame({ type: 'pause-media' }));
const workId = computed(() => props.workId || xyunoContext?.value.workId || `preview-${channel}`);
const islandKey = computed(() => {
  if (!isolated.value || props.showcase === false || !props.presentation?.showcase?.includes('censy-dynamic-island')) return '';
  const account = businessClient()?.account?.account_id;
  return account ? 'xyuno:' + encodeURIComponent(workId.value) + ':' + encodeURIComponent(account) : '';
});
const islandEntries = ref<[string, string][]>([]);
const storageReady = ref(false);
watch(islandKey, async (key, _, cleanup) => {
  let current = true;
  cleanup(() => { current = false; });
  storageReady.value = !key;
  islandEntries.value = [];
  if (!key) return;
  try {
    const serialized = await browserCache.getItem(key);
    if (current && serialized) {
      const entries = JSON.parse(serialized);
      if (Array.isArray(entries) && entries.every(entry =>
        Array.isArray(entry) && entry.length === 2 && entry.every(value => typeof value === 'string')))
        islandEntries.value = entries;
    }
  } catch {
    // Storage can be unavailable in private browsing. The island can still run in memory.
  } finally { if (current) storageReady.value = true; }
}, { immediate: true });
const assetUrls = ref<Record<string, string>>({});
const replyAssetIds = computed(() => props.presentation?.version === 2 ? proseAssetIds(props.text) : []);
const replyUrls = ref<Record<string,string>>({});
const assetIds = computed(() => [...new Set([
  ...presentationAssetIds(framePresentation.value),
  ...(props.opening && isolated.value
    ? presentationAssetIds({ version: 2, runtime: 'isolated', showcase: props.text })
    : stableReply ? [] : replyAssetIds.value),
  props.coverAssetId,
  props.avatarAssetId,
  props.playerAvatarId,
].filter((id): id is string => typeof id === 'string' && !!id))]);
const assetVars = computed(() => ({
  cover: assetUrls.value[props.coverAssetId || ''] || '',
  avatar: assetUrls.value[props.avatarAssetId || ''] || '',
  playerAvatar: assetUrls.value[props.playerAvatarId || ''] || '',
}));
const assetOwner = computed(() => props.assetOwner ?? app.key);
const assetResolver = computed(() => props.resolveAsset ?? resolvePortrait);
if (stableReply) watch([assetOwner,assetResolver,() => replyAssetIds.value.join(',')], async (_,__,cleanup) => {
  let current = true;
  cleanup(() => { current = false; });
  if (!replyAssetIds.value.length) { replyUrls.value = {}; return; }
  const result = await resolveAssetUrls(replyAssetIds.value,assetOwner.value,assetResolver.value);
  if (current) replyUrls.value = result.urls;
}, {immediate:true});
let assetEpoch = 0;
const assetsReady = ref(false);
const assetLookupSettled = ref(false);
const assetFrameKey = ref(0);
let assetReadyTimer: ReturnType<typeof setTimeout> | undefined;
watch([assetOwner, assetResolver, () => assetIds.value.join(',')], async () => {
  const epoch = ++assetEpoch;
  clearTimeout(assetReadyTimer);
  assetUrls.value = {};
  assetsReady.value = !assetIds.value.length;
  assetLookupSettled.value = assetsReady.value;
  if (assetsReady.value) return;
  // Do not let a lazy frame consume an asset-less document while URLs resolve.
  // A slow or failed resolver must still leave the authored card readable.
  assetReadyTimer = setTimeout(() => {
    if (epoch === assetEpoch) assetsReady.value = true;
  }, 3000);
  try {
    const result = await resolveAssetUrls(assetIds.value, assetOwner.value, assetResolver.value);
    if (epoch !== assetEpoch) return;
    assetUrls.value = result.urls;
    // If the timeout already mounted a fallback, replace that frame once when
    // late URLs arrive; do not rely on a loaded lazy frame reloading srcdoc.
    if (assetsReady.value && Object.keys(result.urls).length) assetFrameKey.value++;
  } catch { /* Render the normal card without unavailable images. */ }
  finally {
    if (epoch === assetEpoch) {
      clearTimeout(assetReadyTimer);
      assetsReady.value = true;
      assetLookupSettled.value = true;
    }
  }
}, { immediate: true });
const effectiveDark = computed(() => props.dark === undefined ? app.data.preferences.mode === 'dark' : props.dark);
const colors = computed(() => {
  const p = app.data.preferences;
  const hue = Number.isFinite(p.hue) ? Math.max(0, Math.min(360, p.hue)) : 335;
  const saturation = Number.isFinite(p.saturation) ? Math.max(0, Math.min(100, p.saturation)) : 50;
  const glass = Number.isFinite(p.glass) ? Math.max(0, Math.min(100, p.glass)) : 75;
  const hsl = (s: number, l: number, a = 1) => `hsl(${hue} ${s}% ${l}% / ${a})`;
  return effectiveDark.value ? {
    ink: hsl(18, 89), muted: hsl(13, 67), accent: hsl(saturation * .8, 73),
    soft: hsl(saturation * .3, 25), surface: hsl(12, 18, .45 + glass * .004), line: hsl(16, 70, .13),
  } : {
    ink: hsl(14, 25), muted: hsl(10, 46), accent: hsl(saturation * .64, 43),
    soft: hsl(saturation * .7, 89), surface: `rgb(255 255 255 / ${.45 + glass * .004})`, line: hsl(18, 55, .14),
  };
});
// Pending message snapshots are replaced on each chunk. Equal dialogue
// settings must not navigate the already mounted reply document.
const replyMode = computed<typeof props.pureChat>(previous => {
  const mode = props.pureChat;
  if (mode && previous &&
      mode.enabled === previous.enabled && mode.beforeStatus === previous.beforeStatus &&
      mode.afterStatus === previous.afterStatus && mode.stageEnabled === previous.stageEnabled) return previous;
  return mode;
});
const presentationOptions = computed(() => ({
  islandEntries: islandEntries.value,
  workId: workId.value,
  externalResources: xyunoContext?.value.externalResources === true,
  presentation: framePresentation.value,
  variables: props.variables,
  character: props.character,
  multiCharacter: props.multiCharacter,
  opening: props.opening,
  showcase: props.showcase,
  pureChat: replyMode.value,
  avatarAssetId: props.avatarAssetId,
  // Pure chat changes the reply grammar only. Authored CSS remains available
  // to the state bars and opening showcase so existing cards do not lose
  // their visual language when the mode is toggled on or off.
  styles: props.styles,
  theme: effectiveDark.value ? 'dark' as const : 'light' as const,
  fontSize: app.data.preferences.fontSize,
  colors: colors.value,
  typography: props.presentation?.version === 2 ? 'serif' as const : 'sans' as const,
  assetUrls: assetUrls.value,
  assets: assetVars.value,
  unavailableLabel: props.unavailableLabel,
  nonce,
  channel,
  messageRole: props.messageRole,
}));
const replyFields = computed(() => ({text:props.text, before:props.before, after:props.after,
  values:props.values, agentPanels:props.agentPanels}));
const rendered = computed(() => renderPresentation({...presentationOptions.value,
  ...(stableReply ? {text:'',before:false,after:false} : replyFields.value)}));
const framePermissions = computed(() => `autoplay ${xyunoContext?.value.formal && props.showcase !== false && !props.persistentPlayer ? '*' : "'none'"}; camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write ${rendered.value.inlineIsland ? '*' : "'none'"}`);
let revealed = false;
let finishReveal: (() => void) | undefined;
const frameDocument = computed(() => {
  let document = rendered.value.document;
  if (props.floatingIsland) {
    const css='#censy-dynamic-island{position:fixed!important;transform:none!important;max-width:100%!important;max-height:100%!important;transition-property:width,height,border-radius,background-color!important}html,body{margin:0;background:transparent!important}';
    document=document.replace('</head>',()=>'<style>'+css+'</style><script nonce="'+nonce+'">'+islandViewport.replace('XYUNO_CHANNEL',JSON.stringify(channel))+'<\/script></head>');
  }
  // Include saved copies of the platform template. Other author layouts keep
  // their own geometry; no persisted showcase HTML is rewritten.
  if (props.showcase !== false && props.presentation?.showcase?.includes('id="t3flip"') && props.presentation.showcase.includes('id="t3more"'))
    document = document.replace('</head>', () => `<style data-xyuno-quick-flip-layout>${quickRoleFlipLayout}</style></head>`);
  // The platform's default artwork is drawn in the host, so it has no asset
  // ID to resolve. Supply that same trusted image at render time, without
  // changing saved author code or the HTTPS-only author asset boundary.
  const defaults: string[] = [];
  const preferences = { ...app.data.preferences, mode: effectiveDark.value ? 'dark' : 'light' };
  if (!props.coverAssetId) defaults.push(`--xyuno-cover:url("${defaultArtworkImage(preferences)}")`);
  if (!props.avatarAssetId && !props.coverAssetId) defaults.push(`--xyuno-avatar:url("${defaultArtworkImage(preferences)}")`);
  if (defaults.length) document = document.replace('</head>', () => `<style data-xyuno-default-artwork>main[data-card-root]{${defaults.join(';')}}</style></head>`);
  if (props.messageRole) {
    // A replacement string interprets $&, $' and $` in minified JS/CSS.
    // Callback replacements insert source literally, without splicing the page.
    document = document.replace('</head>', () => `<style>${interactionStyles}</style></head>`);
    if (isolated.value) document = document.replace('</head>', () => messageInteractionScript(nonce, channel, { os: true, enabled: false, open: false, speaker: props.character, speech: stableReply ? undefined : props.speech }, stableReply) + (stableReply ? liveReplyScript(nonce,channel) : '') + '</head>');
  }
  // Apply the same dialogue/narration baseline without changing authored
  // showcase/status code or weakening the iframe sandbox.
  if (props.messageRole)
    document = document.replace(/<style(?: id="xyuno-stylecode")? data-xyuno-author>/, tag => `<style>${messageStyles}</style>${tag}`);
  if (isolated.value)
    document = document.replace('</head>', () => frameAudioScript(nonce, channel, initiallyMuted, xyunoContext?.value.formal === true && props.showcase !== false && !props.persistentPlayer, !!props.persistentPlayer, rendered.value.inlineIsland) + '</head>');
  if (props.persistentPlayer) {
    // The trusted host owns the opener and the viewport, not the exporter.
    // Keep the playlist and its original controls inside this opaque frame.
    document = document.replace('</head>', () => `<style>
      html,body,main.xyuno-card,.xyuno-card>.xyuno-showcase,.xyuno-card .xyuno-player-stage {height:100%!important;min-height:0!important;margin:0!important;padding:0!important}
      .xyuno-card #cen_global_music_wrap {position:absolute!important;inset:0!important;width:100%!important;height:100%!important}
      .xyuno-card #cen_glass_player_panel {position:absolute!important;inset:0!important;width:100%!important;height:100%!important;transform:none!important;opacity:1!important;pointer-events:auto!important;overflow:auto}
      .xyuno-card :is(#cen_music_orb,#cen_panel_close) {display:none!important}
      .xyuno-card #xyuno-media-notice {position:absolute;inset:auto 8px 0;z-index:8;background:var(--xyuno-surface);color:var(--xyuno-ink);margin:0;padding:4px;pointer-events:none}
    </style></head>`);
  } else if (isolated.value)
    document = document.replace('</head>', () => presentationPagesScript(nonce) + '</head>');
  if (!stableReply && isolated.value && props.reveal && !revealed) {
    revealed = true;
    document = document.replace('</head>', () => replyRevealScript(nonce, app.data.preferences.reducedMotion) + '</head>');
  }
  if (openingCard.value)
    document = document.replace('</head>', '<style>:where(.xyuno-showcase:not(:has(*))){white-space:pre-wrap}</style></head>');
  return document;
});
// The same WindowProxy can outlive several srcdoc navigations. A late image,
// font or queued message from the old document must not reveal its successor.
const source = computed<{ html: string; revision: number }>(previous => {
  const revision = (previous?.revision ?? 0) + 1;
  const marker = `<meta name="xyuno-layout-revision" content="${revision}">`;
  const script = isolated.value ? initialFrameLayoutScript(nonce, channel, revision, assetOrigins.value, openingCard.value) : '';
  const pendingStyle = '<style>img[data-xyuno-pending],img[data-opening-placeholder]{background-color:var(--sk-base,#ddd);min-height:1em}img[data-opening-placeholder]:not([width]):not([height]){min-width:1em}</style>';
  return { revision, html: frameDocument.value.replace('</head>', () => marker + pendingStyle + script + '</head>') };
});
const assetOrigins = computed(() => {
  const origins = new Set([location.origin]);
  for (const url of Object.values(assetUrls.value)) {
    try { origins.add(new URL(url, location.href).origin); } catch { /* Unresolved reference. */ }
  }
  return [...origins];
});
function slowResource(info:{host:string;elapsedMs:number;firstScreen:boolean}) {
  console.warn('EXTERNAL_ASSET_SLOW',{...info,messageId:frame.value?.closest('article.message')?.getAttribute('data-message-id') || null});
}
const readyRevision = ref(0);
function acceptLayout(revision: number, measured: number) {
  if (revision !== source.value.revision || !Number.isFinite(measured)) return;
  const next = Math.max(32, Math.min(12000, Math.ceil(measured)));
  height.value = next;
  cacheHeight(next);
  readyRevision.value = revision;
  emit('resized');
}
function syncMute() {
  if (isolated.value && conversationAppearance) postToFrame({ type: 'conversation-mute', muted: !!conversationAppearance.value.muted });
}
const awaitingReplyLayout = computed(() => waitForReplyLayout && measuredReply.value !== source.value.revision);
let scheduledReply = 0;
let renderVersion = 0, firstCurrentProbe = 1, measuredProbe = 0;
let observedRevision = 0, previousText = '', reported = false;
function reportReplyLayout(revision: number, probe: number, layout: ReturnType<typeof replyLayout>) {
  if (revision !== source.value.revision || probe < firstCurrentProbe || probe > renderVersion) return;
  // Free previews do not wait for layout. Apply the final DOM measurement
  // even if the iframe's animation frame for ResizeObserver never runs.
  const finalReply = !props.live && probe === renderVersion;
  if ((waitForReplyLayout || finalReply) && layout.visible && probe >= measuredProbe) {
    measuredProbe = probe;
    acceptLayout(revision, layout.height);
    measuredReply.value = revision;
  }
  if (props.live && layout.body && (!reported || props.measureReply)) {
    reported = true;
    emit('readable');
  }
}
function scheduleReply() {
  if (!stableReply || scheduledReply) return;
  scheduledReply = requestAnimationFrame(() => {
    scheduledReply = 0;
    if (!frame.value) return;
    const fields = replyFields.value;
    const text = props.live ? fields.text.split(/<state\b/i, 1)[0].replace(/<\/?$/, '') : fields.text;
    let html = renderPresentation({...presentationOptions.value,...fields,text,
      assetUrls:{...assetUrls.value,...replyUrls.value},
      showcase:false,messageRole:'assistant'},true);
    if (props.live) {
      const fragment = document.createElement('template');
      fragment.innerHTML = html;
      for (const [side, selector] of [['before','.xyuno-scene-bar'],['after','.xyuno-state-bar']] as const) {
        const bar = fragment.content.querySelector(selector);
        if (!bar) continue;
        const slots = [...bar.querySelectorAll('[data-slot]')];
        if (props.freeFraction === undefined && fields.agentPanels?.[side]) continue;
        if (side === 'before' && waitForReplyLayout && props.freeFraction === undefined) {
          bar.remove();
          continue;
        }
        const freeCount = Math.floor(slots.length * (props.freeFraction ?? 0));
        let reachedCount = freeCount;
        const seen = new Set<string>();
        for (const [i,el] of slots.entries()) {
          const address = [side,el.getAttribute('data-slot'),el.getAttribute('data-slot-index') ?? ''].join(':');
          if (!seen.has(address) && props.reachedSlots?.has(address)) reachedCount = Math.max(reachedCount,i+1);
          seen.add(address);
        }
        const active = slots.slice(0,reachedCount);
        if (!active.length) {
          (bar.closest('.xyuno-after-collapsed') || bar).remove();
          continue;
        }
        // Keep headings and labels leading to a reached slot. Remove entire
        // future branches, including labels that have no binding themselves.
        const keep = new Set<Element>();
        for (const slot of active)
          for (let node: Element | null = slot; node && node !== bar; node = node.parentElement) keep.add(node);
        const prune = (parent: Element) => {
          let ahead = true;
          for (const child of [...parent.childNodes].reverse()) {
            if (child instanceof Element && keep.has(child)) {
              ahead = false;
              if (!child.hasAttribute('data-slot')) prune(child);
            } else if (ahead || (child instanceof Element && child.matches('details,section,[data-slot]')) ||
                (child instanceof Element && child.querySelector('[data-slot]'))) child.remove();
          }
        };
        prune(bar);
      }
      html = fragment.innerHTML;
    }
    const revision = source.value.revision;
    const probe = ++renderVersion;
    if (revision !== observedRevision || !text.startsWith(previousText)) firstCurrentProbe = probe;
    observedRevision = revision;
    previousText = text;
    const before = props.live ? fields.before && !!fields.agentPanels?.before : fields.before;
    if (isolated.value) {
      postToFrame({type:'reply-body',html,probe,before,final:!props.live,speech:props.speech});
      syncSpeech();
    } else {
      const root = mountedDocument?.querySelector<HTMLElement>('[data-card-root]');
      if (!root) return;
      interaction?.dispose();
      interaction = undefined;
      patchReply(root,html);
      reportReplyLayout(revision, probe, replyLayout(root,before,readableReply));
      if (!props.live) bindInteraction(root);
    }
  });
}
if (stableReply) watch([replyFields,presentationOptions,replyUrls,() => props.live,() => props.speech,() => props.reachedSlots,() => props.freeFraction],scheduleReply,{flush:'post'});
onBeforeUnmount(() => cancelAnimationFrame(scheduledReply));
function bindInteraction(root: HTMLElement) {
  interaction = mountMessageInteraction(root, { os: true, enabled: !!props.innerOs, open: !!props.innerOsOpen, speaker: props.character, text: props.innerOsText, speech: props.speech }, () => emit('toggle-os'), props.interactive ? () => emit('activate') : undefined, index => emit('speak', index));
  interaction.speech(props.speechIndex, props.speechState);
}
watch(() => conversationAppearance?.value.muted, syncMute);
let pendingNotification = 0;
let cleanupDocument: (() => void) | undefined;
let mountedDocument: Document | undefined;
function disconnect() {
  interaction?.dispose(); interaction = undefined;
  finishReveal?.();
  finishReveal = undefined;
  cancelAnimationFrame(pendingNotification);
  cleanupDocument?.();
  cleanupDocument = undefined;
  mountedDocument = undefined;
}
// Dispose the static document while its window is still accessible. Once
// the sandbox switches to an opaque origin, the load event is too late.
watch(isolated, () => disconnect(), { flush: 'pre' });
watch(() => app.data.preferences.reducedMotion, reduced => { if (reduced) finishReveal?.(); });
function loaded() {
  if (!isolated.value && mountedDocument && frame.value?.contentDocument === mountedDocument) return;
  disconnect();
  syncMute();
  syncSpeech();
  syncOs(true);
  scheduleReply();
  if (isolated.value) return;
  // Same-origin access is only for host measurement and image renewal. The
  // sandbox and CSP both forbid scripts inside this static document.
  const doc = frame.value?.contentDocument;
  const root = doc?.querySelector<HTMLElement>('[data-card-root]');
  if (!doc || !root) return;
  mountedDocument = doc;
  const disposePages = mountPresentationPages(root);
  if (props.messageRole && !stableReply) bindInteraction(root);
  if (!stableReply && props.reveal && !revealed) {
    revealed = true;
    finishReveal = revealReply(root, app.data.preferences.reducedMotion);
  }
  const owner = assetOwner.value;
  const resolver = assetResolver.value;
  let active = true;
  const retried = new Set<string>();
  const revision = Number(doc.querySelector<HTMLMetaElement>('meta[name="xyuno-layout-revision"]')?.content);
  if (replyFrame.value && revision === source.value.revision && frame.value)
    setFramePalette(frame.value, messagePalette(root));
  const current = () => active && revision === source.value.revision && owner === assetOwner.value && resolver === assetResolver.value && frame.value?.contentDocument === doc;
  let measureReason: 'after-toggle' | undefined;
  const measure = () => {
    cancelAnimationFrame(pendingNotification);
    pendingNotification = requestAnimationFrame(() => {
      if (!current()) return;
      const next = Math.min(12000, Math.max(32, Math.ceil(Math.max(root.getBoundingClientRect().height, root.scrollHeight))));
      const currentReason = measureReason;
      measureReason = undefined;
      if (next !== height.value) {
        height.value = next;
        cacheHeight(next);
        emit('resized', currentReason || 'layout');
      } else if (currentReason) emit('resized', currentReason);
    });
  };
  const requestMeasure = (reason: 'after-toggle' | undefined = undefined) => {
    if (reason === 'after-toggle') measureReason = reason;
    measure();
  };
  const renewImage = async (img: HTMLImageElement) => {
    const assetId = img.getAttribute('data-asset-id') || '';
    if (!current() || !assetIds.value.includes(assetId) || retried.has(assetId)) return;
    retried.add(assetId);
    invalidateAssetUrl(assetId, owner, img.src);
    try {
      const result = await resolveAssetUrls([assetId], owner, resolver);
      if (!current() || !result.urls[assetId] || result.urls[assetId] === img.src) return;
      // Updating the node preserves open details and the reader's position.
      img.src = result.urls[assetId];
    } catch { /* Keep the image's alternative text on a failed renewal. */ }
  };
  const failed = (event: Event) => {
    const target = event.target as HTMLImageElement | null;
    if (target?.tagName === 'IMG') void renewImage(target);
  };
  const observer = new ResizeObserver(measure);
  const reading = (event: Event) => {
    if (event.type === 'pointerdown' && !(event.target as Element)?.closest?.('summary,button,input,textarea,select,a,[role="button"]')) return;
    if (event.type === 'keydown' && !['ArrowUp','PageUp','Home','Enter',' '].includes((event as KeyboardEvent).key)) return;
    emit('reading');
  };
  observer.observe(root);
  doc.addEventListener('wheel', reading, { capture: true, passive: true });
  doc.addEventListener('pointerdown', reading, true);
  doc.addEventListener('touchmove', reading, { capture: true, passive: true });
  doc.addEventListener('keydown', reading, true);
  const contentLoaded = () => {
    measure();
    if (awaitingReplyLayout.value || stableReply && props.live && !reported) scheduleReply();
  };
  doc.addEventListener('load', contentLoaded, true);
  doc.addEventListener('error', failed, true);
  const toggle = (event: Event) => {
    requestMeasure((event.target as Element | null)?.matches('.xyuno-after-collapsed') ? 'after-toggle' : undefined);
  };
  doc.addEventListener('toggle', toggle, true);
  const resources = observeFrameResources(root,assetOrigins.value,slowResource,()=>emit('settled'));
  const stopProgress=openingCard.value ? observeOpeningProgress(root,(pixels,complete)=>{
    if(current())progress.value={revision,pixels,complete};
  }) : undefined;
  void initialFrameHeight(root, resources.ready).then(measured => {
    if (!current() || !frame.value) return;
    acceptLayout(revision,measured);
  });
  for (const img of doc.querySelectorAll<HTMLImageElement>('img[data-asset-id]')) {
    if (img.complete && !img.naturalWidth) void renewImage(img);
  }
  measure();
  cleanupDocument = () => {
    active = false;
    resources.dispose();
    stopProgress?.();
    disposePages();
    observer.disconnect();
    doc.removeEventListener('wheel', reading, true);
    doc.removeEventListener('pointerdown', reading, true);
    doc.removeEventListener('touchmove', reading, true);
    doc.removeEventListener('keydown', reading, true);
    doc.removeEventListener('load', contentLoaded, true);
    doc.removeEventListener('error', failed, true);
    doc.removeEventListener('toggle', toggle, true);
  };
}
const runtimeRetried = new Set<string>();
watch(source, () => reportIsland?.(channel, false), { flush: 'sync' });
onBeforeUnmount(() => reportIsland?.(channel, false));
watch(() => [assetOwner.value, props.presentation], () => runtimeRetried.clear());
async function runtimeMessage(event: MessageEvent) {
  // Check the exact frame window, opaque origin, protocol and instance nonce.
  // No arbitrary action, storage or parent-DOM bridge is exposed.
  if (!isolated.value || event.source !== frame.value?.contentWindow || event.origin !== 'null' || event.data?.channel !== channel) return;
  const data = event.data;
  if (data.type === 'reply-palette' && data.revision === source.value.revision && replyFrame.value && frame.value) {
    setFramePalette(frame.value, data.palette);
    return;
  }
  if (data.type === 'reply-layout' && stableReply && Number.isInteger(data.probe) && data.probe > 0 &&
      typeof data.visible === 'boolean' && typeof data.body === 'boolean' && Number.isFinite(data.height)) {
    reportReplyLayout(data.revision, data.probe, data);
    return;
  }
  if (data.type === 'reply-ready' && stableReply) { scheduleReply(); return; }
  if(openingCard.value && data.type==='opening-progress' && data.revision===source.value.revision && Number.isFinite(data.pixels)){
    progress.value={revision:data.revision,pixels:Math.max(0,Math.min(12000,data.pixels)),complete:data.complete===true};
    return;
  }
  if (props.floatingIsland && data.type==='island-bounds' && Array.isArray(data.bounds) && data.bounds.length===4 &&
      data.bounds.every((n:unknown)=>typeof n==='number'&&Number.isFinite(n)&&n>=0)) {
    islandClip.value='inset('+data.bounds.map((n:number)=>n+'px').join(' ')+')';
    return;
  }
  if (data.type === 'external-settled' && data.revision === source.value.revision) {
    emit('settled');
    return;
  }
  if (data.type === 'external-asset-slow' && data.revision === source.value.revision) {
    const info = data.info;
    if (typeof info?.host === 'string' && info.host.length <= 255 && Number.isFinite(info.elapsedMs))
      slowResource({host:info.host,elapsedMs:info.elapsedMs,firstScreen:info.firstScreen === true});
    return;
  }
  if (data.type === 'island-mounted' && rendered.value.inlineIsland && data.revision === source.value.revision) {
    reportIsland?.(channel, true);
    return;
  }
  if (data.type === 'island-storage') {
    const entries = data.entries;
    if (rendered.value.inlineIsland && islandKey.value && Array.isArray(entries) && entries.length <= 12000 &&
        entries.every(e => Array.isArray(e) && e.length === 2 && e.every(v => typeof v === 'string'))) {
      const serialized = JSON.stringify(entries);
      if (new TextEncoder().encode(serialized).length <= 65536)
        void browserCache.setItem(islandKey.value, serialized).catch(() => {});
    }
    return;
  }
  if (data.type === 'layout-ready') {
    acceptLayout(data.revision, data.height);
  } else if (data.type === 'resize' && data.revision === source.value.revision &&
      (Number.isFinite(data.height) || data.reason === 'after-toggle')) {
    if (Number.isFinite(data.height)) {
      const next = Math.max(32, Math.min(12000, Math.ceil(data.height)));
      if (next !== height.value) height.value = next;
      cacheHeight(next);
    }
    emit('resized', data.reason === 'after-toggle' ? 'after-toggle' : 'layout');
  } else if (data.type === 'media-playing') {
    audioFocus.playing();
  } else if (data.type === 'reading') emit('reading');
  else if (data.type === 'toggle-os' && props.innerOs) emit('toggle-os');
  else if (data.type === 'message-activate' && props.interactive) emit('activate');
  else if (data.type === 'speak-sentence' && props.speech && navigator.userActivation?.isActive && Number.isInteger(data.index) && data.index >= 0 && data.index < dialogueTexts(props.text, props.character, true, true, !!props.pureChat?.enabled && !props.opening, props.multiCharacter, props.speech === 'all').length) emit('speak', data.index);
  else if (data.type === 'asset-error' && typeof data.id === 'string' && (assetIds.value.includes(data.id) || stableReply && replyAssetIds.value.includes(data.id)) && !runtimeRetried.has(data.id)) {
    const owner = assetOwner.value, target = frame.value?.contentWindow, epoch = assetEpoch;
    runtimeRetried.add(data.id);
    invalidateAssetUrl(data.id, owner, assetUrls.value[data.id]);
    const result = await resolveAssetUrls([data.id], owner, assetResolver.value);
    if (epoch === assetEpoch && target === frame.value?.contentWindow && result.urls[data.id]) postToFrame({ type: 'asset-url', id: data.id, url: result.urls[data.id] });
  }
}
let messageWindow: Window | null = null;
function syncSpeech() {
  interaction?.speech(props.speechIndex, props.speechState);
  postToFrame({ type: 'speech-state', index: props.speechIndex ?? -1, state: props.speechState || '' });
}
watch(() => [props.speechIndex, props.speechState], syncSpeech);
// OS state must never rebuild srcdoc: author avatars and scripts own that DOM.
let lastOsText = '', lastOsEnabled = false, lastOsOpen = false;
function syncOs(force = false) {
  const state = { text: props.innerOsText || '', enabled: !!props.innerOs };
  interaction?.update(!!props.innerOsOpen, state);
  if (isolated.value && (force || state.text !== lastOsText || state.enabled !== lastOsEnabled)) {
    postToFrame({ type: 'os-content', ...state });
    lastOsText = state.text;
    lastOsEnabled = state.enabled;
  }
  const open = !!props.innerOsOpen;
  if (force || open !== lastOsOpen) {
    postToFrame({ type: 'os-state', open, expanded: open });
    lastOsOpen = open;
  }
}
watch(() => [props.innerOs, props.innerOsText, props.innerOsOpen], () => syncOs(), { flush: 'post' });
watch(frame, element => {
  readyRevision.value = 0;
  messageWindow?.removeEventListener('message', runtimeMessage);
  // Teleported previews live in their own trusted viewport. The child posts to
  // that window, not to the window in which this Vue module was imported.
  messageWindow = element?.ownerDocument.defaultView ?? null;
  messageWindow?.addEventListener('message', runtimeMessage);
}, { flush: 'post' });
onBeforeUnmount(() => { assetEpoch++; clearTimeout(assetReadyTimer); audioFocus.dispose(); disconnect(); messageWindow?.removeEventListener('message', runtimeMessage); });
// The host can measure the scriptless same-origin document before its load
// event, which can otherwise wait indefinitely for external images.
watch([frame,source], ([element,documentSource], _, cleanup) => {
  if (!element || isolated.value) return;
  let poll = 0;
  const check = () => {
    const doc = element.contentDocument;
    if (doc && doc.readyState !== 'loading' &&
        doc.querySelector<HTMLMetaElement>('meta[name="xyuno-layout-revision"]')?.content === String(documentSource.revision)) loaded();
    else poll = window.setTimeout(check,100);
  };
  check();
  cleanup(() => clearTimeout(poll));
}, {flush:'post'});
</script>

<template>
  <iframe
    v-if="assetsReady && storageReady && (!replyFrame || nearReader || stableReply)"
    :key="assetFrameKey"
    ref="frame"
    class="role-presentation-frame"
    :class="{ 'reply-frame': replyFrame }"
    :data-inline-island="rendered.inlineIsland || undefined"
    :data-opening-card="openingCard || undefined"
    :data-floating-island="floatingIsland || undefined"
    :data-reply-awaiting-layout="awaitingReplyLayout || undefined"
    :inert="awaitingReplyLayout || undefined"
    :data-presentation-ready="waitForReplyLayout ? !awaitingReplyLayout : assetLookupSettled && readyRevision === source.revision"
    :data-opening-pixels="openingCard && progress.revision===source.revision ? progress.pixels : undefined"
    :data-opening-complete="openingCard && progress.revision===source.revision && progress.complete || undefined"
    :title="title"
    :sandbox="isolated ? 'allow-scripts' : 'allow-same-origin'"
    :allow="framePermissions"
    :allowfullscreen="rendered.inlineIsland || undefined"
    referrerpolicy="no-referrer"
    :loading="replyFrame ? 'eager' : 'lazy'"
    :srcdoc="source.html"
    :style="{ height: persistentPlayer || floatingIsland ? '100%' : height + 'px', clipPath:floatingIsland ? islandClip : undefined, colorScheme: effectiveDark ? 'dark' : 'light' }"
    @load="loaded"
  ></iframe>
  <div v-else ref="placeholder" :data-reply-awaiting-layout="awaitingReplyLayout || undefined" data-presentation-ready="false" aria-hidden="true" :style="{ height: persistentPlayer ? '100%' : height + 'px' }"></div>
</template>

<style scoped>
.role-presentation-frame {
  display: block;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  border: 0;
  background: transparent;
  /* Preserve author DOM and script state. Offscreen frames need no painting;
     their explicit measured height keeps the host reading position stable. */
  content-visibility: auto;
}
/* A measured message height is a layout correction. Global reduced-motion
   durations can otherwise transition from the old placeholder size in WebKit. */
.role-presentation-frame.reply-frame { transition-property: none; }
.role-presentation-frame[data-reply-awaiting-layout] { content-visibility: visible; }
.role-presentation-frame[data-inline-island] {
  width: max(100%, min(356px, calc(100vw - 8px)));
  max-width: none;
  margin-inline-start: min(0px, calc((100% - min(356px, 100vw - 8px)) / 2));
}
.role-presentation-frame[data-floating-island] {position:absolute;inset:0;z-index:9;width:100%;max-width:100%;margin:0;content-visibility:visible}
.role-presentation-frame:not([data-opening-card])[data-presentation-ready="false"] {animation:frame-fallback 180ms 4s both}
.role-presentation-frame[data-opening-card][data-presentation-ready="false"] {opacity:0}
@keyframes frame-fallback {from{opacity:0}to{opacity:1}}
</style>
