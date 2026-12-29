<script setup lang="ts">
import { ref, onMounted } from 'vue';
import type { StatusStyleProposal } from '../services/status-style-conversion.mjs';
defineProps<{ field: 'opening' | 'before' | 'after'; source: string; proposal: StatusStyleProposal; stale: boolean; canEditOriginal: boolean }>();
const emit = defineEmits<{ cancel: []; apply: []; edit: [] }>();
const dialog = ref<HTMLDialogElement>();
onMounted(() => dialog.value?.showModal());
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="status-style-review" aria-labelledby="status-style-review-title" @cancel.prevent="emit('cancel')">
      <h3 id="status-style-review-title">{{ { opening: '开场白', before: '前置状态栏', after: '后置状态栏' }[field] }} · 转换预览</h3>
      <p v-if="stale" class="error-text" role="alert">草稿已更改，请重新预览。</p>
      <p v-for="problem in proposal.problems" :key="problem" class="error-text">{{ problem.replace(/^第\s*\d+\s*行[：，\s]*/, '') }}</p>
      <label v-if="proposal.ready">{{ field === 'opening' ? '转换后开场白' : '转换后状态栏' }}<textarea readonly rows="6" :value="proposal.html" /></label>
      <label v-if="proposal.ready && proposal.addedCss">追加到样式代码<textarea readonly rows="5" :value="proposal.addedCss" /></label>
      <details :open="!proposal.ready"><summary>转换前原文</summary><textarea aria-label="转换前原文" readonly rows="5" :value="source" /></details>
      <footer>
        <button type="button" class="button quiet" autofocus @click="emit('cancel')">取消</button>
        <button v-if="!proposal.ready && canEditOriginal" type="button" class="button" :disabled="stale" @click="emit('edit')">粘贴原文并编辑</button>
        <button v-else type="button" class="button" :disabled="!proposal.ready || stale" @click="emit('apply')">应用转换</button>
      </footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
.status-style-review { box-sizing: border-box; width: min(94%, 42rem); max-height: 85dvh; overflow: auto; padding: 1rem; border: 1px solid var(--line); border-radius: 8px; background: var(--paper); color: var(--ink); }
.status-style-review::backdrop { background: rgb(0 0 0 / .38); }
h3 { font-size: 1.05rem; margin: 0 0 1rem; }
label, details { display: block; margin-block: .75rem; font-size: .875rem; }
textarea { box-sizing: border-box; display: block; width: 100%; resize: vertical; margin-top: .25rem; font: .8rem/1.5 monospace; }
footer { display: flex; justify-content: flex-end; gap: .5rem; margin-top: 1rem; }
.error-text { overflow-wrap: anywhere; color: var(--danger-text); }
</style>
