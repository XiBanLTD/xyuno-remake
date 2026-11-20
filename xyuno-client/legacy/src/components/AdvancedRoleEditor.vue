<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import {
  ChevronDown,
  Eye,
  Volume2,
  Plus,
} from '@lucide/vue';
import type { RoleCard } from '../types';
import { type PublicationVisibility } from '../services/publication-visibility';
import AuthoringAgeStepper from './AuthoringAgeStepper.vue';
import AuthoringVoicePicker from './AuthoringVoicePicker.vue';
import { protagonistVoiceEnabled } from '../services/authoring-features';
import SupportingRoleDelete from './SupportingRoleDelete.vue';
import StoryBackgroundEditor from './StoryBackgroundEditor.vue';
import ConversationPreview from './ConversationPreview.vue';
import { compileStatusBars, validateRoleVariables } from '../services/status-bar-source';
import { authoringSplitPrompt } from './authoring-split-prompt';
import { inspect as inspectStylePlacement, STYLE_PLACEMENT_MESSAGE } from '../services/status-bar-rules';
import { authoringCopy } from './authoring-copy';
import * as store from '../store';
import { inspectPresentation } from '../../shared/role-presentation.mjs';
import RoleArtworkEditor from './RoleArtworkEditor.vue';
import WorkPublishingFields from './WorkPublishingFields.vue';
import AuthoringDisplayIntro from './AuthoringDisplayIntro.vue';
import AuthoringFooter from './AuthoringFooter.vue';
import HelpHint from './HelpHint.vue';
import AuthoringBudget from './AuthoringBudget.vue';
import PureChatModeControl from './PureChatModeControl.vue';
import Prose from './Prose.vue';
import RolePresentationFrame from './RolePresentationFrame.vue';
import { CHARACTER_CARD_LIMIT, statusBarSource } from '../../shared/work-budget.mjs';
import { authoringBreakdown as characterCardBreakdown } from '../services/authoring-budget';
import {
  characterNameOf,
  validateCharacterExtras,
} from '../../shared/character-contract.mjs';
import {
  STYLE_PRESETS,
} from '../../shared/authoring-templates.mjs';
import {
  validateContextPolicy,
} from '../../shared/context-policy.mjs';
import '../styles/advanced-studio.css';
import '../styles/advanced-v45.css';
import '../styles/advanced-steps.css';
import '../styles/creation-display.css';

const props = defineProps<{
  role: RoleCard;
  visibility?: PublicationVisibility;
  page: string;
  configurations: Array<{
    id: string;
    name?: string;
    voice?: string;
    available: boolean;
  }>;
  variablesText: string;
  variablesError: string;
  cardLength: number;
  busy: boolean;
  draftStatus: string;
}>();
function updateReplyParameter(field: 'recentMessages' | 'maxInput' | 'summaryTrigger', event: Event) {
  const raw = (event.target as HTMLInputElement).value;
  const policy = { ...props.role.contextPolicy };
  if (!raw) delete policy[field];
  else policy[field] = Number(raw);
  props.role.contextPolicy = Object.keys(policy).length ? policy : undefined;
}
const emit = defineEmits<{
  navigate: [page: string];
  save: [chat: boolean];
  draft: [];
  upload: [event: Event, crop?: boolean];
  'presentation-uploading': [value: boolean];
  'update:variablesText': [value: string];
  'update:visibility': [value: PublicationVisibility];
}>();

const steps = [
  { page: 'createProBasic', name: '展示信息' },
  { page: 'createProSetting', name: '角色设定' },
  { page: 'createProStory', name: '故事设定' },
];
const activePage = computed(() =>
  props.page === 'createPro' ? 'createProBasic' : props.page === 'createProModel' ? 'createProStory' : props.page,
);
const roleName = computed(() => characterNameOf(props.role));
const visibility = computed({
  get: () => props.visibility ?? 'private',
  set: (value: PublicationVisibility) => emit('update:visibility', value),
});
const artworkEditor = ref<InstanceType<typeof RoleArtworkEditor>>();
const nameInput = ref<HTMLInputElement>();
const nameError = ref('');
const codeHelpOpen = ref(false), codeHelpTrigger = ref<HTMLElement>();
const displayStep = computed(() => activePage.value === 'createProBasic');
// Model-facing authoring fields share the same persisted work contract.
const characterAge = computed({ get: () => props.role.age ?? 18, set: value => { props.role.age = value; } });
const outputRules = computed({ get: () => props.role.outputRules || '', set: value => { props.role.outputRules = value; } });
const storyTab = ref<'intro' | 'opening' | 'preview' | 'prompt'>(props.page === 'createProModel' ? 'prompt' : 'intro');
watch(() => props.page, value => { if (value === 'createProModel') storyTab.value = 'prompt'; });
const storyTabs = [
  { key: 'intro', name: '会话窗' },
  { key: 'opening', name: '开场白' },
  { key: 'preview', name: '沙盒预览' },
  { key: 'prompt', name: '提示词' },
] as const;
const characterProfileText = computed({
  get: () => [props.role.identity, props.role.personality].filter(Boolean).join('\n\n'),
  set: (value: string) => {
    props.role.identity = value;
    props.role.personality = '';
  },
});
const storyShowcase = computed(() => props.role.presentation?.showcase || '');
const storyCss = computed(() => props.role.presentation?.css || '');
// The editor deliberately opts in. Existing saved cards and snapshots keep
// their static behavior until their author edits/saves them again.
watch(() => props.role.id, () => {
  if (props.role.presentation?.version !== 2 || props.role.presentation?.runtime !== 'isolated')
    props.role.presentation = { ...props.role.presentation, version: 2, runtime: 'isolated' };
}, { immediate: true });
let lastValidStatusRole = { ...props.role };
watch(() => props.role.id, () => { lastValidStatusRole = { ...props.role }; });
function updatePresentationField(field: 'before' | 'after' | 'showcase' | 'css', value: string) {
  if (props.busy) return;
  if (field === 'before' || field === 'after') {
    if (props.role.statusBarMode !== 'unified') {
      const before = statusBarSource(props.role, 'before'), after = statusBarSource(props.role, 'after');
      props.role.before = before; props.role.after = after;
      props.role.statusBarMode = 'unified';
    }
    props.role[field] = value;
    try {
      const compiled = compileStatusBars(props.role, lastValidStatusRole);
      const problem = validateRoleVariables(compiled.variables);
      if (problem) throw new Error(problem);
      props.role.presentation = { ...props.role.presentation, before: compiled.before, after: compiled.after };
      emit('update:variablesText', JSON.stringify(compiled.variables, null, 2));
      lastValidStatusRole = { ...props.role };
    } catch { /* Keep the user's source and last valid state while editing. */ }
  } else props.role.presentation = { ...props.role.presentation, [field]: value };
}
const itemId = () =>
  globalThis.crypto?.randomUUID?.() ||
  `item-${Date.now()}-${Math.random().toString(36).slice(2)}`;
