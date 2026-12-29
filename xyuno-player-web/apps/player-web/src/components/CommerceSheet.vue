<script setup lang="ts">
import { X } from '@lucide/vue';
import { onMounted, ref } from 'vue';

const props = defineProps<{ label: string; centered?: boolean; closeDisabled?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLDialogElement>();
function close() {
  if (!props.closeDisabled) emit('close');
}
onMounted(() => dialog.value?.showModal());
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="glass commerce-sheet stack" :class="{ 'commerce-sheet-centered': centered }" :aria-label="label" @cancel.prevent="close" @click.self="close">
      <div class="stack commerce-sheet-body">
        <slot />
        <button class="icon-button commerce-sheet-close" type="button" aria-label="关闭" :disabled="closeDisabled" @click="close">
          <X :size="16" aria-hidden="true" />
        </button>
      </div>
    </dialog>
  </Teleport>
</template>
