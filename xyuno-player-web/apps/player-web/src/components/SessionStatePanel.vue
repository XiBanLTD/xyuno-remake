<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { Flag, ChevronDown, Check, X, Plus } from '@lucide/vue';
import {
  app,
  businessClient,
  notify,
  persist,
  reloadBusinessData,
  sessionFor,
  uid,
} from '../../../../packages/web-shared/src/store';
import { sessionUiError } from '../../../../packages/web-shared/src/services/error-feedback';
import { isUncertainResponse } from '../../../../packages/web-shared/src/services/business';
import type { GameplayValue } from '../../../../packages/contracts/types';
import { validStatusValue } from '../../../../packages/contracts/runtime/status-filler.mjs';

type Todo = { id: string; text: string; done: boolean };
type Draft = {
  note: string;
  todos: Todo[];
  vars: Record<string, GameplayValue>;
  chapter: number;
};
type State = {
  revision: number;
  data: Record<string, any>;
  saved_at?: string;
  invalidated?: boolean;
};
type Archive = {
  id: string;
  name: string;
  created_at: string;
  turns: number;
  branches: number;
  later_turns: number;
};
const props = defineProps<{ sessionId: string; active: string }>();
const emit = defineEmits<{ toggle: [name: string]; close: [] }>();
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const empty = (): Draft => ({ note: '', todos: [], vars: {}, chapter: 0 });
const draft = ref<Draft>(empty()),
  snapshot = ref<Draft>(empty());
const structuredInput = ref<Record<string, string>>({});
const invalidVariables = ref(new Set<string>());
function editVariable(key: string, type: string, raw: string) {
  structuredInput.value[key] = raw;
  try {
    const value: unknown = JSON.parse(raw);
    if (validStatusValue(type, value)) {
      draft.value.vars[key] = value as GameplayValue;
      invalidVariables.value.delete(key);
      return;
    }
  } catch { /* Keep partial input visible until it becomes valid. */ }
  invalidVariables.value.add(key);
}
const state = ref<State>(),
  mode = ref<'preview' | 'edit'>('preview');
const loading = ref(false),
  busy = ref(false),
  error = ref(''),
  archiveError = ref('');
const archiveCount = ref(0);
const saves = ref<Archive[]>([]),
  saveName = ref(''),
  partial = ref<'' | 'unconfirmed' | 'rejected'>('');