function addSupportingRole() {
  if (props.busy || (props.role.supportingRoles?.length || 0) >= 8) return;
  props.role.supportingRoles = [
    ...(props.role.supportingRoles || []),
    { id: itemId(), name: '', age: 18, description: '' },
  ];
}
async function copySplitPrompt() {
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(authoringSplitPrompt);
    else {
      const active = document.activeElement as HTMLElement | null;
      const input = document.createElement('textarea');
      input.value = authoringSplitPrompt; input.setAttribute('aria-hidden', 'true');
      input.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.append(input);
      try { input.select(); if (!document.execCommand('copy')) throw new Error('copy_failed'); }
      finally { input.remove(); active?.focus({ preventScroll: true }); }
    }
    store.notify('已复制');
  } catch { store.notify('复制失败，请检查浏览器剪贴板权限后重试。'); }
}
const extrasError = computed(() => {
  try {
    validateCharacterExtras(props.role);
    return '';
  } catch (error) {
    return (error as Error).message;
  }
});
const categories = computed(() => props.role.categories || []);

const contextError = computed(() => {
  try {
    validateContextPolicy(props.role.contextPolicy);
    return '';
  } catch (error) {
    return (error instanceof Error ? error.message : '请检查上下文设置。')
      .replaceAll('contextPolicy', '上下文设置')
      .replaceAll('recentTurns', '优先保留最近轮数')
      .replaceAll('compressionTrigger', '开始压缩阈值')
      .replaceAll('compressionTarget', '压缩后目标')
      .replace(/\b0\.\d+\b/g, (value) => `${Math.round(Number(value) * 100)}%`);
  }
});
const statusSourceError = computed(() => {
  try { compileStatusBars(props.role); return props.variablesError; }
  catch (error) { return (error as Error).message; }
});
type StyleField = 'opening' | 'before' | 'after';
const styleErrors = ref<Record<StyleField, string>>({ opening: '', before: '', after: '' });
function checkStyleField(field: StyleField) {
  const source = field === 'opening' ? props.role.opening : statusBarSource(props.role, field);
  styleErrors.value[field] = inspectStylePlacement(source).message;
}
const stylePlacementError = computed(() => Object.values(styleErrors.value).find(Boolean) || '');
watch(() => props.role.id, () => { styleErrors.value = { opening: '', before: '', after: '' }; });
// Studio owns final validation so a save attempt can show its precise error.
const budgetReached = computed(() => props.cardLength > CHARACTER_CARD_LIMIT);
const saveDisabled = computed(() => props.busy || budgetReached.value || backgroundUploading.value || props.role.name.length > 20 || !!statusSourceError.value || !!stylePlacementError.value || !!extrasError.value || !!contextError.value);
function save(chat: boolean) {
  if (props.busy || backgroundUploading.value) return;
  for (const field of ['opening', 'before', 'after'] as const) checkStyleField(field);
  if (stylePlacementError.value) { storyTab.value = 'opening'; emit('navigate', 'createProStory'); return; }
  attempted.value = true; validationScope.value = 'all';
  if (!props.role.name.trim() || props.role.name.length > 20) {
    nameError.value = props.role.name.trim() ? '作品名称最多 20 字，请精简后提交。' : '请填写作品名称。';
    if (!displayStep.value) emit('navigate', 'createProBasic');
    void nextTick(() => { nameInput.value?.focus(); nameInput.value?.scrollIntoView({ block: 'center' }); });
    return;
  }
  nameError.value = '';
  attempted.value = true;
  if (missingRequired.value.length) { focusIssue(missingRequired.value[0]); return; }
  if (extrasError.value || contextError.value || statusSourceError.value) {
    storyTab.value = 'opening'; emit('navigate', 'createProStory'); return;
  }
  if (budgetReached.value) return;
  emit('save', chat);
}
watch(() => props.role.name, value => { if (value.trim() && value.length <= 20) nameError.value = ''; });
function navigateStep(index: number) {
  if (!props.busy && steps[index]) emit('navigate', steps[index].page);
}
const pageSequence = [
  { page: 'createProBasic', tab: undefined },
  { page: 'createProSetting', tab: undefined },
  ...storyTabs.map(tab => ({ page: 'createProStory', tab: tab.key })),
];
const sequenceIndex = computed(() => pageSequence.findIndex(item => item.page === activePage.value && (!item.tab || item.tab === storyTab.value)));
function navigateRelative(direction: number) {
  const target = pageSequence[sequenceIndex.value + direction];
  if (!target || props.busy) return;
  if (direction > 0) {
    validationScope.value = 'page';
    const issue = missingRequired.value.find(item => item.page === activePage.value && (!item.tab || item.tab === storyTab.value));
    if (issue) { attempted.value = true; if (issue.field === 'name') nameError.value = '请填写作品名称。'; focusIssue(issue); return; }
  }
  attempted.value = false;
  if (target.tab) storyTab.value = target.tab;
  emit('navigate', target.page);
  void nextTick(() => {
    const nav = editorRoot.value?.querySelector<HTMLElement>('.advanced-steps');
    nav?.scrollIntoView({ block: 'start' });
    editorRoot.value?.querySelector<HTMLElement>('.v45-story-tabs button.active, .advanced-steps button.active')?.focus({ preventScroll: true });
  });
}
const previewTab = ref<'card' | 'opening'>('card');
const previewExpanded = ref(false);
async function showPresentationPreview() {
  storyTab.value = 'preview';
  if (props.page !== 'createProStory') emit('navigate', 'createProStory');
}
const budgetPercent = computed(() =>
  Math.min(100, Math.round((props.cardLength / CHARACTER_CARD_LIMIT) * 100)),
);

