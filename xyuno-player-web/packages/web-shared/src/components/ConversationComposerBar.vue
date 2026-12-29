<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import Icon from './Icon.vue';
import Prose from './Prose.vue';
import { encodeChatImages } from '../../../contracts/runtime/chat-images.mjs';
import { CHAT_INPUT_LIMIT } from '../../../contracts/runtime/context-policy.mjs';
import HoldHint from './HoldHint.vue';
import { Lightbulb } from '@lucide/vue';
import { useXyunoAnchors } from '../services/xyuno-context';
import { useHoldRecording } from '../services/hold-recording';
const anchor = useXyunoAnchors();
const props = withDefaults(
  defineProps<{
    modelValue: string;
    quickInput?: boolean;
    quick?: boolean;
    toolsOpen?: boolean;
    inspirationOpen?: boolean;
    active?: boolean;
    polishing?: boolean;
    embedded?: boolean;
    busy?: boolean;
    pending?: boolean;
    connecting?: boolean;
    readonly?: boolean;
    contextId?: string;
    voiceInput?: boolean;
    transcribing?: boolean;
    imageIds?: string[];
    uploadingImages?: boolean;
  }>(),
  { quickInput: true },
);
const emit = defineEmits<{
  'update:modelValue': [value: string];
  send: [];
  enter: [event: KeyboardEvent];
  quick: [];
  tools: [];
  inspire: [];
  polish: [];
  stop: [];
  truncated: [count: number];
  recorded: [audio: Uint8Array];
  feedback: [message: string];
  removeImage: [id: string];
}>();
const draft = computed({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value),
});
const composerInput = ref<HTMLTextAreaElement>(),
  inspirationButton = ref<HTMLButtonElement>();