const budget = ref<{ total: number; unit: string }>();
const noteInput = ref<HTMLTextAreaElement>();
const confirmation = ref<'discard' | 'close' | 'restore' | 'delete' | ''>('');
const selectedArchive = ref<Archive>();
const confirmRoot = ref<HTMLElement>();
let focusBeforeConfirm: HTMLElement | null = null;
watch(confirmation, async (value) => {
  if (value) {
    focusBeforeConfirm = document.activeElement as HTMLElement;
    await nextTick();
    confirmRoot.value
      ?.querySelector<HTMLElement>('button:not(:disabled)')
      ?.focus();
  } else if (focusBeforeConfirm?.isConnected)
    focusBeforeConfirm.focus({ preventScroll: true });
});
function confirmKeyboard(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    cancelConfirm();
  }
  if (event.key !== 'Tab') return;
  const buttons = [
    ...(confirmRoot.value?.querySelectorAll<HTMLButtonElement>(
      'button:not(:disabled)',
    ) || []),
  ];
  if (event.shiftKey && document.activeElement === buttons[0]) {
    event.preventDefault();
    buttons.at(-1)?.focus();
  } else if (!event.shiftKey && document.activeElement === buttons.at(-1)) {
    event.preventDefault();
    buttons[0]?.focus();
  }
}
let closeAction: (() => void) | undefined;
let archiveAttempt: { name: string; revision: number } | undefined;
let epoch = 0;
const session = computed(() => sessionFor(props.sessionId));
const chapters = computed(() => session.value?.chapters || []);
const variables = computed(() =>
  Object.entries(session.value?.roleSnapshot?.variables || {}).map(
    ([key, definition]) => ({ key, definition }),
  ),
);
const unavailable = computed(
  () =>
    loading.value ||
    busy.value ||
    app.busy ||
    !!session.value?.pending ||
    !!session.value?.pendingRequestId ||
    !state.value,
);
const doneCount = computed(
  () => draft.value.todos.filter((todo) => todo.done).length,
);
const dirty = computed(() => {
  const old = snapshot.value,
    now = draft.value;
  let count =
    Number(old.note !== now.note) + Number(old.chapter !== now.chapter);
  const before = new Map(old.todos.map((todo) => [todo.id, todo]));
  for (const todo of now.todos) {
    if (JSON.stringify(before.get(todo.id)) !== JSON.stringify(todo)) count++;
    before.delete(todo.id);
  }
  count += before.size;
  for (const key of new Set([
    ...Object.keys(old.vars),
    ...Object.keys(now.vars),
  ]))
    if (JSON.stringify(old.vars[key]) !== JSON.stringify(now.vars[key])) count++;
  return count + invalidVariables.value.size;
});
const budgetPct = computed(() =>
  budget.value?.total
    ? Math.ceil(
        (draft.value.note.length /
          budget.value.total) *
          100,
      )
    : undefined,
);
const time = computed(() =>
  state.value?.saved_at
    ? new Date(state.value.saved_at).toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : '—',
);
const savedText = computed(() =>
  dirty.value ? `有 ${dirty.value} 处改动还没保存` : `已保存 · ${time.value}`,
);
const cannotSave = computed(
  () =>
    unavailable.value ||
    !!invalidVariables.value.size ||
    draft.value.note.length > 12000 ||
    draft.value.todos.some((todo) => !todo.text.trim()) ||
    variables.value.some(({ key, definition: d }) => {
      const value = draft.value.vars[key];
      if (value === undefined) return false;
      if (d.enum && !d.enum.includes(value as never)) return true;
      if (d.type === 'integer' || d.type === 'number')
        return (
          typeof value !== 'number' ||
          !Number.isFinite(value) ||
          (d.type === 'integer' && !Number.isSafeInteger(value)) ||
          (d.min !== undefined && value < d.min) ||
          (d.max !== undefined && value > d.max)
        );
      return d.type === 'string' && String(value).length > 1000;
    }),
);
function fromState(row: State): Draft {
  const data = row.data;
  const todos: Todo[] = Array.isArray(data.todos)
    ? clone(data.todos)
    : Object.entries(data.facts || {})
        .filter(([, value]) => typeof value === 'string')
        .map(([name, value], index) => ({
          id: 'legacy-' + index,
          text: name + (value ? '：' + value : ''),
          done: false,
        }));
  return {
    note: typeof data.notes === 'string' ? data.notes : '',
    todos,
    vars: clone(data.variables || {}),
    chapter: data.chapter_index ?? 0,
  };
}
function accept(row: State) {
  invalidVariables.value.clear();
  structuredInput.value = {};
  state.value = row;
  draft.value = fromState(row);
  snapshot.value = clone(draft.value);
  mode.value = 'preview';
}
async function load() {
  const attempt = ++epoch,
    client = businessClient(),
    s = session.value;
  state.value = undefined;
  draft.value = empty();
  snapshot.value = empty();
  structuredInput.value = {};
  invalidVariables.value.clear();
  mode.value = 'preview';
  error.value = '';
  archiveError.value = '';
  partial.value = '';
  archiveAttempt = undefined;
  saves.value = [];
  archiveCount.value = 0;
  saveName.value = '';
  budget.value = undefined;
  confirmation.value = '';
  closeAction = undefined;
  busy.value = false;
  loading.value = false;
  if (!client || !s) return;
  loading.value = true;
  const base = `/conversations/${client.conversation(s).id}`;
  const [progress, archives, context] = await Promise.allSettled([
    client.read(base + '/state'),
    client.read(base + '/saves'),
    client.read(base + '/context'),
  ]);
  if (attempt !== epoch || client !== businessClient()) return;
  if (progress.status === 'fulfilled') accept(progress.value);
  else error.value = sessionUiError(progress.reason, 'settings');
  if (archives.status === 'fulfilled') {
    saves.value = archives.value.items;
    archiveCount.value = archives.value.total ?? saves.value.length;
  } else archiveError.value = sessionUiError(archives.reason, 'settings');
  if (context.status === 'fulfilled') budget.value = context.value.limits;
  loading.value = false;
}
watch(() => [props.sessionId, app.key], load, { immediate: true });
onBeforeUnmount(() => {
  epoch++;
  closeAction = undefined;
});
function enterEdit() {
  if (unavailable.value) return;
  invalidVariables.value.clear();
  structuredInput.value = {};
  snapshot.value = clone(draft.value);
  mode.value = 'edit';
  void nextTick(() => noteInput.value?.focus({ preventScroll: true }));
}
function discard() {
  if (busy.value) return;
  if (!dirty.value) {
    mode.value = 'preview';
    return;
  }
  confirmation.value = 'discard';
}
function confirmDiscard() {
  invalidVariables.value.clear();
  draft.value = clone(snapshot.value);
  mode.value = 'preview';
  confirmation.value = '';
  error.value = '';
}
function requestClose(done: () => void) {
  if (busy.value) return;
  if (!dirty.value) {
    done();
    return;
  }
  closeAction = done;
  confirmation.value = 'close';
}
function cancelConfirm() {
  if (!busy.value) {
    confirmation.value = '';
    closeAction = undefined;
  }
}
function abandonClose() {
  if (busy.value || confirmation.value !== 'close') return;
  const done = closeAction;
  closeAction = undefined;
  confirmation.value = '';
  done?.();
}
defineExpose({ requestClose });
function addTodo() {
  if (!unavailable.value && draft.value.todos.length < 30)
    draft.value.todos.push({ id: uid(), text: '', done: false });
}
function editedState() {
  const original = state.value!.data;
  const facts = Object.fromEntries(
    Object.entries(original.facts || {}).filter(
      ([, value]) => Array.isArray(original.todos) || typeof value !== 'string',
    ),
  );
  return {
    ...original,
    notes: draft.value.note,
    todos: clone(draft.value.todos),
    facts,
    ...(variables.value.length ? { variables: clone(draft.value.vars) } : {}),
    ...(chapters.value.length ? { chapter_index: draft.value.chapter } : {}),
  };
}
async function act(
  kind: 'state' | 'save' | 'retry' | 'restore' | 'delete',
  closeAfter = false,
) {
  const client = businessClient(),
    s = session.value,
    attempt = epoch,
    owner = app.key;
  if (
    !client ||
    !s ||
    unavailable.value ||
    (['state', 'save'].includes(kind) && cannotSave.value)
  )
    return;
  if (kind === 'save' && (!saveName.value.trim() || archiveCount.value >= 20))
    return;
  if ((kind === 'restore' || kind === 'delete') && !selectedArchive.value)
    return;
  const current = () =>
    attempt === epoch && owner === app.key && client === businessClient();
  busy.value = true;
  app.busy = true;
  app.busyLabel = '正在保存会话';
  error.value = '';
  archiveError.value = '';
  let stage = kind;
  try {
    const data = ['state', 'save'].includes(kind) ? editedState() : undefined;
    await persist();
    if (!current()) return;
    const conv = client.conversation(s),
      base = `/conversations/${conv.id}`;
    if (kind === 'state' || kind === 'save') {
      stage = 'state';
      const result = await client.write(base + '/state', 'PATCH', {
        revision: state.value!.revision,
        data,
      });
      if (!current()) return;
      accept(result);
      conv.revision = result.conversation_revision;
      s.revision = conv.revision;
      if (kind === 'state') {
        if (closeAfter) {
          const done = closeAction;
          closeAction = undefined;
          confirmation.value = '';
          done?.();
        }
        return;
      }
      archiveAttempt = { name: saveName.value.trim(), revision: conv.revision };
    }
    if (kind === 'save' || kind === 'retry') {
      stage = 'save';
      if (!archiveAttempt) return;
      await client.write(base + '/saves', 'POST', archiveAttempt);
      if (!current()) return;
      // Clear the retry before refreshing the list: a list failure must never create a second archive.
      archiveAttempt = undefined;
      partial.value = '';
      saveName.value = '';
      const list = await client.read(base + '/saves');
      if (!current()) return;
      saves.value = list.items;
      archiveCount.value = list.total ?? saves.value.length;
    } else if (kind === 'delete') {
      const id = selectedArchive.value!.id;
      const result = await client.write(`${base}/saves/${id}`, 'DELETE', {
        revision: conv.revision,
      });
      if (!current()) return;
      conv.revision = result.conversation_revision;
      s.revision = conv.revision;
      saves.value = saves.value.filter((save) => save.id !== id);
      archiveCount.value = Math.max(0, archiveCount.value - 1);
      confirmation.value = '';
      // Legacy conversations may have more than 20 saves; expose the next older
      // entry after deletion instead of hiding records or deleting them silently.
      try {
        const list = await client.read(base + '/saves');
        if (!current()) return;
        saves.value = list.items;
        archiveCount.value = list.total ?? saves.value.length;
      } catch (e) {
        if (current()) archiveError.value = sessionUiError(e, 'settings');
      }
    } else if (kind === 'restore') {
      await client.write(
        `${base}/saves/${selectedArchive.value!.id}/restore`,
        'POST',
        { revision: conv.revision },
      );
      if (!current()) return;
      await reloadBusinessData();
      if (!current()) return;
      const [restored, list] = await Promise.all([
        client.read(base + '/state'),
        client.read(base + '/saves'),
      ]);
      if (!current()) return;
      accept(restored);
      saves.value = list.items;
      archiveCount.value = list.total ?? saves.value.length;
      archiveAttempt = undefined;
      partial.value = '';
      confirmation.value = '';
      emit('close');
    }
  } catch (e) {
    if (!current()) return;
    const message =
      (e as { code?: string }).code === 'context_length_exceeded'
        ? '笔记太长，剩下的额度不够对话用了。精简一下再保存。'
        : sessionUiError(e, 'settings');
    if (stage === 'save') {
      if ((e as { code?: string }).code === 'save_limit_reached') {
        archiveCount.value = Math.max(20, archiveCount.value);
        archiveAttempt = undefined;
      }
      const failure = e as { code?: string; details?: { phase?: string } };
      const beforeTransaction = failure.code === 'database_unavailable'
        && ['connect', 'initialize'].includes(failure.details?.phase || '');
      partial.value = archiveAttempt
        ? isUncertainResponse(e) && !beforeTransaction ? 'unconfirmed' : 'rejected'
        : '';
      archiveError.value = message;
    } else error.value = message;
  } finally {
    if (current()) busy.value = false;
    if (owner === app.key && client === businessClient()) {
      app.busy = false;
      app.busyLabel = '';
    }
  }
}
async function refreshArchives() {
  const client = businessClient(),
    s = session.value,
    attempt = epoch;
  if (!client || !s || busy.value) return;
  try {
    const list = await client.read(
      `/conversations/${client.conversation(s).id}/saves`,
    );
    if (attempt === epoch && client === businessClient()) {
      saves.value = list.items;
      archiveCount.value = list.total ?? saves.value.length;
      archiveError.value = '';
    }
  } catch (e) {
    if (attempt === epoch && client === businessClient())
      archiveError.value = sessionUiError(e, 'settings');
  }
}
async function askArchive(kind: 'restore' | 'delete', archive: Archive) {
  const client = businessClient(),
    s = session.value,
    attempt = epoch;
  if (!client || !s || unavailable.value) return;
  error.value = '';
  if (kind === 'delete') {
    selectedArchive.value = archive;
    confirmation.value = kind;
    return;
  }
  // A second window may have added turns since this drawer loaded its list.
  // Never present a stale count in a destructive restore confirmation.
  busy.value = true;
  try {
    const list = await client.read(
      `/conversations/${client.conversation(s).id}/saves`,
    );
    if (attempt !== epoch || client !== businessClient()) return;
    saves.value = list.items;
    archiveCount.value = list.total ?? saves.value.length;
    const latest = saves.value.find((item) => item.id === archive.id);
    if (!latest) {
      archiveError.value = '存档列表已更新，请重新选择。';
      return;
    }
    selectedArchive.value = latest;
    confirmation.value = kind;
  } catch (e) {
    if (attempt === epoch && client === businessClient())
      archiveError.value = sessionUiError(e, 'settings');
  } finally {
    if (attempt === epoch && client === businessClient()) busy.value = false;
  }
}
</script>

