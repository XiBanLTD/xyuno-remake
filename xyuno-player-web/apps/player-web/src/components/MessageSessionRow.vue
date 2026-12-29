<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Pin, Pencil } from '@lucide/vue';
import { SESSION_REMARK_LIMIT } from '../services/session-remarks';
import type { Session } from '../../../../packages/contracts/types';
import ConversationAvatar from '../../../../packages/web-shared/src/components/ConversationAvatar.vue';
import Icon from '../../../../packages/web-shared/src/components/Icon.vue';
import { plainProse } from '../../../../packages/contracts/runtime/semantic-prose.mjs';

const props = defineProps<{
  session: Session;
  displayTitle?: string;
  remark?: string;
  pinned: boolean;
  menuOpen: boolean;
  busy: boolean;
  error: string;
}>();
const emit = defineEmits<{
  select: [];
  menu: [open: boolean];
  pin: [];
  remove: [];
  rename: [value: string];
}>();
const root = ref<HTMLElement>(),
  menu = ref<HTMLElement>(),
  trigger = ref<HTMLButtonElement>();
const confirming = ref(false),
  above = ref(false);
const renaming = ref(false), remarkInput = ref('');
const remarkField = ref<HTMLInputElement>();
async function editRemark() {
  remarkInput.value = props.remark || '';
  renaming.value = true;
  await nextTick();
  remarkField.value?.focus();
}
async function cancelAction() {
  renaming.value = false;
  confirming.value = false;
  await nextTick();
  menu.value?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
}
let timer: ReturnType<typeof setTimeout> | undefined;
let gesture: { x: number; y: number; id: number } | undefined;
let suppressClick = false;
function reveal() {
  const bounds = root.value?.getBoundingClientRect();
  above.value = !!bounds && bounds.bottom > window.innerHeight - 250;
  emit('menu', true);
}
function down(event: PointerEvent) {
  if (event.button !== 0) return;
  suppressClick = false;
  gesture = { x: event.clientX, y: event.clientY, id: event.pointerId };
  clearTimeout(timer);
  timer = setTimeout(() => {
    suppressClick = true;
    reveal();
  }, 480);
}
function move(event: PointerEvent) {
  if (!gesture || gesture.id !== event.pointerId) return;
  if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 10)
    clearTimeout(timer);
  if (Math.abs(event.clientY - gesture.y) > 24) {
    gesture = undefined;
    suppressClick = true;
  }
}
function up(event: PointerEvent) {
  clearTimeout(timer);
  if (
    gesture &&
    event.clientX - gesture.x > 52 &&
    Math.abs(event.clientY - gesture.y) < 24
  ) {
    suppressClick = true;
    reveal();
  }
  gesture = undefined;
}
function cancel() {
  clearTimeout(timer);
  gesture = undefined;
}
function select() {
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  if (props.menuOpen) return close();
  emit('select');
}
function close() {
  if (props.busy) return;
  emit('menu', false);
  void nextTick(() => trigger.value?.focus({ preventScroll: true }));
}
function outside(event: Event) {
  if (
    props.menuOpen &&
    !props.busy &&
    !root.value?.contains(event.target as Node)
  )
    emit('menu', false);
}
function key(event: KeyboardEvent) {
  if (event.key === 'Escape' && props.menuOpen) {
    event.preventDefault();
    close();
  }
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    event.preventDefault();
    reveal();
  }
}
watch(
  () => props.menuOpen,
  async (open) => {
    confirming.value = false;
    renaming.value = false;
    if (open) {
      await nextTick();
      menu.value
        ?.querySelector<HTMLButtonElement>('button')
        ?.focus({ preventScroll: true });
    }
  },
);
onMounted(() => document.addEventListener('pointerdown', outside));
onBeforeUnmount(() => {
  cancel();
  document.removeEventListener('pointerdown', outside);
});
</script>

<template>
  <div
    ref="root"
    class="inbox-session"
    :class="{ 'menu-open': menuOpen, pinned }"
    @keydown="key"
  >
    <button
      class="session-row glass"
      :aria-label="'打开会话：' + (displayTitle || session.title)"
      @click="select"
      @pointerdown="down"
      @pointermove="move"
      @pointerup="up"
      @pointercancel="cancel"
      @pointerleave="cancel"
      @contextmenu.prevent="
        suppressClick = true;
        reveal();
      "
    >
      <span class="session-cover"
        ><ConversationAvatar
          :cover="session.cover"
          :image-id="session.imageId"
          :role-id="session.contentId"
          :artwork="session.roleSnapshot?.artwork"
          :name="session.title"
      /></span>
      <span class="session-copy"
        ><strong>{{ displayTitle || session.title }}</strong
        ><small>{{
          plainProse(session.messages.at(-1)?.text || '') || '故事还在等你'
        }}</small></span
      >
      <span class="session-aside"
        ><time>{{
          new Date(session.updatedAt).toLocaleDateString('zh-CN', {
            month: 'numeric',
            day: 'numeric',
          })
        }}</time>
        <span class="inbox-session-flags"
          ><Pin v-if="pinned" :size="12" aria-label="已置顶" /><i
            v-if="session.unread"
            class="unread-dot"
            aria-label="未读消息"
        /></span>
      </span>
    </button>
    <button
      ref="trigger"
      class="icon-button inbox-session-more"
      :aria-label="'会话操作：' + (displayTitle || session.title)"
      :aria-expanded="menuOpen"
      @click="menuOpen ? close() : reveal()"
    >
      <Icon name="more" :size="18" />
    </button>
    <Transition name="inbox-bubble">
      <section
        v-if="menuOpen"
        ref="menu"
        class="inbox-row-menu glass"
        :class="{ above }"
        :aria-label="renaming ? '修改备注' : confirming ? '删除会话确认' : '会话操作'"
        role="dialog"
        :aria-busy="busy"
      >
        <form v-validate v-if="renaming" class="inbox-remark-form" @submit.prevent="emit('rename', remarkInput)">
          <label>会话备注<input ref="remarkField" v-model="remarkInput" :maxlength="SESSION_REMARK_LIMIT" :placeholder="session.title" :disabled="busy" /></label>
          <p>仅在本机显示，留空恢复原名。{{ remarkInput.length }}/{{ SESSION_REMARK_LIMIT }}</p>
          <div class="inbox-confirm-actions">
            <button type="button" class="quiet" :disabled="busy" @click="cancelAction">取消</button>
            <button type="submit" class="button primary" :disabled="busy">保存备注</button>
          </div>
        </form>
        <template v-else-if="confirming">
          <strong>删除此会话？</strong>
          <p>会话与聊天记录将被删除，无法恢复。</p>
          <div class="inbox-confirm-actions">
            <button class="quiet" :disabled="busy" @click="cancelAction">
              取消</button
            ><button
              class="button danger"
              :disabled="busy"
              @click="emit('remove')"
            >
              {{ busy ? '正在删除…' : '确认删除' }}
            </button>
          </div>
        </template>
        <template v-else>
          <button class="inbox-row-action" :disabled="busy" @click="editRemark"><Pencil :size="18" />修改备注</button>
          <button
            class="inbox-row-action"
            :disabled="busy"
            @click="emit('pin')"
          >
            <Pin :size="17" />{{ pinned ? '取消置顶' : '置顶会话' }}
          </button>
          <button
            class="inbox-row-action danger"
            :disabled="busy"
            @click="confirming = true"
          >
            <Icon name="trash" :size="17" />删除会话
          </button>
        </template>
        <p v-if="error" role="alert" class="inbox-row-error">{{ error }}</p>
      </section>
    </Transition>
  </div>
</template>