const composing = ref(false);
const canSend = computed(() => (!!props.modelValue.trim() || !!props.imageIds?.length) && !props.uploadingImages && !props.connecting && !props.busy && !props.pending && !props.readonly);
const canRecord = computed(() => !!props.voiceInput && !props.imageIds?.length && !props.uploadingImages && !props.connecting && !props.busy && !props.pending && !props.readonly && !props.polishing && !props.active && !props.transcribing && !composing.value);
const holdRecording = useHoldRecording(canRecord, data => emit('recorded', data), message => emit('feedback', message));
const voiceLabel = computed(() => props.transcribing ? '正在识别语音…' : holdRecording.label.value);
const helpId = useId();
const assistMode = ref<'inspire'|'polish'>('inspire'), helpOpen = ref(false);
const assistLabel = computed(() => props.polishing ? '润色中' : assistMode.value === 'inspire' ? '灵感回复' : 'AI 润色');
let helpTimer: ReturnType<typeof setTimeout> | undefined, suppressClick = false;
function longPress() { suppressClick = false; helpTimer = setTimeout(() => { helpOpen.value = true; suppressClick = true; }, 500); }
function release() { clearTimeout(helpTimer); helpOpen.value = false; }
function assist() {
  if (suppressClick) { suppressClick = false; return; }
  if (props.busy || props.pending || props.polishing || props.readonly) return;
  helpOpen.value = false;
  if (assistMode.value === 'inspire') { assistMode.value = 'polish'; emit('inspire'); }
  else if (props.modelValue.trim()) emit('polish');
  else if (props.inspirationOpen) emit('inspire');
  else helpOpen.value = true;
}
watch(() => props.contextId, () => { assistMode.value = 'inspire'; helpOpen.value = false; release(); holdRecording.cancel(); });
watch(() => props.inspirationOpen, (open) => { assistMode.value = open ? 'polish' : 'inspire'; });
watch(() => props.polishing, (value) => { if (!value && !props.inspirationOpen) resetAssist(); });
onBeforeUnmount(release);
let compositionEnded = 0;
let shiftedEnter = false;
function compositionEnd() { composing.value = false; compositionEnded = Date.now(); }
function keydown(event: KeyboardEvent) {
  if (holdRecording.label.value) {
    event.preventDefault();
    if (event.key === 'Escape') holdRecording.cancel();
    return;
  }
  shiftedEnter = event.key === 'Enter' && event.shiftKey;
  if (event.isComposing || composing.value || event.keyCode === 229 || Date.now() - compositionEnded < 80) return;
  emit('enter', event);
}
function beforeInput(event: Event) {
  const input = event as InputEvent;
  if (!['insertLineBreak', 'insertParagraph'].includes(input.inputType) || shiftedEnter || input.isComposing || composing.value || Date.now() - compositionEnded < 80) return;
  event.preventDefault();
  sendIfReady();
}
function paste(event: ClipboardEvent) {
  const input = composerInput.value, raw = event.clipboardData?.getData('text/plain');
  if (!input || !raw) return;
  const text = raw.replace(/\r\n?/g, '\n');
  const space = CHAT_INPUT_LIMIT - input.value.length + input.selectionEnd - input.selectionStart;
  if (text.length <= space) return;
  event.preventDefault();
  const part = text.slice(0, Math.max(0, space)).replace(/[\uD800-\uDBFF]$/, '');
  input.setRangeText(part, input.selectionStart, input.selectionEnd, 'end');
  draft.value = input.value;
  emit('truncated', text.length - part.length);
}
function sendIfReady() {
  if (!voiceLabel.value && !composing.value && Date.now() - compositionEnded >= 80 && canSend.value) emit('send');
}
function doubleSend() {
  if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  sendIfReady();
}
function hoverHint() {
  if (matchMedia('(hover: hover)').matches) helpOpen.value = true;
}
function resizeInput() {
  const input = composerInput.value;
  if (!input) return;
  input.style.height = 'auto';
  input.style.height = `${Math.min(120, Math.max(44, input.scrollHeight + 2))}px`;
}
watch(() => props.modelValue, () => void nextTick(resizeInput));
let observer: ResizeObserver | undefined, previousWidth = 0;
onMounted(() => {
  resizeInput();
  observer = new ResizeObserver(([entry]) => {
    if (entry && previousWidth !== entry.contentRect.width) {
      previousWidth = entry.contentRect.width;
      resizeInput();
    }
  });
  if (composerInput.value) observer.observe(composerInput.value);
});
onBeforeUnmount(() => observer?.disconnect());
function resetAssist() { assistMode.value = 'inspire'; helpOpen.value = false; }
defineExpose({ composerInput, inspirationButton, resetAssist });
</script>
<template>
  <form v-validate
    class="composer glass conversation-composer"
    @submit.prevent="sendIfReady"
  >
    <div v-if="$slots['composer-leading']" class="composer-leading">
      <slot name="composer-leading" />
    </div>
    <button
      v-if="quickInput"
      type="button"
      class="icon-button composer-emoji"
      aria-label="表情"
      :aria-expanded="quick"
      :disabled="readonly"
      @click="emit('quick')"
    >
      <Icon name="smile" :size="20" />
    </button>
    <div class="composer-input-wrap" :class="{ 'has-voice-status': !!voiceLabel }">
    <div v-if="imageIds?.length || uploadingImages" class="composer-attachments" role="group" aria-label="待发送图片">
      <div v-for="(id, index) in imageIds" :key="id" class="composer-attachment">
        <Prose :text="encodeChatImages('', [id])" semantic />
        <button type="button" :aria-label="`移除第 ${index + 1} 张图片`" :disabled="busy || pending || readonly" @click="emit('removeImage', id)"><Icon name="close" :size="14" /></button>
      </div>
      <small v-if="uploadingImages" role="status">图片上传中…</small>
    </div>
    <textarea
      ref="composerInput"
      v-bind="anchor('input')"
      v-model="draft"
      rows="1"
      aria-label="消息输入"
      :placeholder="voiceInput ? '打字或长按说话' : '说点什么…'"
      :class="{ 'hold-to-record': voiceInput }"
      :disabled="(busy && !polishing) || pending || readonly"
      :maxlength="CHAT_INPUT_LIMIT"
      enterkeyhint="send"
      @compositionstart="composing = true"
      @compositionend="compositionEnd"
      @keydown="keydown"
      @keyup="shiftedEnter = false"
      @beforeinput="beforeInput"
      @paste="paste"
      @dblclick="doubleSend"
      @pointerdown="holdRecording.down"
      @pointermove="holdRecording.move"
      @pointerup="holdRecording.up"
      @pointercancel="holdRecording.interrupted"
      @lostpointercapture="holdRecording.interrupted"
      @contextmenu="holdRecording.contextMenu"
    />
    <span v-if="voiceLabel" class="voice-input-status" role="status">{{ voiceLabel }}</span>
    <small v-else-if="draft.length > 720" class="input-count" :class="{ full: draft.length >= CHAT_INPUT_LIMIT }">{{ draft.length }} / {{ CHAT_INPUT_LIMIT }}{{ draft.length >= CHAT_INPUT_LIMIT ? ' · 已到 800 字上限' : '' }}</small>
    <button ref="inspirationButton" type="button" class="composer-polish" :aria-label="assistLabel" :aria-describedby="helpOpen ? helpId : undefined" :aria-expanded="inspirationOpen" :aria-busy="polishing" :aria-disabled="busy || pending || polishing || readonly" @pointerdown="longPress" @pointerup="release" @pointercancel="release" @pointerleave="release" @keydown.f1.prevent="helpOpen = !helpOpen" @mouseenter="hoverHint" @mouseleave="release" @blur="release" @contextmenu.prevent @click="assist"><Lightbulb v-if="assistMode === 'inspire' && !polishing" :size="18" aria-hidden="true" /><span v-else>{{ polishing ? '…' : 'AI' }}</span></button>
    <HoldHint v-if="helpOpen" :id="helpId" :anchor="inspirationButton" :text="assistLabel" @close="helpOpen = false" />
    </div>
    <button v-bind="anchor('tools')" type="button" class="icon-button composer-tools" aria-label="快捷工具栏" :aria-expanded="toolsOpen" :disabled="readonly" @click="emit('tools')">
      <Icon name="plus" :size="20" />
    </button>
    <button v-if="!active" v-bind="anchor('send')" type="submit" class="send-action" :aria-label="connecting ? '连接中…' : '发送消息'" :disabled="!canSend"><span v-if="connecting">连接中…</span><Icon v-else name="send" :size="17" /></button>
    <button
      v-if="active"
      type="button"
      class="send-action"
      aria-label="停止生成"
      @click="emit('stop')"
    >
      <Icon name="stop" :size="17" />
    </button>
  </form>