const voicePickerOpen = ref(false), voiceName = ref('');
const voiceExpanded = ref(!!props.role.voiceConfigurationId);
watch(() => props.role.id, () => {
  voiceExpanded.value = !!props.role.voiceConfigurationId;
  voicePickerOpen.value = false;
  voiceName.value = '';
});
const selectedVoiceName = computed(() => !props.role.voiceConfigurationId ? '未选择音色，声音未启用' : voiceName.value || props.configurations.map(item => ({ ...item, label: item.name || item.voice || '' })).find(item => item.id === props.role.voiceConfigurationId)?.label.replace(/cfg_\S+/g, '已选音色') || '已选音色');
function toggleVoice() {
  voiceExpanded.value = !voiceExpanded.value;
  if (!voiceExpanded.value) {
    props.role.voiceConfigurationId = '';
    voiceName.value = '';
    voicePickerOpen.value = false;
  }
}
const backgroundUploading = ref(false);
function backgroundBusy(value: boolean) { backgroundUploading.value = value; emit('presentation-uploading', value); }
const attempted = ref(false);
const validationScope = ref<'page' | 'all'>('page');
type Issue = { field: string; label: string; page: string; tab?: 'intro' | 'opening' };
const missingRequired = computed<Issue[]>(() => [
  ...(!props.role.name.trim() ? [{ field: 'name', label: '作品名称', page: 'createProBasic' }] : []),
  ...(!props.role.characterName?.trim() ? [{ field: 'characterName', label: '角色名称', page: 'createProSetting' }] : []),
  ...(!props.role.identity.trim() && !props.role.personality.trim() ? [{ field: 'identity', label: '角色人设', page: 'createProSetting' }] : []),
  ...(props.role.supportingRoles || []).flatMap((role, index) => [
    ...(!role.name.trim() ? [{ field: 'supportingRoles.' + index + '.name', label: '配角 ' + (index + 1) + ' 名称', page: 'createProSetting' }] : []),
    ...(!role.description.trim() ? [{ field: 'supportingRoles.' + index + '.description', label: '配角 ' + (index + 1) + ' 人设', page: 'createProSetting' }] : []),
  ]),
  ...(!props.role.opening.trim() ? [{ field: 'opening', label: '开场白', page: 'createProStory', tab: 'opening' as const }] : []),
]);
const visibleIssues = computed(() => validationScope.value === 'all' ? missingRequired.value : missingRequired.value.filter(issue => issue.page === activePage.value && (!issue.tab || issue.tab === storyTab.value)));
const issueGroups = computed(() => steps.map(step => ({ ...step, issues: visibleIssues.value.filter(issue => issue.page === step.page) })).filter(group => group.issues.length));
const editorRoot = ref<HTMLElement>();
function focusIssue(issue: Issue) {
  if (issue.tab) storyTab.value = issue.tab;
  emit('navigate', issue.page);
  void nextTick(() => {
    const input = issue.field === 'name' ? nameInput.value : editorRoot.value?.querySelector<HTMLElement>('[data-budget-field="' + issue.field + '"] input, [data-budget-field="' + issue.field + '"] textarea');
    input?.focus(); input?.scrollIntoView({ block: 'center', behavior: 'auto' });
  });
}
const breakdown = computed(() => characterCardBreakdown({ ...props.role, variables: (() => { try { return JSON.parse(props.variablesText); } catch { return props.role.variables; } })() }));
const largestField = computed(() => {
  const fields = { ...breakdown.value };
  fields.identity = (fields.identity || 0) + (fields.personality || 0); delete fields.personality;
  return Object.entries(fields).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
});
const fieldNames: Record<string, string> = { name: '作品名称', introduction: '作品简介', authorNote: '作者的话', subtitle: '一句话介绍', identity: '角色人设', characterName: '角色名称', age: '年龄', scenario: '故事简介', opening: '开场白', before: '前置状态栏', after: '后置状态栏', outputRules: '输出规范', storyTitle: '故事名称', plotRules: '故事走向', replyStyle: '回复风格', 'player.name': '玩家名称', 'player.description': '玩家初始设定', variables: '状态栏变量' };
const largestLabel = computed(() => fieldNames[largestField.value] || (largestField.value.startsWith('supportingRoles.') ? '配角 ' + (Number(largestField.value.split('.')[1]) + 1) + (largestField.value.endsWith('.name') ? ' 名称' : ' 人设') : '指令内容'));
function fieldHelp(key: string) { return budgetReached.value && largestField.value === key ? 'authoring-budget-error' : attempted.value && visibleIssues.value.some(issue => issue.field === key) ? 'authoring-required-errors' : undefined; }
function fieldInvalid(key: string) { return (budgetReached.value && largestField.value === key) || (attempted.value && visibleIssues.value.some(issue => issue.field === key)); }
function removeSupport(index: number) {
  const role = props.role.supportingRoles?.[index];
  if (role && !props.busy) props.role.supportingRoles = props.role.supportingRoles?.filter((_, i) => i !== index);
}
const presets = STYLE_PRESETS.map((preset, index) => ({ ...preset, name: ['克制写实', '状态栏推进', '沉浸长文'][index] }));
function choosePreset(text: string) {
  if (!props.busy) props.role.replyStyle = text;
}
const previewInspection = computed(() => inspectPresentation(props.role.presentation, previewVariables.value));
const previewVariables = computed(() => { try { return JSON.parse(props.variablesText || '{}'); } catch { return {}; } });
watch(() => [props.role.id, store.app.key], () => { attempted.value = false; voicePickerOpen.value = false; voiceName.value = ''; backgroundBusy(false); });

</script>

