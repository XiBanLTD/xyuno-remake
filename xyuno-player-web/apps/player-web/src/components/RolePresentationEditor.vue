<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import {
  ChevronDown,
  Eye,
  ImagePlus,
  RotateCcw,
  Sparkles,
  X,
} from '@lucide/vue';
import type { RoleCard } from '../../../../packages/contracts/types';
import { app, previewRolePresentation, uploadPortrait } from '../../../../packages/web-shared/src/store';
import RolePresentationFrame from '../../../../packages/web-shared/src/components/RolePresentationFrame.vue';
import {
  inspectPresentation,
  presentationInitialValues,
  type PresentationDiagnostic,
} from '../../../../packages/contracts/runtime/role-presentation.mjs';
import '../styles/role-presentation-editor.css';
import {
  characterNameOf,
  isMultiCharacterCard,
  applyDisplayRules,
} from '../../../../packages/contracts/runtime/character-contract.mjs';

const props = defineProps<{
  role: RoleCard;
  variablesText: string;
  variablesError: string;
  busy: boolean;
}>();
const emit = defineEmits<{ 'uploading-change': [value: boolean] }>();
const roleName = computed(() => characterNameOf(props.role));
type Field = 'before' | 'after' | 'showcase' | 'css';
const fields: Array<{ key: Field; name: string; description: string }> = [
  {
    key: 'before',
    name: '前置场景栏',
    description:
      'HTML · 显示在每条角色回复之前，用来呈现场景、时间或地点等状态。',
  },
  {
    key: 'after',
    name: '后置状态栏',
    description: 'HTML · 显示在每条角色回复之后，用来呈现本轮回复后的状态。',
  },
  {
    key: 'showcase',
    name: '静态展示卡',
    description: 'HTML · 在会话开始处展示一次，变量使用初始值，不随会话变化。',
  },
  {
    key: 'css',
    name: '美化样式',
    description: 'CSS · 使用 xyuno 选择器美化正文、卡片与当前作品的会话外壳，不影响其他作品。',
  },
];
const selected = ref<Field>('before');
const expanded = ref(false);
const editor = ref<HTMLTextAreaElement | null>(null);
const section = ref<HTMLDetailsElement | null>(null);
const pendingGenerate = ref<'before' | 'after' | null>(null);
const field = computed(() =>
  fields.find((item) => item.key === selected.value)!,
);
const content = computed(() => props.role.presentation?.[selected.value] || '');
const uploadingImage = ref(false);
const imageError = ref('');
const imageInput = ref<HTMLInputElement>();
const shell = computed(
  () =>
    props.role.presentation?.shell ||
    (props.role.presentation?.version === 2 ? 'none' : 'panel'),
);
function setShell(value: string) {
  if (props.busy || (value !== 'none' && value !== 'panel')) return;
  props.role.presentation = {
    ...props.role.presentation,
    version: 2,
    shell: value,
  };
}
async function insertImage(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || props.busy || uploadingImage.value || selected.value === 'css')
    return;
  const roleId = props.role.id,
    owner = app.key,
    field = selected.value;
  const source = props.role.presentation?.[field] || '';
  const start = editor.value?.selectionStart ?? source.length;
  const end = editor.value?.selectionEnd ?? start;
  uploadingImage.value = true;
  emit('uploading-change', true);
  imageError.value = '';
  try {
    const asset = await uploadPortrait(file);
    if (!active || props.role.id !== roleId || app.key !== owner) return;
    if (!asset.id.startsWith('asset_'))
      throw new Error('当前账号暂不支持展示图片。');
    const markup = `<img data-asset-id="${escapeHtml(asset.id)}" alt="${escapeHtml(file.name.replace(/\.[^.]+$/, '').slice(0, 100))}" style="max-width:100%;height:auto;object-fit:cover">`;
    const current = props.role.presentation?.[field] || '';
    props.role.presentation = {
      ...props.role.presentation,
      [field]:
        current === source
          ? source.slice(0, start) + markup + source.slice(end)
          : current + '\n' + markup,
    };
  } catch (error) {
    if (active && props.role.id === roleId && app.key === owner)
      imageError.value = (error as Error).message;
  } finally {
    uploadingImage.value = false;
    if (active) emit('uploading-change', false);
  }
}
const variables = computed<RoleCard['variables'] | null>(() => {
  if (props.variablesError) return null;
  try {
    const parsed: unknown = JSON.parse(props.variablesText || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return null;
    return parsed as RoleCard['variables'];
  } catch {
    return null;
  }
});
const variablesProblem = computed(
  () =>
    props.variablesError ||
    (variables.value === null
      ? '变量定义不是有效的 JSON 对象，请修正后再预览。'
      : ''),
);
const variableEntries = computed(() => Object.entries(variables.value || {}));
const inspection = computed(() =>
  inspectPresentation(props.role.presentation, variables.value || {}),
);
const verification = ref<{
  valid: boolean;
  source: 'local' | 'server';
  diagnostics: PresentationDiagnostic[];
} | null>(null);
const verificationBusy = ref(false);
const verificationError = ref('');
const diagnostics = computed(() =>
  variablesProblem.value
    ? []
    : [
        ...inspection.value.diagnostics,
        ...(verification.value?.diagnostics || []),
      ].filter(
        (item, index, all) =>
          all.findIndex(
            (other) =>
              other.code === item.code &&
              other.path === item.path &&
              other.message === item.message,
          ) === index,
      ),
);
const errorCount = computed(
  () => diagnostics.value.filter((item) => item.level === 'error').length,
);
const filledCount = computed(
  () =>
    fields.filter((item) => props.role.presentation?.[item.key]?.trim()).length,
);
const token = (key: string) => `{{${key}}}`;
function updateContent(value: string) {
  if (props.busy) return;
  props.role.presentation = {
    ...props.role.presentation,
    [selected.value]: value,
  };
  pendingGenerate.value = null;
}
async function insertToken(key: string) {
  if (props.busy || selected.value === 'css') return;
  const target = editor.value;
  const start = target?.selectionStart ?? content.value.length;
  const end = target?.selectionEnd ?? start;
  const insertion = token(key);
  updateContent(
    content.value.slice(0, start) + insertion + content.value.slice(end),
  );
  await nextTick();
  editor.value?.focus();
  editor.value?.setSelectionRange(
    start + insertion.length,
    start + insertion.length,
  );
}
const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        character
      ]!,
  );