<template>
  <section
    v-show="active === 'progress'"
    id="session-progress-body"
    class="session-state progress-body"
    aria-label="会话进度"
  >
    <p v-if="loading" role="status" class="progress-hint">正在读取会话…</p>
    <p v-if="error && !confirmation" role="alert" class="status-banner">
      {{ error }}
    </p>
    <button
      v-if="!state && !loading"
      class="progress-link"
      type="button"
      @click="load"
    >
      重试
    </button>
    <template v-if="state">
      <p v-if="state.invalidated" class="progress-hint">
        对话已回溯或更换回复，请确认进度后重新保存。
      </p>
      <template v-if="mode === 'preview'">
        <div class="progress-block">
          <h3>进度笔记</h3>
          <p class="progress-note-preview">
            {{ draft.note || '还没写进度。' }}
          </p>
        </div>
        <div class="progress-block">
          <div class="progress-heading">
            <h3>待办</h3>
            <span>{{ doneCount }} / {{ draft.todos.length }} 已完成</span>
          </div>
          <ul class="progress-todos preview">
            <li
              v-for="todo in draft.todos"
              :key="todo.id"
              :class="{ done: todo.done }"
            >
              <span class="todo-circle" :class="{ checked: todo.done }"
                ><Check v-if="todo.done" :size="12" :stroke-width="1.6" /></span
              ><span>{{ todo.text }}</span>
            </li>
          </ul>
        </div>
        <div class="progress-block">
          <h3>状态栏变量</h3>
          <div class="progress-variable-tags">
            <span v-for="item in variables" :key="item.key"
              ><b>{{ item.key }}</b
              >{{
                draft.vars[item.key] === ''
                  ? '—'
                  : (draft.vars[item.key] ?? '—')
              }}</span
            >
          </div>
        </div>
        <p class="progress-save-state">
          <Check :size="14" aria-hidden="true" />{{ savedText }}
        </p>
        <button
          type="button"
          class="button progress-main"
          :class="confirmation ? 'quiet' : 'primary'"
          :disabled="unavailable"
          @click="enterEdit"
        >
          更改进度
        </button>
      </template>
      <form
        v-else
        v-validate
        class="progress-editor"
        aria-label="更改进度"
        @submit.prevent="act('state')"
      >
        <p class="progress-hint">
          写现在发生什么、关系怎样、要注意什么。改完按最后的「保存进度」才会生效。
        </p>
        <div class="progress-block">
          <div class="progress-heading">
            <label for="progress-note">进度笔记</label
            ><span>{{ draft.note.length }} / 12000</span>
          </div>
          <textarea
            id="progress-note"
            ref="noteInput"
            v-model="draft.note"
            class="progress-note"
            rows="3"
            :disabled="unavailable"
          />
          <div
            class="progress-budget"
            :class="{ hot: budgetPct !== undefined && budgetPct >= 80 }"
          >
            <span class="progress-meter"
              ><i
                :style="{ width: Math.min(100, budgetPct || 0) + '%' }" /></span
            ><span>占上下文约 {{ budgetPct ?? '—' }}%</span>
          </div>
          <p
            class="progress-hint"
            :class="{
              'progress-warning': budgetPct !== undefined && budgetPct >= 80,
            }"
          >
            {{
              budgetPct !== undefined && budgetPct >= 80
                ? '笔记太长，剩下的额度不够对话用了。精简一下再保存。'
                : '写太长会挤掉对话本身。到 80% 就该收一收。'
            }}
          </p>
          <p
            v-if="draft.note.length > 12000"
            role="alert"
            class="progress-warning"
          >
            进度笔记超过 12000 字，暂时不能保存。请精简内容后再保存。
          </p>
        </div>
        <div class="progress-block">
          <div class="progress-heading">
            <h3>待办</h3>
            <span>{{ doneCount }} / {{ draft.todos.length }} 已完成</span>
          </div>
          <p class="progress-hint">
            你自己记的，模型只读、不会自己加。做完点掉圈子，它会看到这条已完成。
          </p>
          <ul class="progress-todos">
            <li
              v-for="(todo, index) in draft.todos"
              :key="todo.id"
              :class="{ done: todo.done }"
            >
              <button
                type="button"
                class="todo-toggle"
                :aria-pressed="todo.done"
                :aria-label="'完成待办 ' + (index + 1)"
                :disabled="unavailable"
                @click="todo.done = !todo.done"
              >
                <span class="todo-circle" :class="{ checked: todo.done }"
                  ><Check v-if="todo.done" :size="12" :stroke-width="1.6"
                /></span>
              </button>
              <input
                v-model="todo.text"
                :aria-label="'待办 ' + (index + 1)"
                maxlength="2082"
                required
                :disabled="unavailable"
              />
              <button
                type="button"
                class="todo-remove"
                :aria-label="'删除待办 ' + (index + 1)"
                :disabled="unavailable"
                @click="draft.todos.splice(index, 1)"
              >
                <X :size="14" :stroke-width="1.6" />
              </button>
            </li>
          </ul>
          <button
            class="progress-link progress-add"
            type="button"
            :disabled="unavailable || draft.todos.length >= 30"
            @click="addTodo"
          >
            <Plus :size="14" :stroke-width="1.6" />添加待办
          </button>
        </div>
        <div class="progress-block">
          <div class="progress-heading">
            <h3>状态栏变量</h3>
            <span>{{ variables.length }} 个</span>
          </div>
          <p class="progress-hint">
            会话顶部状态栏显示的那几个值，模型会自动改写它们。
          </p>
          <div class="progress-variables">
            <label
              v-for="item in variables"
              :key="item.key"
              class="progress-variable"
            >
              <span class="variable-name"
                ><b>{{ item.key }}</b
                ><em>{{ item.definition.label || item.key }}</em></span
              >
              <select
                v-if="item.definition.type === 'boolean'"
                v-model="draft.vars[item.key]"
                :aria-label="item.definition.label || item.key"
                :disabled="unavailable || item.definition.mutable === false"
              >
                <option :value="true">是</option>
                <option :value="false">否</option>
              </select>
              <textarea
                v-else-if="item.definition.type === 'list' || item.definition.type === 'rating'"
                :value="structuredInput[item.key] ?? JSON.stringify(draft.vars[item.key] ?? (item.definition.type === 'list' ? [] : {v:0,band:''}))"
                :aria-label="item.definition.label || item.key"
                :aria-invalid="invalidVariables.has(item.key)"
                :disabled="unavailable || item.definition.mutable === false"
                @input="editVariable(item.key, item.definition.type, ($event.target as HTMLTextAreaElement).value)"
              ></textarea>
              <input
                v-else-if="item.definition.type === 'string'"
                maxlength="1000"
                v-model="draft.vars[item.key]"
                :aria-label="item.definition.label || item.key"
                :disabled="unavailable || item.definition.mutable === false"
              />
              <input
                v-else
                v-model.number="draft.vars[item.key]"
                type="number"
                :aria-label="item.definition.label || item.key"
                :min="item.definition.min"
                :max="item.definition.max"
                :step="item.definition.type === 'integer' ? 1 : 'any'"
                :disabled="unavailable || item.definition.mutable === false"
              />
            </label>
          </div>
        </div>
        <label v-if="chapters.length" class="progress-block"
          >当前章节<select
            v-model.number="draft.chapter"
            :disabled="unavailable"
          >
            <option
              v-for="(chapter, index) in chapters"
              :key="index"
              :value="index"
            >
              {{ index + 1 }} · {{ chapter.title }}
            </option>
          </select></label
        >
        <p class="progress-save-state" :class="{ 'progress-warning': dirty }">
          <Check :size="14" aria-hidden="true" />{{ savedText }}
        </p>
        <button
          class="button progress-main"
          :class="confirmation ? 'quiet' : 'primary'"
          type="submit"
          :disabled="cannotSave"
        >
          {{ busy ? '正在保存…' : '保存进度' }}
        </button>
        <button
          class="progress-link progress-discard"
          type="button"
          :disabled="busy"
          @click="discard"
        >
          放弃改动
        </button>
      </form>
    </template>
  </section>
  <button
    class="drawer-row progress-row"
    type="button"
    :aria-expanded="active === 'saves'"
    aria-controls="session-archives-body"
    @click="emit('toggle', 'saves')"
  >
    <Flag :size="21" :stroke-width="1.6" aria-hidden="true" /><span
      class="progress-row-title"
      >会话存档</span
    ><span v-if="archiveCount" class="progress-count"
      >{{ archiveCount }} / 20</span
    ><ChevronDown
      class="progress-chevron"
      :size="16"
      :stroke-width="1.6"
      aria-hidden="true"
    />
  </button>
  <section
    v-show="active === 'saves'"
    id="session-archives-body"
    class="session-state progress-body"
    aria-label="会话存档"
  >
    <p class="progress-hint">
      存档是这一刻的快照。以后可以从这里重新开始；恢复之后，这条之后的对话不再接进来。
    </p>
    <form v-validate class="progress-new-archive" @submit.prevent="act('save')">
      <input
        v-model="saveName"
        aria-label="存档名称"
        placeholder="给这个存档起个名字"
        maxlength="150"
        :disabled="unavailable || !!partial"
      /><button
        class="button"
        :class="confirmation ? 'quiet' : 'primary'"
        :disabled="
          cannotSave || !saveName.trim() || !!partial || archiveCount >= 20
        "
        :title="
          archiveCount >= 20 ? '每个会话最多20条存档，请先删除一条' : undefined
        "
      >
        新建
      </button>
    </form>
    <div v-if="partial" class="progress-partial" role="alert">
      <p>{{ partial === 'unconfirmed' ? '进度已保存，存档结果还没有确认。' : '进度已保存，但存档没建成。' }}</p>
      <p v-if="archiveError">{{ archiveError }}</p>
      <button
        class="progress-link"
        type="button"
        :disabled="unavailable"
        @click="act('retry')"
      >
        {{ partial === 'unconfirmed' ? '确认存档结果' : '重试' }}
      </button>
    </div>
    <div v-else-if="archiveError" class="status-banner" role="alert">
      {{ archiveError
      }}<button
        type="button"
        class="progress-link"
        :disabled="busy"
        @click="refreshArchives"
      >
        重试
      </button>
    </div>
    <p v-if="error && !confirmation" class="status-banner" role="alert">
      {{ error }}
    </p>
    <p v-if="loading" role="status" class="progress-hint">正在读取会话…</p>
    <p v-else-if="!saves.length" class="progress-hint">还没有存档。</p>
    <ul class="progress-archives">
      <li v-for="save in saves" :key="save.id" class="progress-archive">
        <div class="archive-heading">
          <b>{{ save.name }}</b
          ><time :datetime="save.created_at">{{
            new Date(save.created_at).toLocaleString('zh-CN', {
              month: 'numeric',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
            })
          }}</time>
        </div>
        <p>{{ save.turns }} 轮 · {{ save.branches }} 段分支</p>
        <div class="archive-actions">
          <button
            class="archive-chip"
            type="button"
            :disabled="unavailable"
            :aria-label="'恢复存档 ' + save.name"
            @click="askArchive('restore', save)"
          >
            恢复</button
          ><button
            class="archive-chip delete"
            type="button"
            :disabled="unavailable"
            :aria-label="'删除存档 ' + save.name"
            @click="askArchive('delete', save)"
          >
            删除
          </button>
        </div>
      </li>
    </ul>
  </section>
  <Teleport to="body"
    ><div
      v-if="confirmation"
      class="modal-scrim progress-confirm-scrim"
      @keydown="confirmKeyboard"
    >
      <section
        ref="confirmRoot"
        class="dialog glass progress-confirm"
        role="dialog"
        aria-modal="true"
        :aria-label="
          confirmation === 'discard'
            ? `放弃这 ${dirty} 处改动？`
            : confirmation === 'close'
              ? `有 ${dirty} 处改动没保存`
              : confirmation === 'delete'
                ? '删除存档？'
                : '恢复存档？'
        "
      >
        <h2>
          {{
            confirmation === 'discard'
              ? `放弃这 ${dirty} 处改动？`
              : confirmation === 'close'
                ? `有 ${dirty} 处改动没保存`
                : confirmation === 'delete'
                  ? '删除存档？'
                  : '恢复存档？'
          }}
        </h2>
        <p v-if="confirmation === 'discard'">
          这些内容还没保存，放弃后就回到上一次保存的进度。
        </p>
        <p v-else-if="confirmation === 'close'">
          关掉面板不会自动保存。现在离开，这些改动就没了。
        </p>
        <p v-else-if="confirmation === 'delete'">
          只删掉「{{
            selectedArchive?.name
          }}」这一个存档和它的素材引用。当前聊天和其他存档不受影响，删了不能恢复。
        </p>
        <p v-else>
          恢复后，这条之后发生的
          {{ selectedArchive?.later_turns }}
          轮对话不再参与回复。聊天记录不会被删掉，但不会再接在这一条上。
        </p>
        <p v-if="error" role="alert" class="status-banner">{{ error }}</p>
        <button
          v-if="confirmation === 'discard'"
          class="button danger progress-confirm-main"
          type="button"
          :disabled="busy"
          @click="confirmDiscard"
        >
          放弃改动</button
        ><template v-else-if="confirmation === 'close'"
          ><button
            class="button primary progress-confirm-main"
            type="button"
            :disabled="cannotSave"
            @click="act('state', true)"
          >
            保存并关闭</button
          ><button
            class="button danger progress-confirm-main"
            type="button"
            :disabled="busy"
            @click="abandonClose"
          >
            放弃并关闭</button
        ></template
        ><button
          v-else-if="confirmation === 'delete'"
          class="button danger progress-confirm-main"
          type="button"
          :disabled="unavailable"
          @click="act('delete')"
        >
          确认删除</button
        ><button
          v-else
          class="button primary progress-confirm-main"
          type="button"
          :disabled="unavailable"
          @click="act('restore')"
        >
          确认恢复
        </button>
        <button
          class="progress-link"
          type="button"
          :disabled="busy"
          @click="cancelConfirm"
        >
          取消
        </button>
      </section>
    </div></Teleport
  >