<template>
  <div
    ref="editorRoot"
    class="advanced-editor"
    :class="`advanced-page-${activePage}`"
    :data-role-id="role.id"
  >
    <AuthoringVoicePicker v-if="voicePickerOpen" :current="role.voiceConfigurationId" @close="voicePickerOpen = false" @select="(id, name) => { role.voiceConfigurationId = id; voiceName = name; voiceExpanded = !!id; voicePickerOpen = false; }" />
    <nav class="advanced-steps" aria-label="复杂创建步骤">
      <button
        v-for="(step, index) in steps"
        :key="step.page"
        type="button"
        :aria-label="step.name"
        :class="{ active: activePage === step.page }"
        :aria-current="activePage === step.page ? 'step' : undefined"
        :disabled="busy"
        @click="navigateStep(index)"
      >
        <strong>{{ step.name }}</strong>
      </button>
    </nav>

    <div class="advanced-layout">
      <form data-validation="managed" id="advanced-role-form" class="advanced-form" novalidate @submit.prevent="save(false)">
        <template v-if="displayStep">
          <AuthoringDisplayIntro />
          <section class="glass advanced-section display-work" aria-label="填作品">
            <label class="field" for="work-display-name">
              <span class="display-label">作品名称 <span aria-hidden="true">*</span><span class="advanced-field-counter">{{ role.name.length }} / 20</span></span>
              <input id="work-display-name" ref="nameInput" v-model="role.name" name="workName" aria-label="作品名称" :aria-invalid="!!nameError" :aria-describedby="nameError ? 'work-name-error' : undefined" maxlength="20" placeholder="请输入作品名称，限制 20 字内" required :disabled="busy" />
            </label>
            <p v-if="nameError" id="work-name-error" class="advanced-error" role="alert">{{ nameError }}</p>
            <label class="field display-introduction">
              <span class="display-label">作品简介<span class="advanced-field-counter">{{ role.introduction.length }} / 800</span></span>
              <textarea v-model="role.introduction" aria-label="作品简介" rows="2" maxlength="800" placeholder="向其他人介绍你的作品，这部分文字不会纳入模型推理。" :disabled="busy" />
            </label>
            <RoleArtworkEditor ref="artworkEditor" :role="role" :busy="busy" @busy="emit('presentation-uploading', $event)" />
            <label class="field">
              <span class="display-label">作者的话<span class="advanced-field-counter">{{ role.authorNote?.length || 0 }} / 1500</span></span>
              <textarea v-model="role.authorNote" aria-label="作者的话" rows="4" maxlength="1500" :disabled="busy" placeholder="请输入你想对大家说的话，例如：使用建议、常见问题处理、内置小剧场或指令等。" />
            </label>
          </section>
          <WorkPublishingFields :role="role" :busy="busy" v-model:visibility="visibility" />
        </template>

        <template v-else-if="activePage === 'createProSetting'">
          <section v-if="protagonistVoiceEnabled" class="glass advanced-section voice-summary" aria-label="主角声音">
            <Volume2 :size="20" aria-hidden="true" />
            <div><h3>主角声音</h3><small class="advanced-help">选择音色后，可点击台词旁的小喇叭播放，不会自动播放。</small></div>
            <button type="button" class="button quiet" :disabled="busy" :aria-expanded="voiceExpanded" aria-controls="character-voice-options" @click="toggleVoice">{{ voiceExpanded ? '关闭主角声音' : '启用主角声音' }}</button>
            <div v-if="voiceExpanded" id="character-voice-options" class="stack">
              <span class="voice-selected">{{ selectedVoiceName }}</span>
              <button type="button" class="button quiet" :disabled="busy" @click="voicePickerOpen = true">选择音色</button>
            </div>
          </section>
          <section class="glass advanced-section" aria-label="主角设定">
            <h3>主角设定</h3>
            <label class="field" data-budget-field="characterName" :class="{ 'field-invalid': fieldInvalid('characterName') }">
              <span class="advanced-field-label-row"><span>角色名称 <span class="advanced-required">*</span></span><small>Token:{{ role.characterName?.length || 0 }}</small></span>
              <input v-model="role.characterName" aria-label="角色名称" required placeholder="请输入角色名称" :disabled="busy" :aria-invalid="fieldInvalid('characterName')" :aria-describedby="fieldHelp('characterName')" /><small v-if="attempted && visibleIssues.some(issue => issue.field === 'characterName')" class="field-error">请填写{{ fieldNames['characterName'] }}。</small>
            </label>
            <AuthoringAgeStepper v-model="characterAge" :disabled="busy" />
            <label class="field" data-budget-field="identity" :class="{ 'field-invalid': fieldInvalid('identity') }">
              <span class="advanced-field-label-row"><span>角色人设 <span class="advanced-required">*</span></span><small>Token:{{ role.identity.length + role.personality.length }}</small></span>
              <textarea v-model="characterProfileText" aria-label="角色人设" required rows="8" :disabled="busy" :aria-invalid="fieldInvalid('identity')" :aria-describedby="fieldHelp('identity')" placeholder="角色核心设定
