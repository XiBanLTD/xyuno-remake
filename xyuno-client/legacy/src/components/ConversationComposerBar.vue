<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import Icon from './Icon.vue';
import { CHAT_INPUT_LIMIT } from '../../shared/context-policy.mjs';
import HoldHint from './HoldHint.vue';
import { Lightbulb } from '@lucide/vue';
import { useXyunoAnchors } from '../services/xyuno-context';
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
    readonly?: boolean;
    contextId?: string;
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
}>();
const draft = computed({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value),
});
const composerInput = ref<HTMLTextAreaElement>(),
  inspirationButton = ref<HTMLButtonElement>();
const composing = ref(false);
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
watch(() => props.contextId, () => { assistMode.value = 'inspire'; helpOpen.value = false; release(); });
watch(() => props.inspirationOpen, (open) => { assistMode.value = open ? 'polish' : 'inspire'; });
watch(() => props.polishing, (value) => { if (!value && !props.inspirationOpen) resetAssist(); });
onBeforeUnmount(release);
let compositionEnded = 0;
let shiftedEnter = false;
function compositionEnd() { composing.value = false; compositionEnded = Date.now(); }
function keydown(event: KeyboardEvent) {
  shiftedEnter = event.key === 'Enter' && event.shiftKey;
  if (event.isComposing || composing.value || event.keyCode === 229 || Date.now() - compositionEnded < 80) return;
  emit('enter', event);
}
function beforeInput(event: Event) {
  const input = event as InputEvent;
  if (!['insertLineBreak', 'insertParagraph'].includes(input.inputType) || shiftedEnter || input.isComposing || composing.value || Date.now() - compositionEnded < 80) return;
  event.preventDefault();
  doubleSend();
}
function doubleSend() {
  if (!composing.value && Date.now() - compositionEnded >= 80 && !props.busy && !props.pending && !props.readonly && props.modelValue.trim()) emit('send');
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
    @submit.prevent="emit('send')"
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
    <div class="composer-input-wrap">
    <textarea
      ref="composerInput"
      v-bind="anchor('input')"
      v-model="draft"
      rows="1"
      aria-label="消息输入"
      placeholder="说点什么…"
      :disabled="(busy && !polishing) || pending || readonly"
      :maxlength="CHAT_INPUT_LIMIT"
      enterkeyhint="send"
      @compositionstart="composing = true"
      @compositionend="compositionEnd"
      @keydown="keydown"
      @keyup="shiftedEnter = false"
      @beforeinput="beforeInput"
      @dblclick="doubleSend"
    />
    <button ref="inspirationButton" type="button" class="composer-polish" :aria-label="assistLabel" :aria-describedby="helpOpen ? helpId : undefined" :aria-expanded="inspirationOpen" :aria-busy="polishing" :aria-disabled="busy || pending || polishing || readonly" @pointerdown="longPress" @pointerup="release" @pointercancel="release" @pointerleave="release" @keydown.f1.prevent="helpOpen = !helpOpen" @mouseenter="helpOpen = true" @mouseleave="release" @blur="release" @contextmenu.prevent @click="assist"><Lightbulb v-if="assistMode === 'inspire' && !polishing" :size="18" aria-hidden="true" /><span v-else>{{ polishing ? '…' : 'AI' }}</span></button>
    <HoldHint v-if="helpOpen" :id="helpId" :anchor="inspirationButton" :text="assistLabel" @close="helpOpen = false" />
    </div>
    <button v-bind="anchor('tools')" type="button" class="icon-button composer-tools" aria-label="快捷工具栏" :aria-expanded="toolsOpen" :disabled="readonly" @click="emit('tools')">
      <Icon name="plus" :size="20" />
    </button>
    <button v-if="!active" v-bind="anchor('send')" type="submit" class="send-action" aria-label="发送消息" :disabled="!modelValue.trim() || busy || pending || readonly"><Icon name="send" :size="17" /></button>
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