</template>

<style scoped>
.progress-row.drawer-row > .progress-chevron {
  transition: transform 200ms var(--ease-out);
}
.progress-row[aria-expanded='true'] > .progress-chevron {
  transform: rotate(180deg);
}
.progress-unsaved {
  display: flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  font: 400 var(--text-12)/1.4 var(--serif);
  color: var(--muted);
}
.progress-unsaved i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--danger-text);
}
.progress-count {
  font-size: var(--text-12);
  font-variant-numeric: tabular-nums;
}
.session-state.progress-body {
  padding: 2px 0 20px;
  min-width: 0;
  font: 400 var(--text-13)/1.85 var(--serif);
}
.session-state .progress-block h3,
.session-state .progress-heading,
.session-state .progress-heading label {
  margin: 0;
  font: 400 var(--text-12)/1.7 var(--serif);
  color: var(--muted);
}
.session-state p {
  margin: 0;
}
.session-state .progress-block {
  display: block;
  margin: 0 0 13px;
}
.session-state .progress-editor .progress-block {
  margin-bottom: 22px;
}
.session-state .progress-editor .progress-heading :is(h3, label) {
  font: 500 var(--text-15)/1.7 var(--serif);
  color: var(--ink);
}
.progress-heading {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 5px;
  margin-bottom: 6px !important;
}
.progress-heading > span,
.progress-budget > span {
  font-variant-numeric: tabular-nums;
}
.session-state .progress-hint {
  color: var(--muted);
  font: 400 var(--text-13)/1.7 var(--serif);
  margin: 0 0 14px;
  overflow-wrap: anywhere;
}
.session-state .progress-note-preview {
  font: 400 var(--text-13)/1.85 var(--serif);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  overflow: hidden;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 6;
}
.session-state :is(input, textarea, select) {
  font: 400 var(--text-13)/1.6 var(--serif);
  min-width: 0;
  border-radius: 13px;
}
.session-state .progress-note {
  min-height: 96px;
  resize: none;
  display: block;
  width: 100%;
  padding: 10px 12px;
  line-height: 1.85;
}
.progress-budget {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin: 8px 0;
  color: var(--muted);
  font-size: var(--text-12);
}
.progress-meter {
  flex: 1;
  min-width: 30px;
  height: 3px;
  background: var(--line);
  overflow: hidden;
}
.progress-meter i {
  display: block;
  height: 100%;
  background: var(--accent);
}
.progress-budget.hot,
.session-state .progress-warning {
  color: var(--danger-text);
}
.progress-budget.hot .progress-meter i {
  background: var(--danger-text);
}
.progress-todos,
.progress-archives {
  padding: 0;
  margin: 0;
  list-style: none;
}
.progress-todos li {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 30px;
  margin: 4px 0;
}
.progress-todos li > span:last-child {
  min-width: 0;
  overflow-wrap: anywhere;
}
.progress-todos li.done > span:last-child,
.progress-todos li.done input {
  text-decoration: line-through;
  color: var(--muted);
}
.progress-editor .progress-todos li {
  padding: 2px 4px 2px 8px;
  border-radius: 13px;
  background: var(--surface);
}
.progress-editor .todo-circle {
  width: 16px;
  height: 16px;
}
.progress-todos input {
  flex: 1;
  width: 0;
  padding: 4px 0;
  border: 0;
  background: transparent;
}
.todo-circle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 14px;
  height: 14px;
  border: 1.4px solid var(--muted);
  border-radius: 50%;
}
.session-state .todo-circle > svg {
  width: 12px;
  height: 12px;
}
.session-state .todo-remove > svg,
.session-state .progress-add > svg,
.session-state .progress-save-state > svg {
  width: 14px;
  height: 14px;
  flex: none;
}
.todo-circle.checked {
  background: var(--accent);
  border-color: var(--accent);
  color: white;
}
.todo-toggle,
.todo-remove {
  display: grid;
  place-items: center;
  flex: none;
  min-width: 24px;
  min-height: 30px;
  padding: 0;
  border: 0;
  background: transparent;
}
.todo-remove {
  color: var(--muted);
}
.todo-remove:hover {
  color: var(--danger-text);
}
.progress-link {
  border: 0;
  background: transparent;
  color: var(--accent);
  padding: 8px 0;
  min-height: 36px;
  font: 400 var(--text-13)/1.6 var(--serif);
}
.progress-add {
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.progress-discard {
  display: block;
  margin: 5px auto 0;
  color: var(--muted);
}
.progress-variable-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.progress-variable-tags > span {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 5px;
  max-width: 100%;
  overflow-wrap: anywhere;
  background: var(--soft);
  padding: 3px 9px;
  border-radius: 999px;
  font: 400 var(--text-12)/1.7 var(--serif);
}
.progress-variable-tags b {
  font-weight: 500;
}
.progress-variables {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 2px;
}
.progress-variable {
  min-width: 0;
  display: flex;
  align-items: center;
  min-height: 30px;
  gap: 5px;
}
.variable-name {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 0 5px;
  overflow-wrap: anywhere;
  font: 400 var(--text-12)/1.4 var(--serif);
}
.variable-name b {
  font-weight: 500;
}
.variable-name em {
  font-style: normal;
  color: var(--muted);
}
.session-state .progress-variable :is(input, select) {
  flex: none;
  width: 74px;
  height: 30px;
  padding: 0 5px;
  text-align: center;
}
.session-state .progress-variable textarea {
  box-sizing: border-box;
  flex: 0 1 60%;
  min-width: 0;
  max-width: 100%;
  min-height: 36px;
  resize: vertical;
}
.session-state .progress-save-state {
  display: flex;
  align-items: center;
  gap: 5px;
  margin: 12px 0 8px;
  font: 400 var(--text-12)/1.7 var(--serif);
  color: var(--muted);
}
.session-state .progress-save-state.progress-warning {
  color: var(--danger-text);
}
.session-state .progress-main.button {
  width: 100%;
  min-height: 36px;
  height: auto;
  padding: 6px 8px;
  border-radius: 11px;
  font: 500 var(--text-15)/1.6 var(--serif);
}
.progress-new-archive {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 12px 0 8px;
}
.progress-new-archive input {
  flex: 1 1 90px;
  width: 0;
  min-height: 36px;
  padding: 0 12px;
}
.session-state .progress-new-archive .button {
  min-height: 36px;
  border-radius: 11px;
  padding: 0 12px;
  font: 500 var(--text-15)/1.6 var(--serif);
}
.session-state .button:disabled {
  opacity: 1;
  color: var(--muted);
  background: var(--surface);
  background-image: none;
  box-shadow: none;
  transform: none;
}
.progress-partial {
  padding: 8px;
  margin-block: 8px;
  background: color-mix(in srgb, var(--danger-text) 8%, transparent);
  border-radius: 13px;
  font-size: var(--text-12);
}
.progress-archives {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}
.progress-archive {
  padding: 11px 11px 9px;
  margin: 0;
  border: 0.75px solid var(--line);
  border-radius: 18px;
  background: var(--surface);
}
.archive-heading {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 3px 8px;
  font-size: var(--text-12);
}
.archive-heading b {
  font-size: var(--text-13);
  font-weight: 500;
  overflow-wrap: anywhere;
}
.archive-heading time {
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.progress-archive > p {
  font-size: var(--text-12);
  color: var(--muted);
}
.archive-actions {
  display: flex;
  gap: 6px;
  margin-top: 8px;
}
.archive-actions > :first-child {
  margin-right: auto;
}
.archive-chip {
  min-height: 26px;
  padding: 0 10px;
  border: 0;
  border-radius: 999px;
  background: var(--soft);
  color: var(--ink);
  font: 400 var(--text-12)/1.6 var(--serif);
}
.archive-chip.delete {
  color: hsl(from var(--danger-text) h s calc(l - 4));
}
html[data-theme='dark'] .archive-chip.delete {
  color: hsl(from var(--danger-text) h s calc(l + 4));
}
.progress-confirm.dialog {
  width: min(90%, 420px);
  border-radius: 23px;
  display: grid;
  gap: 12px;
}
.progress-confirm h2 {
  margin: 0;
  font: 500 var(--text-17)/1.5 var(--serif);
}
.progress-confirm p {
  margin: 0;
  font: 400 var(--text-13)/1.85 var(--serif);
  overflow-wrap: anywhere;
}
.progress-confirm .progress-confirm-main {
  width: 100%;
  min-height: 36px;
  border-radius: 11px;
  font-size: var(--text-13);
}
@media (prefers-reduced-motion: reduce) {
  .progress-chevron {
    transition: none;
  }
}
</style>