1.基础信息：(1) 外貌特征 (2) 核心性格与特质 (3) 内心世界与核心驱动力
2.核心互动模式：(1) 特定情况下的行为反应 (2) 不同关系下的行为反应" /><small v-if="attempted && visibleIssues.some(issue => issue.field === 'identity')" class="field-error">请填写{{ fieldNames['identity'] }}。</small>
            </label>
          </section>
          <section v-for="(support, index) in role.supportingRoles" :key="support.id" class="glass advanced-section" :aria-label="'配角 ' + (index + 1)">
            <div class="advanced-group-heading"><h3>配角 {{ index + 1 }}</h3><SupportingRoleDelete :name="support.name" :index="index + 1" :disabled="busy" @confirm="removeSupport(index)" /></div>
            <label class="field" :data-budget-field="'supportingRoles.' + index + '.name'" :class="{ 'field-invalid': fieldInvalid('supportingRoles.' + index + '.name') }">
              <span class="advanced-field-label-row"><span>角色名称 <span class="advanced-required">*</span></span><small>Token:{{ support.name.length }}</small></span>
              <input v-model="support.name" :aria-label="'配角 ' + (index + 1) + ' 角色名称'" required placeholder="请输入角色名称" :disabled="busy" :aria-invalid="fieldInvalid('supportingRoles.' + index + '.name')" :aria-describedby="fieldHelp('supportingRoles.' + index + '.name')" /><small v-if="attempted && visibleIssues.some(issue => issue.field === 'supportingRoles.' + index + '.name')" class="field-error">请填写配角 {{ index + 1 }} 角色名称。</small>
            </label>
            <AuthoringAgeStepper :model-value="support.age ?? 18" :disabled="busy" :label="'配角 ' + (index + 1) + ' 年龄'" @update:model-value="support.age = $event" />
            <label class="field" :data-budget-field="'supportingRoles.' + index + '.description'" :class="{ 'field-invalid': fieldInvalid('supportingRoles.' + index + '.description') }">
              <span class="advanced-field-label-row"><span>角色人设 <span class="advanced-required">*</span></span><small>Token:{{ support.description.length }}</small></span>
              <textarea v-model="support.description" :aria-label="'配角 ' + (index + 1) + ' 角色人设'" required rows="6" :disabled="busy" :aria-invalid="fieldInvalid('supportingRoles.' + index + '.description')" :aria-describedby="fieldHelp('supportingRoles.' + index + '.description')" placeholder="身份、性格与主角的关系，计入共享预算。" /><small v-if="attempted && visibleIssues.some(issue => issue.field === 'supportingRoles.' + index + '.description')" class="field-error">请填写配角 {{ index + 1 }} 角色人设。</small>
            </label>
          </section>
          <button type="button" class="button supporting-add" aria-label="添加配角" :disabled="busy || (role.supportingRoles?.length || 0) >= 8" @click="addSupportingRole"><Plus :size="18" />{{ (role.supportingRoles?.length || 0) >= 8 ? '已达上限' : '添加配角（' + (1 + (role.supportingRoles?.length || 0)) + '/9）' }}</button>
          <section v-if="role.player" class="glass advanced-section" aria-label="玩家默认设定">
            <h3>用户设定</h3>
            <label class="field" data-budget-field="player.name" :class="{ 'field-invalid': fieldInvalid('player.name') }">
              <span class="advanced-field-label-row"><span>玩家名称</span><small>Token:{{ role.player.name?.length || 0 }}</small></span>
              <input v-model="role.player.name" aria-label="玩家名称" placeholder="玩家角色的名字" :disabled="busy" :aria-invalid="fieldInvalid('player.name')" :aria-describedby="fieldHelp('player.name')" />
            </label>
            <fieldset class="player-gender" :disabled="busy"><legend>玩家性别</legend><label v-for="[value, label] in [['female', '女'], ['male', '男'], ['other', '其他']]" :key="value"><input v-model="role.player.gender" type="radio" :value="value" name="player-gender" />{{ label }}</label></fieldset>
            <label class="field" data-budget-field="player.description" :class="{ 'field-invalid': fieldInvalid('player.description') }">
              <span class="advanced-field-label-row"><span>玩家初始设定</span><small>Token:{{ role.player.description?.length || 0 }}</small></span>
              <textarea v-model="role.player.description" aria-label="玩家初始设定" rows="5" :disabled="busy" :aria-invalid="fieldInvalid('player.description')" :aria-describedby="fieldHelp('player.description')" placeholder="描述玩家角色的外貌、性格、身份、背景故事等。" />
            </label>
          </section>
          <label class="advanced-toggle page-os"><span><strong>内心os</strong><small>开启后，读者点击才生成本轮内心OS；已生成的结果会保留，不超过40字。</small></span><input v-model="role.innerOs" type="checkbox" :disabled="busy" /></label>
          <PureChatModeControl v-model="role.pureChat" :disabled="busy" />
        </template>

        <template v-else-if="activePage === 'createProStory'">
          <nav class="v45-story-tabs" aria-label="故事设定栏目">
            <button
              v-for="tab in storyTabs"
              :key="tab.key"
              type="button"
              :class="{ active: storyTab === tab.key }"
              :aria-label="tab.key === 'opening' ? '开场白与状态' : tab.name"
              :aria-current="storyTab === tab.key ? 'step' : undefined"
              :disabled="busy"
              @click="
                tab.key === 'preview'
                  ? showPresentationPreview()
                  : (storyTab = tab.key)
              "
            >
              {{ tab.name }}
            </button>
          </nav>
          <section v-show="storyTab === 'intro'" class="glass advanced-section" aria-label="背景图片">
            <StoryBackgroundEditor :role="role" :busy="busy" @uploading="backgroundBusy" />
          </section>
          <section v-show="storyTab === 'intro'" class="glass advanced-section" aria-label="开场卡片">
            <label class="field"><span>开场卡片</span><small>开场前展示的卡片，支持 HTML、样式与隔离交互。</small>
              <textarea :value="storyShowcase" aria-label="开场卡片" rows="12" :disabled="busy" :placeholder="authoringCopy.showcase" @input="updatePresentationField('showcase', ($event.target as HTMLTextAreaElement).value)" />
              <small v-for="(item, index) in previewInspection.diagnostics.filter(item => item.path === 'presentation.showcase')" :key="index" :class="item.level === 'error' ? 'advanced-error' : 'advanced-help'" role="status">开场卡片：{{ item.message }}</small>
            </label>
          </section>
          <section v-show="storyTab === 'opening'" class="glass advanced-section" aria-label="开场白与状态栏">
            <label class="field" data-budget-field="opening" :class="{ 'field-invalid': fieldInvalid('opening') || !!styleErrors.opening }">
              <span class="advanced-field-label-row"><span>开场白 <span class="advanced-required">*</span></span><small :class="{ 'advanced-error': !!styleErrors.opening }">Token:{{ role.opening.length }}</small></span>
              <small>此处填写用户进入时看到的第一幕正文内容（支持纯文本与剧情 HTML 标签）。</small>
              <small v-if="styleErrors.opening" id="opening-style-error" class="advanced-error" role="alert">{{ STYLE_PLACEMENT_MESSAGE }}</small>
              <textarea @blur="checkStyleField('opening')" v-model="role.opening" aria-label="开场白" required rows="10" :disabled="busy" :aria-invalid="fieldInvalid('opening') || !!styleErrors.opening" :aria-describedby="styleErrors.opening ? 'opening-style-error' : fieldHelp('opening')" :placeholder="authoringCopy.opening" /><small v-if="attempted && visibleIssues.some(issue => issue.field === 'opening')" class="field-error">请填写{{ fieldNames['opening'] }}。</small>
            </label>
            <details v-for="field in (['before', 'after'] as const)" :key="field" class="advanced-status-fold" :data-budget-field="field" :class="{ 'field-invalid': fieldInvalid(field) || !!styleErrors[field] }">
              <summary><span><Plus :size="18" /><strong>{{ field === 'before' ? '前置状态栏' : '后置状态栏' }}</strong><small>选填</small></span><span :class="{ 'advanced-error': !!styleErrors[field] }">Token:{{ statusBarSource(role, field).length }} <ChevronDown :size="18" /></span></summary>
              <label class="field">
                <span class="advanced-sr-only">{{ field === 'before' ? '前置状态栏' : '后置状态栏' }}</span>
                <small>{{ field === 'before' ? '开场时展示的状态条：时间、地点、氛围等，位于正文之前，无需填写 CSS。' : '后置提示词参与每次回复；静态状态栏显示于正文末尾，通过变量更新内容。' }}</small>
                <small v-if="styleErrors[field]" :id="field + '-style-error'" class="advanced-error" role="alert">{{ STYLE_PLACEMENT_MESSAGE }}</small>
                <textarea @blur="checkStyleField(field)" :value="statusBarSource(role, field)" :aria-label="field === 'before' ? '前置状态栏' : '后置状态栏'" :aria-invalid="fieldInvalid(field) || !!styleErrors[field]" :aria-describedby="styleErrors[field] ? field + '-style-error' : fieldHelp(field)" rows="10" :placeholder="authoringCopy[field]" :disabled="busy" @input="updatePresentationField(field, ($event.target as HTMLTextAreaElement).value)" />
              </label>
            </details>
            <p v-if="statusSourceError" class="advanced-error" role="alert">{{ statusSourceError }}</p>
          </section>
          <section v-show="storyTab === 'opening'" class="glass advanced-section" aria-label="输出规范">
            <label class="field" data-budget-field="outputRules" :class="{ 'field-invalid': fieldInvalid('outputRules') }">
              <span class="advanced-field-label-row"><span>输出规范</span><small>Token:{{ outputRules.length }}</small></span>
              <small>此处始终会被 AI 读取，支持填写：状态栏数据变化规则、指令、状态栏生成等全局有效的规则。</small>
              <textarea v-model="outputRules" aria-label="输出规范" rows="10" :placeholder="authoringCopy.output" :disabled="busy" :aria-invalid="fieldInvalid('outputRules')" :aria-describedby="fieldHelp('outputRules')" />
            </label>
          </section>
          <section v-show="storyTab === 'opening'" class="glass advanced-section" aria-label="样式代码">
            <div class="field authoring-style-code">
              <div class="style-code-heading"><label for="authoring-css">样式代码</label><button ref="codeHelpTrigger" type="button" class="style-code-help" aria-label="样式代码帮助" :aria-expanded="codeHelpOpen" aria-controls="style-code-hint" :aria-describedby="codeHelpOpen ? 'style-code-hint' : undefined" @click="codeHelpOpen = !codeHelpOpen">?</button><HelpHint v-if="codeHelpOpen" id="style-code-hint" :anchor="codeHelpTrigger" @close="codeHelpOpen = false">可将拆分指令和你的代码发给 AI，它会自动帮你拆分，你只需把结果填入对应位置即可。</HelpHint></div>
              <small>填写纯 CSS，不要包裹 &lt;style&gt;。使用 xyuno 选择器美化当前作品的正文、卡片与会话外壳，本区域不计入预算。外链资源仅在正式会话的卡片沙盒加载。</small>
              <button type="button" class="button quiet split-prompt-button" :disabled="busy" @click="copySplitPrompt">复制拆分指令</button>
              <textarea id="authoring-css" :value="storyCss" aria-label="样式代码" rows="8" :placeholder="authoringCopy.css" :disabled="busy" :aria-invalid="previewInspection.diagnostics.some(item => item.path === 'presentation.css' && item.level === 'error')" aria-describedby="xyuno-css-diagnostics" @input="updatePresentationField('css', ($event.target as HTMLTextAreaElement).value)" />
              <div id="xyuno-css-diagnostics" role="status" aria-live="polite"><p v-for="(item, index) in previewInspection.diagnostics.filter(item => item.path === 'presentation.css')" :key="index" :class="item.level === 'error' ? 'advanced-error' : 'advanced-help'">样式代码：{{ item.message }}</p></div>
            </div>
            <button type="button" class="button advanced-preview-button" :disabled="busy" @click="showPresentationPreview"><Eye :size="18" />生成沙盒预览</button>
          </section>
          <section v-if="storyTab === 'preview'" class="sandbox-preview-section">
            <ConversationPreview :role="role" :variables="previewVariables" />
            <p v-if="previewInspection.diagnostics.some(item => item.level === 'error')" class="advanced-error" role="status">{{ previewInspection.diagnostics.filter(item => item.level === 'error').map(item => item.message).join('；') }}</p>
          </section>
          <template v-if="storyTab === 'prompt'">
            <section class="glass advanced-section" aria-label="回复参数">
              <h3>回复参数</h3>
              <label class="field"><span>带入消息数（条）</span><input type="number" min="1" max="30" step="1" :value="role.contextPolicy?.recentMessages" :disabled="busy" placeholder="沿用平台策略" @input="updateReplyParameter('recentMessages', $event)" /></label>
              <label class="field"><span>单次输入上限（字符）</span><input type="number" min="1" max="100000" step="1" :value="role.contextPolicy?.maxInput" :disabled="busy" placeholder="沿用平台策略" @input="updateReplyParameter('maxInput', $event)" /></label>
              <label class="field"><span>历史摘要触发点（字符）</span><input type="number" min="1" max="100000" step="1" :value="role.contextPolicy?.summaryTrigger" :disabled="busy" placeholder="沿用平台策略" @input="updateReplyParameter('summaryTrigger', $event)" /></label>
            </section>
            <section class="glass advanced-section">
              <label class="field" data-budget-field="plotRules" :class="{ 'field-invalid': fieldInvalid('plotRules') }">
                <span class="advanced-field-label-row"><span>故事走向</span><small>Token:{{ role.plotRules?.length || 0 }}</small></span>
                <small>填写期望的故事发展，可以用年表或条件的形式；只在对应条件出现时生效，不影响日常对白。</small>
                <textarea v-model="role.plotRules" aria-label="故事走向" rows="11" :disabled="busy" :aria-invalid="fieldInvalid('plotRules')" :aria-describedby="fieldHelp('plotRules')" :placeholder="authoringCopy.plot" />
              </label>
            </section>
            <section class="glass advanced-section">
              <label class="field" data-budget-field="replyStyle" :class="{ 'field-invalid': fieldInvalid('replyStyle') }">
                <span class="advanced-field-label-row"><span>回复风格</span><small>Token:{{ role.replyStyle?.length || 0 }}</small></span>
                <small>设定模型回复正文的文风，以及针对偏好模型的禁用清单。可补充叙事视角和收尾方式。</small>
                <textarea v-model="role.replyStyle" aria-label="回复风格" rows="6" :disabled="busy" :aria-invalid="fieldInvalid('replyStyle')" :aria-describedby="fieldHelp('replyStyle')" placeholder="例：语气克制、有成年感；禁用：油腻、说教、网络烂梗。" />
              </label>
              <span class="preset-title">预设描述词 · 点一下替换</span>
              <div class="advanced-chips" aria-label="回复风格模板"><button v-for="preset in presets" :key="preset.name" type="button" class="advanced-chip" :class="{ selected: role.replyStyle === preset.text }" :aria-pressed="role.replyStyle === preset.text" :disabled="busy" @click="choosePreset(preset.text)">{{ preset.name }}</button></div>
            </section>
          </template>
        </template>

        <div v-if="attempted && visibleIssues.length" id="authoring-required-errors" class="advanced-error required-summary" role="alert" tabindex="-1"><strong>还有必填项未完成</strong><div v-for="group in issueGroups" :key="group.page"><span>{{ group.name }}：{{ group.issues.map(issue => issue.label).join('、') }}</span></div></div>
        <nav class="authoring-page-navigation" aria-label="上下页切换">
          <button v-if="sequenceIndex > 0" type="button" class="authoring-text-step" aria-label="上一页" :disabled="busy" @click="navigateRelative(-1)">← 上一页</button>
          <button v-if="sequenceIndex < pageSequence.length - 1" type="button" class="authoring-text-step next-page" aria-label="下一页" :disabled="busy" @click="navigateRelative(1)">下一页 →</button>
        </nav>
        <p v-if="extrasError || contextError" class="advanced-error" role="alert">{{ extrasError || contextError }}</p>
        <p v-if="budgetReached" id="authoring-budget-error" class="advanced-error" role="alert">已超过 {{ CHARACTER_CARD_LIMIT }} Token；「{{ largestLabel }}」占用最多，请精简标红栏目。</p>
        <AuthoringFooter>
          <div class="advanced-save-actions" :class="{ 'advanced-save-secondary': page !== 'createProBasic' }" style="width:100%">
            <AuthoringBudget :card="{ ...role, variables: previewVariables }" />
            <button type="button" class="button" :disabled="busy" @click="emit('draft')">暂存草稿</button>
            <button
              type="submit"
              form="advanced-role-form"
              class="button primary"
              :disabled="saveDisabled"
              :title="stylePlacementError || undefined"
            >
              提交</button>
          </div>
        </AuthoringFooter>
      </form>

      <aside
        class="glass advanced-preview"
        :class="{ 'preview-collapsed': !previewExpanded }"
        aria-label="角色实时预览"
      >
        <div class="advanced-preview-heading">
          <div>
            <span class="eyebrow">LIVE PREVIEW</span>
            <h3>相遇之前</h3>
          </div>
          <span class="advanced-preview-live">实时预览</span>
        </div>
        <button
          type="button"
          class="advanced-preview-toggle"
          :aria-expanded="previewExpanded"
          aria-controls="advanced-preview-content"
          :disabled="false"
          @click="previewExpanded = !previewExpanded"
        >
          {{ previewExpanded ? '收起角色预览' : '展开角色预览'
          }}<ChevronDown :size="16" :class="{ rotated: previewExpanded }" />
        </button>
        <div
          id="advanced-preview-content"
          class="advanced-preview-content"
          :class="{ expanded: previewExpanded }"
        >
          <div class="advanced-preview-tabs" role="group" aria-label="预览内容">
            <button
              type="button"
              :class="{ active: previewTab === 'card' }"
              :aria-pressed="previewTab === 'card'"
              :disabled="false"
              @click="previewTab = 'card'"
            >
              名片</button
            ><button
              type="button"
              :class="{ active: previewTab === 'opening' }"
              :aria-pressed="previewTab === 'opening'"
              :disabled="false"
              @click="previewTab = 'opening'"
            >
              开场
            </button>
          </div>
          <div v-if="previewTab === 'card'" class="advanced-preview-card">
            <div class="advanced-preview-portrait">
              <img v-if="role.cover" :src="role.cover" alt="" /><span v-else>{{
                role.name.slice(0, 1) || '✧'
              }}</span>
            </div>
            <h2>{{ role.name || '未命名角色' }}</h2>
            <p class="advanced-preview-subtitle">
              {{ role.subtitle || '一句话介绍会显示在这里' }}
            </p>
            <div
              v-if="categories.length || role.tags.length"
              class="advanced-preview-tags"
            >
              <span
                v-for="category in categories"
                :key="`category:${category}`"
                class="category"
                >{{ category }}</span
              ><span v-for="tag in role.tags" :key="`tag:${tag}`"
                ># {{ tag }}</span
              >
            </div>
            <p
              class="advanced-preview-introduction"
              :class="{ muted: !role.introduction }"
            >
              {{ role.introduction || '写下角色简介，让 TA 的轮廓渐渐清晰。' }}
            </p>
          </div>
          <div v-else class="advanced-preview-opening">
            <span class="advanced-opening-avatar">{{
              roleName.slice(0, 1) || '✧'
            }}</span
            ><strong>{{ roleName || '未命名角色' }}</strong>
            <RolePresentationFrame v-if="role.presentation?.runtime === 'isolated'"
              :presentation="role.presentation" :text="role.opening" :variables="previewVariables"
              :character="roleName" opening :showcase="false" :before="false" :after="false" title="开场白预览" />
            <Prose
              v-else-if="role.presentation?.version === 2"
              :text="role.opening || '角色说出的第一句话，会显示在这里。'"
              semantic
            />
            <blockquote v-else :class="{ muted: !role.opening }">
              {{ role.opening || '角色说出的第一句话，会显示在这里。' }}
            </blockquote>
            <p class="advanced-help">新会话的第一条角色消息</p>
          </div>
          <button
            type="button"
            class="button advanced-presentation-entry"
            :disabled="busy"
            @click="showPresentationPreview"
          >
            <Eye :size="15" />展示预览与美化
          </button>
        </div>
        <div
          class="advanced-budget"
          :class="{ 'over-budget': cardLength > CHARACTER_CARD_LIMIT }"
        >
          <div>
            <span>角色卡容量</span
            ><strong
              >{{ cardLength.toLocaleString() }}
              <span>/ {{ CHARACTER_CARD_LIMIT }} Token</span></strong
            >
          </div>
          <progress
            :value="budgetPercent"
            max="100"
            aria-label="角色卡 Token 使用比例"
          />
          <p
            v-if="cardLength > CHARACTER_CARD_LIMIT"
            class="advanced-error"
            role="alert"
          >
            已超出
            {{ (cardLength - CHARACTER_CARD_LIMIT).toLocaleString() }}
            Token，请精简后保存。
          </p>
          <p v-else class="advanced-help">
            设定、主角、配角、玩家、开场白、变量与指令合并计数。作品标题、作者说明与样式不计入；常用表情计
            2 Token。
          </p>
          <p class="advanced-help advanced-preview-note">
            保存后，新会话使用最新设定；已有会话保留开始时的角色版本。
          </p>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.display-work .display-introduction textarea { min-height: 6em; }