function generateTemplate(target: 'before' | 'after', confirmed = false) {
  if (props.busy || variablesProblem.value || !variableEntries.value.length)
    return;
  if (props.role.presentation?.[target]?.trim() && !confirmed) {
    pendingGenerate.value = target;
    return;
  }
  const rows = variableEntries.value.map(
    ([key, definition]) =>
      `  <div><dt>${escapeHtml(definition.label || key)}</dt><dd>${token(key)}</dd></div>`,
  );
  props.role.presentation = {
    ...props.role.presentation,
    [target]: `<dl class="xyuno-panel">\n${rows.join('\n')}\n</dl>`,
  };
  selected.value = target;
  pendingGenerate.value = null;
}

const previewOpen = ref(false);
const previewChecked = ref(false);
const sampleReply = ref('');
const displayedReply = computed(() =>
  applyDisplayRules(sampleReply.value, props.role.displayRules),
);
const sampleStateText = ref('{}');
const sampleStateDirty = ref(false);
const showBefore = ref(true);
const showAfter = ref(true);
const showShowcase = ref(true);
const showStyles = ref(true);
const previewDark = ref(false);
const viewport = ref<'wide' | 'narrow'>('wide');
const initialValues = computed(() =>
  presentationInitialValues(variables.value || {}),
);
function resetState() {
  sampleStateText.value = JSON.stringify(initialValues.value, null, 2);
  sampleStateDirty.value = false;
}
function showSemanticSample() {
  sampleReply.value = `<scene>傍晚 · 书屋</scene>\n<narration>窗边的光慢慢暗下来。</narration>\n<message speaker="${escapeHtml(roleName.value || '馆员')}">要一起读一会儿书吗？</message>\n<emphasize>一封信从书页间落下。</emphasize>\n<status>当前地点：书屋</status>`;
}
watch(
  () => props.role.id,
  () => {
    expanded.value = false;
    previewOpen.value = false;
    previewChecked.value = false;
    pendingGenerate.value = null;
    sampleReply.value =
      props.role.opening || '这里是仅用于查看排版的示例回复。';
    resetState();
  },
  { immediate: true },
);
watch(
  () => props.variablesText,
  () => {
    if (!sampleStateDirty.value && !variablesProblem.value) resetState();
  },
);
watch(
  () => props.role.opening,
  (value, previous) => {
    // Follow edits to the opening until the author deliberately replaces the
    // preview sample. Switching editor panels must not preview a stale opening.
    if (
      !sampleReply.value ||
      sampleReply.value === previous ||
      sampleReply.value === '这里是仅用于查看排版的示例回复。'
    )
      sampleReply.value = value || '这里是仅用于查看排版的示例回复。';
  },
);
const sampleState = computed<{
  values: Record<string, unknown>;
  error: string;
}>(() => {
  try {
    const parsed: unknown = JSON.parse(sampleStateText.value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error('示例状态必须是 JSON 对象。');
    const values = parsed as Record<string, unknown>;
    for (const [key, value] of Object.entries(values)) {
      const definition = Object.hasOwn(variables.value || {}, key)
        ? variables.value?.[key]
        : undefined;
      if (!definition)
        throw new Error(
          `示例状态包含未定义的变量：${key}。请移除它，或点击「恢复初始状态」。`,
        );
      const type = definition.type || 'string';
      const valid =
        type === 'number'
          ? typeof value === 'number' && Number.isFinite(value)
          : type === 'integer'
            ? Number.isSafeInteger(value)
            : type === 'boolean'
              ? typeof value === 'boolean'
              : typeof value === 'string';
      if (!valid) throw new Error(`示例状态 ${key} 需要 ${type} 类型的值。`);
      if (
        definition.enum &&
        !definition.enum.includes(value as string | number | boolean)
      )
        throw new Error(`示例状态 ${key} 不在允许的选项中。`);
      if (
        typeof value === 'number' &&
        ((definition.min !== undefined && value < definition.min) ||
          (definition.max !== undefined && value > definition.max))
      )
        throw new Error(`示例状态 ${key} 超出变量允许的范围。`);
    }
    return { values, error: '' };
  } catch (error) {
    return {
      values: {},
      error:
        error instanceof SyntaxError
          ? '示例状态 JSON 格式有误，请修正后继续预览。'
          : (error as Error).message,
    };
  }
});
const previewProblem = computed(
  () =>
    variablesProblem.value ||
    sampleState.value.error ||
    (!inspection.value.valid
      ? '展示模板尚未通过校验，请先修正校验结果中标出的错误。'
      : '') ||
    (verification.value?.valid === false
      ? '模板检查未通过，请根据提示调整。'
      : ''),
);
const verificationSource = computed(() =>
  JSON.stringify({
    roleId: props.role.id,
    presentation: props.role.presentation,
    variables: props.variablesText,
    character: roleName.value,
    values: sampleStateText.value,
    text: displayedReply.value,
  }),
);
let verificationVersion = 0;
let active = true;
watch(
  verificationSource,
  () => {
    verificationVersion += 1;
    verification.value = null;
    verificationBusy.value = false;
    verificationError.value = '';
  },
  { flush: 'sync' },
);
onBeforeUnmount(() => {
  active = false;
  if (uploadingImage.value) emit('uploading-change', false);
  verificationVersion += 1;
});
async function openPreview() {
  if (props.busy || verificationBusy.value) return;
  expanded.value = true;
  previewOpen.value = true;
  previewChecked.value = true;
  verification.value = null;
  verificationError.value = '';
  await nextTick();
  section.value?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (!active || props.busy || previewProblem.value) return;
  const version = ++verificationVersion;
  verificationBusy.value = true;
  try {
    const result = await previewRolePresentation({
      presentation: props.role.presentation,
      variables: variables.value || {},
      values: sampleState.value.values,
      character: roleName.value,
      text: displayedReply.value,
    });
    if (!active || version !== verificationVersion) return;
    verification.value = {
      valid: result.valid,
      source: result.source,
      diagnostics: result.diagnostics || [],
    };
  } catch (error) {
    if (active && version === verificationVersion)
      verificationError.value = `模板检查未完成：${(error as Error).message} 仍可查看预览效果。`;
  } finally {
    if (active && version === verificationVersion)
      verificationBusy.value = false;
  }
}
defineExpose({ openPreview });
</script>

<template>
  <details
    ref="section"
    class="glass advanced-section presentation-editor"
    :open="expanded"
    @toggle="expanded = ($event.target as HTMLDetailsElement).open"
  >
    <summary>
      <span
        ><Sparkles :size="17" aria-hidden="true" /><span>前后置展示与美化</span
        ><small>{{
          filledCount ? `${filledCount} 项已填写` : '可选'
        }}</small></span
      >
      <span
        ><small v-if="errorCount" class="presentation-error-count"
          >{{ errorCount }} 处待修正</small
        ><ChevronDown :size="17" aria-hidden="true"
      /></span>
    </summary>
    <div class="presentation-editor-body">
      <p class="advanced-description">
        为回复添加场景栏、状态栏或角色展示卡。HTML 和 CSS
        只改变展示效果；角色如何回复，请在「提示词」中设置。
      </p>
      <label class="field presentation-shell">
        <span>展示外壳</span>
        <select
          :value="shell"
          :disabled="busy"
          @change="setShell(($event.target as HTMLSelectElement).value)"
        >
          <option value="none">无外壳 · 使用自己的美化样式</option>
          <option value="panel">面板 · 使用主题背景与边框</option>
        </select>
      </label>
      <div
        class="presentation-field-tabs"
        role="group"
        aria-label="展示内容编辑"
      >
        <button
          v-for="item in fields"
          :key="item.key"
          type="button"
          :class="{ active: selected === item.key }"
          :aria-pressed="selected === item.key"
          :disabled="busy"
          @click="
            selected = item.key;
            pendingGenerate = null;
          "
        >
          {{ item.name
          }}<span
            v-if="role.presentation?.[item.key]?.trim()"
            aria-label="已填写"
            >·</span
          >
        </button>
      </div>
      <div class="presentation-field-description">
        <strong>{{ field.name }}</strong>
        <p class="advanced-help">{{ field.description }}</p>
      </div>
      <label class="field">
        <span class="advanced-sr-only"
          >{{ field.name }}{{ selected === 'css' ? ' CSS' : ' HTML' }}</span
        >
        <textarea
          ref="editor"
          :value="content"
          :aria-label="field.name + (selected === 'css' ? ' CSS' : ' HTML')"
          :aria-invalid="
            diagnostics.some(
              (item) => item.level === 'error' && item.path.includes(selected),
            )
          "
          rows="9"
          spellcheck="false"
          class="advanced-json presentation-source"
          :placeholder="
            selected === 'css'
              ? '.xyuno-message { padding: 16px; border-radius: 13px; }'
              : '输入 HTML；也可从下方选择变量，插入到标签之间。'
          "
          :disabled="busy"
          @input="updateContent(($event.target as HTMLTextAreaElement).value)"
        />
      </label>
      <div class="presentation-source-actions">
        <span class="advanced-help"
          >{{ content.length.toLocaleString() }} 字符</span
        ><button
          v-if="selected !== 'css'"
          type="button"
          class="button quiet"
          :disabled="busy || uploadingImage"
          @click="imageInput?.click()"
        >
          <ImagePlus :size="13" />{{
            uploadingImage ? '正在上传' : '上传并插入图片'
          }}</button
        ><button
          type="button"
          class="button quiet"
          :disabled="busy || !content"
          @click="updateContent('')"
        >
          <X :size="13" />清空本项
        </button>
      </div>
      <input
        ref="imageInput"
        class="advanced-sr-only"
        type="file"
        aria-label="上传展示图片"
        accept="image/png,image/jpeg,image/webp"
        @change="insertImage"
      />
      <p v-if="imageError" class="advanced-error" role="alert">
        {{ imageError }}
      </p>
      <p v-if="selected !== 'css'" class="advanced-help">
        图片支持 5 MB 以内的 PNG、JPEG、WebP，保存后可随作品分享。
      </p>
      <div v-if="selected !== 'css'" class="presentation-tokens">
        <p class="advanced-help">
          在文本位置插入占位符；不支持属性、样式中的变量或
          JavaScript。角色名使用 {{ token('char') }}。
        </p>
        <div class="advanced-chips" role="group" aria-label="插入展示变量">
          <button
            type="button"
            class="advanced-chip"
            :disabled="busy"
            @click="insertToken('char')"
          >
            角色名 {{ token('char') }}
          </button>
          <button
            v-for="[key, definition] in variableEntries"
            :key="key"
            type="button"
            class="advanced-chip"
            :title="definition.description || key"
            :disabled="busy || !!variablesProblem"
            @click="insertToken(key)"
          >
            {{ definition.label || key }} {{ token(key) }}
          </button>
        </div>
      </div>
      <p v-else class="advanced-help">
        使用 xyuno 类名或锚点编写样式。固定定位仅在卡片沙盒保留；页面样式限制层级。外链资源仅在正式会话沙盒开放，预览保留来源限制。
      </p>
      <div class="presentation-generation">
        <div>
          <strong>从玩法变量创建基础模板</strong>
          <p class="advanced-help">
            使用当前已声明的全部变量，只在点击后填入所选展示栏。
          </p>
        </div>
        <div class="presentation-actions">
          <button
            type="button"
            class="button"
            :disabled="busy || !!variablesProblem || !variableEntries.length"
            @click="generateTemplate('before')"
          >
            生成前置场景栏</button
          ><button
            type="button"
            class="button"
            :disabled="busy || !!variablesProblem || !variableEntries.length"
            @click="generateTemplate('after')"
          >
            生成后置状态栏
          </button>
        </div>
        <p
          v-if="!variableEntries.length && !variablesProblem"
          class="advanced-help"
        >
          先在「玩法变量」中定义状态，再生成基础模板。
        </p>
        <div v-if="pendingGenerate" class="presentation-replace" role="alert">
          <p>
            {{
              pendingGenerate === 'before' ? '前置场景栏' : '后置状态栏'
            }}已有内容，替换后将使用当前变量重新生成。
          </p>
          <div class="presentation-actions">
            <button
              type="button"
              class="button"
              :disabled="busy"
              @click="generateTemplate(pendingGenerate!, true)"
            >
              确认替换</button
            ><button
              type="button"
              class="button quiet"
              @click="pendingGenerate = null"
            >
              保留原内容
            </button>
          </div>
        </div>
      </div>
      <p v-if="variablesProblem" class="advanced-error" role="alert">
        {{ variablesProblem }} 展示预览已暂停，不会沿用之前的变量。
      </p>
      <ul
        v-if="diagnostics.length"
        class="presentation-diagnostics"
        aria-label="展示模板校验结果"
      >
        <li
          v-for="(item, index) in diagnostics"
          :key="`${item.code}:${item.path}:${index}`"
          :class="item.level"
          :role="item.level === 'error' ? 'alert' : undefined"
        >
          <strong
            >{{ item.level === 'error' ? '需修正' : '提醒' }} ·
            {{ item.path }}</strong
          ><span>{{ item.message }}</span>
        </li>
      </ul>
      <div class="presentation-preview-toolbar">
        <button
          type="button"
          class="button primary"
          :disabled="busy || verificationBusy"
          @click="openPreview"
        >
          <Eye :size="15" />{{
            verificationBusy ? '正在校验' : '校验并预览'
          }}</button
        ><button
          v-if="previewOpen"
          type="button"
          class="button quiet"
          @click="previewOpen = false"
        >
          关闭预览</button
        ><span
          v-if="
            previewChecked &&
            !previewProblem &&
            !diagnostics.length &&
            !verificationBusy
          "
          class="advanced-help"
          role="status"
          >{{
            verification?.source === 'server' ? '模板检查通过' : '预览检查通过'
          }}</span
        >
      </div>
      <p v-if="verificationError" class="advanced-error" role="alert">
        {{ verificationError }}
      </p>
      <section
        v-if="previewOpen"
        class="presentation-preview-workspace"
        aria-label="展示效果预览"
      >
        <div class="advanced-group-heading">
          <h3>展示预览</h3>
          <span>仅当前编辑页</span>
        </div>
        <p class="advanced-help">
          调整示例回复和状态，查看展示效果；不会改变角色初始设定或聊天记录。
        </p>
        <label class="field"
          >示例回复<textarea
            v-model="sampleReply"
            rows="3"
            :disabled="busy"
            maxlength="8000"
            placeholder="输入用于查看排版的回复文本"
          />
        </label>
        <button
          v-if="role.presentation?.version === 2"
          type="button"
          class="button quiet"
          :disabled="busy"
          @click="showSemanticSample"
        >
          查看正文分段示例
        </button>
        <div class="presentation-state-heading">
          <label for="presentation-sample-state">示例状态 JSON</label
          ><button
            type="button"
            class="button quiet"
            :disabled="busy || !!variablesProblem"
            @click="resetState"
          >
            <RotateCcw :size="13" />恢复初始状态
          </button>
        </div>
        <textarea
          id="presentation-sample-state"
          :value="sampleStateText"
          rows="5"
          class="advanced-json presentation-source"
          spellcheck="false"
          :aria-invalid="!!sampleState.error"
          :disabled="busy || !!variablesProblem"
          @input="
            sampleStateText = ($event.target as HTMLTextAreaElement).value;
            sampleStateDirty = true;
          "
        />
        <fieldset class="presentation-visibility" :disabled="busy">
          <legend>预览显示</legend>
          <label><input v-model="showBefore" type="checkbox" />前置场景栏</label
          ><label><input v-model="showAfter" type="checkbox" />后置状态栏</label
          ><label><input v-model="showShowcase" type="checkbox" />展示卡</label
          ><label><input v-model="showStyles" type="checkbox" />美化样式</label
          ><label
            ><input v-model="previewDark" type="checkbox" />深色背景</label
          >
        </fieldset>
        <div class="presentation-viewport" role="group" aria-label="预览宽度">
          <button
            type="button"
            :class="{ active: viewport === 'wide' }"
            :aria-pressed="viewport === 'wide'"
            @click="viewport = 'wide'"
          >
            自适应</button
          ><button
            type="button"
            :class="{ active: viewport === 'narrow' }"
            :aria-pressed="viewport === 'narrow'"
            @click="viewport = 'narrow'"
          >
            手机宽度
          </button>
        </div>
        <p v-if="previewProblem" class="advanced-error" role="alert">
          {{ previewProblem }}
        </p>
        <div
          v-else
          class="presentation-preview-canvas"
          :class="{ narrow: viewport === 'narrow', dark: previewDark }"
        >
          <template v-if="showShowcase && role.presentation?.showcase?.trim()">
            <p class="presentation-frame-caption">静态展示卡 · 变量初始值</p>
            <RolePresentationFrame
              :presentation="role.presentation"
              :cover-asset-id="role.imageId"
              :avatar-asset-id="role.artwork?.avatar?.imageId || role.imageId"
              :variables="variables || {}"
              :values="initialValues"
              :character="roleName"
              :before="false"
              :after="false"
              :showcase="true"
              :styles="showStyles"
              :dark="previewDark"
              title="角色静态展示卡预览"
            />
          </template>
          <p class="presentation-frame-caption">对话展示 · 临时示例状态</p>
          <RolePresentationFrame
            :presentation="role.presentation"
            :cover-asset-id="role.imageId"
            :avatar-asset-id="role.artwork?.avatar?.imageId || role.imageId"
            :variables="variables || {}"
            :values="sampleState.values"
            :character="roleName"
            :multi-character="isMultiCharacterCard(role)"
            :text="displayedReply"
            :before="showBefore"
            :after="showAfter"
            :showcase="false"
            :styles="showStyles"
            :dark="previewDark"
            title="角色展示模板预览"
          />
        </div>
        <p class="advanced-help">
          前置场景栏 → 示例回复 →
          后置状态栏。展示卡在会话开始处展示一次，使用变量初始值。
        </p>
      </section>
    </div>
  </details>
</template>