</template>

<style scoped>
.composer-input-wrap { position: relative; }
.composer-input-wrap:has(.composer-attachments) { flex-wrap: wrap; }
.composer-attachments { display: flex; align-items: center; flex: 0 0 100%; gap: 5px; flex-wrap: wrap; padding: 7px 7px 0; box-sizing: border-box; color: var(--muted); }
.composer-attachment { position: relative; width: 52px; height: 52px; overflow: hidden; border-radius: 6px; background: var(--soft); }
.composer-attachment :deep(figure) { margin: 0; }
.composer-attachment :deep(img) { display: block; width: 52px; height: 52px; object-fit: cover; }
.composer-attachment > button { position: absolute; inset: 0 0 auto auto; display: grid; place-items: center; width: 24px; height: 24px; background: var(--surface-solid); color: var(--ink); border-radius: 0 0 0 6px; }
.hold-to-record { touch-action: pinch-zoom; }
.composer-input-wrap.has-voice-status > textarea { color: transparent; caret-color: transparent; }
.has-voice-status textarea::placeholder { opacity: 0; }
.voice-input-status { position: absolute; inset: 0 42px 0 10px; display: flex; align-items: center; color: var(--accent); font-size: var(--text-12); line-height: 1.3; pointer-events: none; }
.composer-input-wrap:has(.input-count) textarea { padding-bottom: 22px; }
.input-count { position: absolute; bottom: 3px; right: 38px; pointer-events: none; color: var(--muted); background: var(--paper); font-size: var(--text-12); line-height: 1.3; }
.input-count.full { color: var(--danger-text); }
</style>