.display-work > .field { gap: 1.5cqi; }
.advanced-page-createProBasic .button {
  min-height: 3em;
  height: 3em;
  border-radius: 11px;
}
/* One persistent action row. Its flow space and scroll margin keep fields clear. */
.advanced-editor .advanced-form { padding-bottom: 0; }

.advanced-save-actions {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 1cqi;
  margin: 0;
}
.advanced-save-actions > .button {
  flex: 0 0 auto;
  width: auto;
  min-width: 0;
  height: 2.6em;
  min-height: 2.6em;
  padding: 0 2.3cqi;
  border-radius: 14px;
  font-size: var(--text-13);
  white-space: nowrap;
}
.advanced-save-actions > .button:first-child { gap: 0; }
.advanced-save-actions > .button:first-child svg { display: none; }
.advanced-editor .budget-count {
  position: relative;
  display: block;
  margin-right: auto;
  white-space: nowrap;
}
.advanced-editor .budget-reached { color: var(--danger-text); }
.budget-limit {
  position: absolute;
  bottom: calc(100% + 3cqi);
  left: 0;
  width: 100%;
  min-width: 16em;
  padding: 2cqi;
  white-space: normal;
  background: var(--paper);
  border: 1px solid var(--danger-text);
  border-radius: 13px;
}
.advanced-editor :is(input, textarea, button, [tabindex]) { scroll-margin-block: 20dvh; }

