<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from 'vue';
import { Trash2 } from '@lucide/vue';
const props = defineProps<{
  kind?: '人物' | '配角';
  name: string;
  index: number;
  disabled?: boolean;
}>();
const emit = defineEmits<{ confirm: [] }>();
const trigger = ref<HTMLButtonElement>(),
  panel = ref<HTMLElement>(),
  cancel = ref<HTMLButtonElement>();
const opened = ref(false);
async function open() {
  if (props.disabled) return;
  panel.value?.showPopover();
  await nextTick();
  if (!trigger.value || !panel.value) return;
  const anchor = trigger.value.getBoundingClientRect(),
    box = panel.value.getBoundingClientRect();
  const inset = innerWidth * 0.033;
  panel.value.style.left =
    Math.max(
      inset,
      Math.min(anchor.right - box.width, innerWidth - box.width - inset),
    ) + 'px';
  panel.value.style.top =
    Math.max(
      inset,
      anchor.bottom + box.height < innerHeight - inset
        ? anchor.bottom
        : anchor.top - box.height,
    ) + 'px';
  cancel.value?.focus({ preventScroll: true });
}
function close() {
  panel.value?.hidePopover();
  trigger.value?.focus({ preventScroll: true });
}
function confirm() {
  if (props.disabled) return;
  close();
  emit('confirm');
}
onBeforeUnmount(() => panel.value?.hidePopover());
</script>
<template>
  <button
    ref="trigger"
    type="button"
    class="icon-button"
    :aria-label="'删除' + (kind || '配角') + ' ' + index"
    :aria-expanded="opened"
    :disabled="disabled"
    @click="open"
  >
    <Trash2 :size="16" />
  </button>
  <div
    ref="panel"
    popover="auto"
    role="alertdialog"
    :aria-label="'确认删除' + (kind || '配角')"
    class="support-delete-confirm"
    @toggle="opened = ($event as ToggleEvent).newState === 'open'"
    @keydown.esc.stop.prevent="close"
  >
    <div class="support-delete-body">
      <p>删除{{ kind || '配角' }}「{{ name || '未命名角色' }}」？</p>
      <div>
        <button ref="cancel" type="button" class="button quiet" @click="close">
          取消</button
        ><button
          type="button"
          class="button danger"
          :disabled="disabled"
          @click="confirm"
        >
          删除
        </button>
      </div>
    </div>
  </div>
</template>
<style scoped>
.icon-button { width: 44px; height: 44px; color: var(--muted); }
.support-delete-confirm {
  position: fixed;
  inset: auto;
  margin: 0;
  width: min(85vw, 20em);
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--paper);
  color: var(--ink);
  box-shadow: var(--shadow);
}
.support-delete-body {
  padding: 5%;
}
.support-delete-confirm p {
  font-size: var(--text-13);
  font-weight: 400;
  overflow-wrap: anywhere;
  margin-bottom: 3.3%;
}
.support-delete-body > div {
  display: flex;
  justify-content: flex-end;
  gap: 3.3%;
}
.support-delete-confirm .button {
  width: auto;
  min-height: 3.4em;
  font-size: var(--text-12);
  font-weight: 500;
  border-radius: 14px;
  white-space: nowrap;
}
</style>