/* Six authoring pages only: display-information styling remains unchanged. */
.advanced-editor:not(.advanced-page-createProBasic) { container-type: inline-size; }
.advanced-editor:not(.advanced-page-createProBasic) .advanced-form { max-width: 56em; margin-inline: auto; container-type: inline-size; }
.advanced-editor:not(.advanced-page-createProBasic) :is(.advanced-section, .v45-nested-card) { padding: 3.3%; gap: 3cqi; border-radius: 23px; }
.advanced-editor:not(.advanced-page-createProBasic) :is(h3, .advanced-fold-summary strong) { font-size: var(--text-15); font-weight: 600; margin: 0; }
.advanced-editor:not(.advanced-page-createProBasic) h4 { font-size: var(--text-12); font-weight: 600; }
.advanced-editor:not(.advanced-page-createProBasic) .advanced-required { position: static; display: inline; margin-left: .2em; color: var(--danger-text); font-size: var(--text-12); }
.advanced-editor:not(.advanced-page-createProBasic) .field { display: grid; gap: 2cqi; font-size: var(--text-13); font-weight: 500; }
.advanced-editor:not(.advanced-page-createProBasic) .field :is(input, textarea, select) { min-width: 0; width: 100%; font-size: var(--text-13); font-weight: 400; border-radius: 13px; }
.advanced-editor:not(.advanced-page-createProBasic) :is(.advanced-help, .field > small, .voice-selected) { color: var(--muted); font-size: var(--text-12); font-weight: 400; line-height: 1.6; }
.advanced-field-label-row { display: flex; justify-content: space-between; align-items: baseline; gap: 2%; }
.advanced-field-label-row small { font-size: var(--text-12); font-weight: 400; color: var(--muted); white-space: nowrap; }
.advanced-editor:not(.advanced-page-createProBasic) .button { width: auto; flex: 0 0 auto; min-height: 3.4em; height: 3.4em; padding: 0 3.3%; border-radius: 14px; font-size: var(--text-13); font-weight: 500; white-space: nowrap; }
.advanced-editor:not(.advanced-page-createProBasic) .advanced-chip { width: auto; flex: 0 0 auto; min-height: 3.4em; height: 3.4em; padding: 0 3.3%; border-radius: 999px; font-size: var(--text-13); font-weight: 500; white-space: nowrap; }
.advanced-editor:not(.advanced-page-createProBasic) .toolbar { flex-wrap: wrap; gap: 2cqi; }
.voice-summary { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; }
.voice-summary > div { display: grid; gap: 1cqi; }
.voice-summary > #character-voice-options { grid-column: 2 / -1; justify-items: start; }
.voice-summary { gap: 2% !important; }
.advanced-editor:not(.advanced-page-createProBasic) .voice-summary > button { padding-inline: 3.3cqi; }
.voice-selected { overflow-wrap: anywhere; }
.supporting-add { justify-content: flex-start; width: 100% !important; }
.player-gender { display: flex; flex-wrap: wrap; gap: 3.3%; padding: 0; border: 0; font-size: var(--text-13); }
.player-gender legend { margin-bottom: 2%; }
.player-gender label { display: flex; align-items: center; gap: 1cqi; min-height: 3.4em; }
.page-os { justify-content: space-between; padding: 3.3%; }
.field-invalid :is(input, textarea), details.field-invalid { border-color: var(--danger-text) !important; outline: 1px solid var(--danger-text); }
.field-invalid > :is(span, summary), .field-invalid .advanced-field-label-row small { color: var(--danger-text); }
.required-summary { display: grid; gap: 1cqi; }
.required-summary strong { display: block; }
.required-summary > div { color: var(--danger-text); line-height: 1.7; }
.story-tag-dialog { width: min(92%, 36em); max-height: 80dvh; padding: 0; border: 1px solid var(--line); border-radius: 23px; color: var(--ink); background: var(--paper); }
.story-tag-dialog::backdrop { background: color-mix(in srgb, var(--ink) 35%, transparent); }
.story-tag-body { display: grid; gap: 3cqi; padding: 3.3%; }
.custom-story-tag { display: flex; align-items: center; gap: 2%; }
.custom-story-tag input { flex: 1; min-width: 0; }
.advanced-status-fold > summary { min-height: 3.4em; }
.advanced-editor:not(.advanced-page-createProBasic) .advanced-status-fold { border-radius: 13px; }
.advanced-editor:not(.advanced-page-createProBasic) .advanced-status-fold summary strong { font-size: var(--text-13); font-weight: 500; }
.advanced-editor:not(.advanced-page-createProBasic) .advanced-variables { padding: 3.3%; }
.advanced-variables :deep(.studio-status-preview .eyebrow) { display: none; }
.advanced-variables :deep(.studio-status-preview) { margin: 0; padding: 0; border: 0; background: transparent; box-shadow: none; }
.advanced-status-fold > summary > span { display: inline-flex; align-items: center; gap: 1cqi; }
.sandbox-preview-section { display: grid; gap: 3cqi; }
.preset-title { font-size: var(--text-12); font-weight: 600; color: var(--muted); }
.advanced-reply-params > label { grid-template-columns: minmax(0, 1fr) minmax(0, 1.5fr) auto; font-size: var(--text-13); }
.advanced-reply-params > label > input { width: 100%; min-width: 0; }
.advanced-fold-summary { min-height: 3.4em; align-items: center; }
.advanced-fold-summary > span { flex: 1; display: grid; gap: 1cqi; }
.advanced-details-body { display: grid; gap: 3cqi; padding-top: 3%; }
.advanced-save-secondary > .button { padding-inline: 2cqi; min-height: 3.4em; }


.authoring-page-navigation { display: flex; gap: 2%; align-items: center; padding-block: 3.3%; }
.authoring-page-navigation .authoring-text-step { width: auto; min-height: 44px; padding: 0; border: 0; border-radius: 0; background: transparent; box-shadow: none; color: var(--ink); white-space: nowrap; font: 500 var(--text-13)/1.5 var(--serif); }
.authoring-page-navigation .authoring-text-step:disabled { color: var(--muted); opacity: 1; }
.authoring-page-navigation .next-page { margin-left: auto; }
.style-code-heading { display: flex; align-items: center; gap: 1.5%; }
.style-code-heading > label { font-size: var(--text-13); font-weight: 500; }
.advanced-editor .authoring-style-code .split-prompt-button { justify-self: start; width: auto; min-height: 3.4em; height: auto; padding: .7em 2em; border-radius: 11px; font-size: var(--text-12); font-weight: 500; white-space: nowrap; }
/* One light-weight label scale across all authoring panels, including child editors. */

.advanced-editor .advanced-form :deep(.age-field > span),
.advanced-editor .advanced-form :deep(.story-background > .field-label),
.advanced-editor .advanced-form :deep(.artwork-holo > span),
.advanced-editor .advanced-form :deep(.artwork-avatar-tools > span) { font-size: var(--text-13); font-weight: 400; }
.style-code-help { padding: 0; min-width: 44px; min-height: 44px; border: 0; background: transparent; color: var(--muted); font: 400 var(--text-13)/1.7 var(--serif); }
</style>
