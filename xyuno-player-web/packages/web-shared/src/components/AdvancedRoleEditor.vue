<script setup lang="ts">
import { computed, inject, nextTick, ref, watch } from 'vue';
import {
  ChevronDown,
  Trash2,
  Eye,
  Volume2,
  Plus,
} from '@lucide/vue';
import type { RoleCard } from '../../../contracts/types';
import { type PublicationVisibility } from '../services/publication-visibility';
import AuthoringAgeStepper from './AuthoringAgeStepper.vue';
import AuthoringVoicePicker from './AuthoringVoicePicker.vue';
import { protagonistVoiceEnabled } from '../services/authoring-features';
import SupportingRoleDelete from './SupportingRoleDelete.vue';
import StoryBackgroundEditor from './StoryBackgroundEditor.vue';
import ConversationPreview from './ConversationPreview.vue';
import { compileStatusBars, validateRoleVariables } from '../services/status-bar-source';
import { authoringSplitPrompt } from './authoring-split-prompt';
import { inspect as inspectStylePlacement, inspectOpening, cssIssue } from '../services/status-bar-rules';
import { proposeStatusStyles, proposeOpeningAliases, type StatusStyleProposal } from '../services/status-style-conversion.mjs';
import AuthoringRuleHelp from './AuthoringRuleHelp.vue';
import StatusStyleReview from './StatusStyleReview.vue';
import { authoringCopy } from './authoring-copy';
import { authoringError } from '../services/user-messages';
import * as store from '../store';
import { compileDisplayCss } from '../../../contracts/runtime/display-compat.mjs';
import { openingForModel } from '../../../contracts/runtime/opening-layout.mjs';
import { inspectPresentation } from '../../../contracts/runtime/role-presentation.mjs';
import RoleArtworkEditor from './RoleArtworkEditor.vue';
import WorkPublishingFields from './WorkPublishingFields.vue';
import MultiCastFields from './MultiCastFields.vue';
import { editedStories, activateStory } from '../services/edit-story-lines';
import { selectedContent, authorUnits, authorLimit, authorSaveLimit } from '../../../contracts/runtime/story-lines.mjs';
import AuthoringDisplayIntro from './AuthoringDisplayIntro.vue';
import AuthoringFooter from './AuthoringFooter.vue';
import HelpHint from './HelpHint.vue';
import AuthoringBudget from './AuthoringBudget.vue';
import AuthoringChatOptions from './AuthoringChatOptions.vue';
import { fieldUsage, primaryPersona } from '../services/authoring-budget';
import { statusBarSource } from '../../../contracts/runtime/work-budget.mjs';
import type { AuthoringBudgetResult } from '../services/authoring-budget';
import {
  validateCharacterExtras,
} from '../../../contracts/runtime/character-contract.mjs';
import {
  STYLE_PRESETS,
} from '../../../contracts/runtime/authoring-templates.mjs';
import {
  validateContextPolicy,
} from '../../../contracts/runtime/context-policy.mjs';
import '../styles/advanced-studio.css';
import '../styles/advanced-v45.css';
import '../styles/advanced-steps.css';
import '../styles/creation-display.css';

const props = defineProps<{
  role: RoleCard;
  testOnly?: boolean;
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
  budget: AuthoringBudgetResult;
  castLimit?: number;
  busy: boolean;
  busyReason: string;
  uploading: boolean;
  carriedName: boolean;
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
const pendingTag = defineModel<string>('pendingTag', { default: '' });
const visibility = computed({
  get: () => props.visibility ?? 'private',
  set: (value: PublicationVisibility) => emit('update:visibility', value),
});
const artworkEditor = ref<InstanceType<typeof RoleArtworkEditor>>();
const nameInput = ref<HTMLInputElement>();
const nameError = ref('');
const codeHelpOpen = ref(false), codeHelpTrigger = ref<HTMLElement>();
const displayStep = computed(() => activePage.value === 'createProBasic');
const shortIntro = (value: string) => value.slice(0, 120).replace(/[\uD800-\uDBFF]$/, '');
const subtitleEdited = ref(false);
watch(() => props.role.id, () => { subtitleEdited.value = false; });
const workIntroduction = computed({
  get: () => props.role.introduction,
  set(value: string) {
    const role = props.role;
    // Keep automatically generated subtitles in sync until the author edits one.
    if (!subtitleEdited.value && (!role.subtitle || role.subtitle === shortIntro(role.introduction)))
      role.subtitle = shortIntro(value);
    role.introduction = value;
  },
});
// Model-facing authoring fields share the same persisted work contract.
const characterAge = computed({ get: () => props.role.age ?? 18, set: value => { props.role.age = value; } });
const outputRules = computed({ get: () => props.role.outputRules || '', set: value => { props.role.outputRules = value; } });
const sandboxFeedback = inject<(role: RoleCard, variablesText: string) => void>('sandboxFeedback');
const storyTab = ref<'intro' | 'opening' | 'preview' | 'prompt'>(props.page === 'createProModel' ? 'prompt' : 'intro');
watch(() => props.page, value => { if (value === 'createProModel') storyTab.value = 'prompt'; });
const lineMenu = ref<HTMLElement>();
const lines = computed(() => editedStories(props.role));
const lineIndex = computed(() => Math.max(0,lines.value.findIndex(item=>item.id === props.role.editingStoryId)));
const issues = computed(() => lines.value.map((line,i) => {
  const total = authorUnits(selectedContent(props.role,line));
  const missing = !line.title?.trim() ? '缺少名称' :
    !line.intro?.trim() ? '缺少简介' : !line.opening?.trim() ? '缺少开场白' : '';
  const reason = total > authorLimit ? '超出额度 '+(total-authorLimit) : missing;
  return {over:total>authorLimit, tooLarge:total>authorSaveLimit, missing, reason:reason ? '世界线'+(i+1)+' '+reason : ''};
}));
const overIndex = computed(() => issues.value.findIndex(item=>item.over));
const blockedIndex = computed(() => issues.value.findIndex(item=>item.tooLarge));
const incomplete = computed(() => issues.value.filter(item=>item.reason).length);
function switchLine(index: number, values = lines.value) {
  activateStory(props.role,values,index);
  styleErrors.value = {opening:'',before:'',after:''};
  lastValidStatusRole = {...props.role};
  review.value = undefined;
  lineMenu.value?.hidePopover();
  void nextTick(()=>editorRoot.value?.scrollIntoView({block:'start'}));
}
function addLine() {
  if (lines.value.length >= 5) return;
  const list = [...lines.value,{id:'story_'+store.uid(),title:'世界线'+(lines.value.length+1),intro:'',opening:''}];
  switchLine(list.length-1,list);
  storyTab.value = 'intro';
}
function removeLine(index: number) {
  if (lines.value.length <= 1) return;
  const list = lines.value.filter((_,i)=>i!==index);
  switchLine(Math.max(0,list.findIndex(item=>item.id===lines.value[lineIndex.value].id)),list);
}
function revealLine(index: number) {
  emit('navigate','createProStory');
  switchLine(index);
  void nextTick(()=>lineMenu.value?.showPopover());
}
const storyTabs = [
  { key: 'intro', name: '会话窗' },
  { key: 'opening', name: '开场白' },
  { key: 'preview', name: '沙盒预览' },
  { key: 'prompt', name: '提示词' },
] as const;
const characterProfileText = computed({
  get: () => primaryPersona(props.role),
  set: (value: string) => {
    props.role.identity = value;
    props.role.personality = '';
  },
});
const storyShowcase = computed(() => props.role.presentation?.showcase || '');
const storyCss = computed(() => props.role.presentation?.css || '');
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
      props.role.presentation = { ...props.role.presentation, version: 2, runtime: 'isolated', before: compiled.before, after: compiled.after };
      emit('update:variablesText', JSON.stringify(compiled.variables, null, 2));
      lastValidStatusRole = { ...props.role };
    } catch { /* Keep the user's source and last valid state while editing. */ }
  } else props.role.presentation = { ...props.role.presentation, version: 2, runtime: 'isolated', [field]: value };
}
const itemId = () =>
  globalThis.crypto?.randomUUID?.() ||
  `item-${Date.now()}-${Math.random().toString(36).slice(2)}`;
function addSupportingRole() {
  if (props.busy || (props.role.supportingRoles?.length || 0) >= 9) return;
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
  } catch { store.notify('浏览器未允许复制，可选中文字复制哦～'); }
}
const invalidExtras = computed(() => {
  try {
    validateCharacterExtras(props.role, {castLimit: props.castLimit});
    return '';
  } catch (error) {
    return authoringError((error as Error).message);
  }
});

const postHistoryError = computed(() => invalidExtras.value.startsWith('历史后置指令'));
const extrasError = computed(() => fieldUsage(props.role.player?.name) > authorLimit
  ? '玩家名称最多 ' + authorLimit + ' 字符。' : invalidExtras.value);

const contextError = computed(() => {
  try {
    validateContextPolicy(props.role.contextPolicy);
    return '';
  } catch (error) {
    return (error instanceof Error ? error.message : '请检查上下文设置。')
      .replaceAll('recentMessages', '带入消息数').replaceAll('maxInput', '单次输入上限').replaceAll('summaryTrigger', '历史摘要触发点')
      .replaceAll('contextPolicy', '上下文设置')
      .replaceAll('recentTurns', '优先保留最近轮数')
      .replaceAll('compressionTrigger', '开始压缩阈值')
      .replaceAll('compressionTarget', '压缩后目标')
      .replace(/\b0\.\d+\b/g, (value) => `${Math.round(Number(value) * 100)}%`);
  }
});
const statusSourceError = computed(() => {
  try { compileStatusBars(props.role); return props.variablesError; }
  catch (error) { return authoringError((error as Error).message); }
});
type StyleField = 'opening' | 'before' | 'after';
const styleErrors = ref<Record<StyleField, string>>({ opening: '', before: '', after: '' });
function checkStyleField(field: StyleField) {
  const source = field === 'opening' ? props.role.opening : statusBarSource(props.role, field);
  styleErrors.value[field] = (field === 'opening' ? inspectOpening : inspectStylePlacement)(source).message;
}
const stylePlacementError = computed(() => Object.values(styleErrors.value).find(Boolean) || '');
const review = ref<{ field: StyleField; original: string; source: string; css: string; proposal: StatusStyleProposal }>();
const fieldSource = (field: StyleField) => field === 'opening' ? props.role.opening : statusBarSource(props.role, field);
const reviewStale = computed(() => props.busy || !!review.value && (
  fieldSource(review.value.field) !== review.value.original || storyCss.value !== review.value.css
));
function reviewField(field: StyleField, source = fieldSource(field)) {
  const css = storyCss.value;
  const proposal = field === 'opening' ? proposeOpeningAliases(source, css) : proposeStatusStyles(source, css, field);
  review.value = { field, original: fieldSource(field), source, css, proposal };
}
function pastedField(event: ClipboardEvent, field: StyleField) {
  const text = event.clipboardData?.getData('text/plain');
  if (!text || props.busy) return;
  const el = event.target as HTMLTextAreaElement;
  const source = el.value.slice(0, el.selectionStart) + text.replace(/\r\n?/g, '\n') + el.value.slice(el.selectionEnd);
  if (field === 'opening' && !/<(?:mes|sce|scenario)\b/i.test(source)) return;
  if ((field === 'opening' ? inspectOpening : inspectStylePlacement)(source).valid) return;
  event.preventDefault();
  reviewField(field, source);
}
function applyReview() {
  const r = review.value;
  if (!r?.proposal.ready || reviewStale.value) return;
  if (r.field === 'opening') props.role.opening = r.proposal.html;
  else {
    updatePresentationField(r.field, r.proposal.html);
    updatePresentationField('css', r.proposal.css);
  }
  checkStyleField(r.field);
  review.value = undefined;
}
function editOriginal() {
  const r = review.value;
  if (!r || r.proposal.ready || reviewStale.value) return;
  if (r.field === 'opening') props.role.opening = r.source;
  else updatePresentationField(r.field, r.source);
  checkStyleField(r.field);
  review.value = undefined;
}
watch(() => [props.role.id, store.app.key], () => { review.value = undefined; });
watch(() => props.role.id, () => { styleErrors.value = { opening: '', before: '', after: '' }; });
// Studio owns final validation so a save attempt can show its precise error.
const budgetReached = computed(() => props.budget.contentUsed > authorSaveLimit);
const saveDisabled = computed(() => props.busy || budgetReached.value || backgroundUploading.value || !!statusSourceError.value || !!stylePlacementError.value || (!!invalidExtras.value && !postHistoryError.value && !missingRequired.value.length) || !!contextError.value);
function save(chat: boolean) {
  if (props.busy || backgroundUploading.value) return;
  for (const field of ['opening', 'before', 'after'] as const) checkStyleField(field);
  if (stylePlacementError.value) { storyTab.value = 'opening'; emit('navigate', 'createProStory'); return; }
  attempted.value = true; validationScope.value = 'all';
  if (!props.role.name.trim()) {
    nameError.value = '请填写作品名称。';
    if (!displayStep.value) emit('navigate', 'createProBasic');
    void nextTick(() => { nameInput.value?.focus(); nameInput.value?.scrollIntoView({ block: 'center' }); });
    return;
  }
  nameError.value = '';
  attempted.value = true;
  const invalid = issues.value.findIndex(item=>item.tooLarge || item.missing);
  if (invalid >= 0 && invalid !== lineIndex.value && !missingRequired.value.length) { revealLine(invalid); return; }
  if (missingRequired.value.length) { focusIssue(missingRequired.value[0]); return; }
  if (postHistoryError.value) {
    focusIssue({ field: 'postHistoryInstruction', label: '历史后置指令', page: 'createProStory', tab: 'prompt' });
    return;
  }
  if (invalidExtras.value || contextError.value || statusSourceError.value) {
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
const previewVariables = computed(() => { try { return JSON.parse(props.variablesText || '{}'); } catch { return {}; } });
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
const structuredCast = computed(() => props.role.cardType === 'multi' && !!props.role.protagonists);
const validationScope = ref<'page' | 'all'>('page');
type Issue = { field: string; label: string; page: string; tab?: 'intro' | 'opening' | 'prompt' };
const missingRequired = computed<Issue[]>(() => [
  ...(!props.role.name.trim() ? [{ field: 'name', label: '作品名称', page: 'createProBasic' }] : []),
  ...(!structuredCast.value && !props.role.characterName?.trim() ? [{ field: 'characterName', label: '角色名称', page: 'createProSetting' }] : []),
  ...(!structuredCast.value && !props.role.identity.trim() && !props.role.personality.trim() ? [{ field: 'identity', label: '角色人设', page: 'createProSetting' }] : []),
  ...(structuredCast.value ? (props.role.protagonists || []).flatMap((lead, i) => lead.name.trim() ? [] :
    [{ field: 'protagonists.' + i + '.name', label: '人物 ' + (i + 1) + ' 名称', page: 'createProSetting' }]) : []),
  ...(props.role.supportingRoles || []).flatMap((role, index) => [
    ...(!role.name.trim() ? [{ field: 'supportingRoles.' + index + '.name', label: '配角 ' + (index + 1) + ' 名称', page: 'createProSetting' }] : []),
  ]),
  ...(!props.role.storyTitle?.trim() || props.role.storyTitle.length > 15 ? [{ field: 'storyTitle', label: '故事名称', page: 'createProStory', tab: 'intro' as const }] : []),
  ...(!props.role.storyIntro?.trim() ? [{field:'storyIntro',label:'故事简介',page:'createProStory',tab:'intro' as const}] : []),
  ...(!props.role.opening.trim() ? [{ field: 'opening', label: '开场白', page: 'createProStory', tab: 'opening' as const }] : []),
]);
watch(() => [props.role.opening, props.role.before, props.role.after], () => {
  for (const key of ['opening', 'before', 'after'] as const) if (styleErrors.value[key]) checkStyleField(key);
});
const visibleIssues = computed(() => validationScope.value === 'all' ? missingRequired.value : missingRequired.value.filter(issue => issue.page === activePage.value && (!issue.tab || issue.tab === storyTab.value)));
const editorRoot = ref<HTMLElement>();
function focusIssue(issue: Issue) {
  if (issue.tab) storyTab.value = issue.tab;
  emit('navigate', issue.page);
  void nextTick(() => {
    const input = issue.field === 'name' ? nameInput.value : editorRoot.value?.querySelector<HTMLElement>('[data-budget-field="' + issue.field + '"] input, [data-budget-field="' + issue.field + '"] textarea');
    input?.focus(); input?.scrollIntoView({ block: 'center', behavior: 'auto' });
  });
}
const fieldNames = { characterName: '角色名称', identity: '角色人设', opening: '开场白' };
function fieldInvalid(key: string) { return attempted.value && visibleIssues.value[0]?.field === key; }
function fieldHelp(key: string) { return fieldInvalid(key) ? 'field-error-' + key : undefined; }
function removeSupport(index: number) {
  const role = props.role.supportingRoles?.[index];
  if (role && !props.busy) props.role.supportingRoles = props.role.supportingRoles?.filter((_, i) => i !== index);
}
const presets = STYLE_PRESETS.map((preset, index) => ({ ...preset, name: ['克制写实', '状态栏推进', '沉浸长文'][index] }));
function choosePreset(text: string) {
  if (!props.busy) props.role.replyStyle = text;
}
const pageCssIssues = computed(() => props.role.presentation?.runtime === 'isolated' && storyCss.value
  ? compileDisplayCss(storyCss.value, props.role.id).diagnostics.filter(issue => ['css_selector', 'css_content', 'css_page_position'].includes(issue.code))
  : []);
const previewInspection = computed(() => inspectPresentation(props.role.presentation, previewVariables.value));
watch(() => [props.role.id, store.app.key], () => { attempted.value = false; voicePickerOpen.value = false; voiceName.value = ''; backgroundBusy(false); });

</script>

<template>
  <div
    ref="editorRoot"
    class="advanced-editor"
    :class="`advanced-page-${activePage}`"
    :data-role-id="role.id"
  >
    <StatusStyleReview v-if="review" :field="review.field" :source="review.source" :proposal="review.proposal" :stale="reviewStale" :can-edit-original="review.original !== review.source" @cancel="review = undefined" @apply="applyReview" @edit="editOriginal" />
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
      <div v-if="activePage === 'createProStory'" class="story-lines">
        <button type="button" class="line-toggle" popovertarget="author-story-lines">世界线{{ lineIndex+1 }} <ChevronDown :size="13" /></button>
        <div id="author-story-lines" popover="auto" ref="lineMenu" class="line-menu">
          <div v-for="(line,i) in lines" :key="line.id"><button type="button" :title="issues[i].reason || undefined" @click="switchLine(i)">世界线{{ i+1 }}<i v-if="issues[i].reason" class="story-warning" /></button><button type="button" :disabled="busy || lines.length===1" :aria-label="'删除世界线'+(i+1)" @click="removeLine(i)"><Trash2 :size="16" /></button></div>
          <button type="button" :disabled="busy || lines.length>=5" :title="lines.length>=5?'一张卡最多 5 条世界线':undefined" @click="addLine"><Plus :size="16" />新增世界线</button>
        </div>
      </div>
    </nav>
    <button v-if="attempted && incomplete>1" class="button quiet" type="button" @click="revealLine(issues.findIndex(item=>!!item.reason))">还有 {{ incomplete }} 个故事未完成</button>

    <div class="advanced-layout">
      <form data-validation="managed" id="advanced-role-form" class="advanced-form" novalidate @submit.prevent="!testOnly && save(false)">
        <template v-if="displayStep">
          <AuthoringDisplayIntro />
          <section class="glass advanced-section display-work" aria-label="填作品">
            <label class="field" for="work-display-name">
              <span class="display-label">作品名称 <span aria-hidden="true">*</span><span class="advanced-field-counter">{{ role.name.length }} / 20</span></span>
              <input id="work-display-name" ref="nameInput" v-model="role.name" name="workName" aria-label="作品名称" :aria-invalid="!!nameError" :aria-describedby="nameError ? 'work-name-error' : undefined" maxlength="20" placeholder="给作品取一个读者能记住的名字，例如「雨停前的末班车」。" required :disabled="busy" />
            </label>
            <p v-if="nameError" id="work-name-error" class="advanced-error" role="alert">{{ nameError }}</p>
            <label class="field" for="work-display-subtitle">
              <span class="display-label">一句话介绍<span class="advanced-field-counter">{{ role.subtitle?.length || 0 }} / 120</span></span>
              <input id="work-display-subtitle" v-model="role.subtitle" aria-label="一句话介绍" maxlength="120" placeholder="例如：一位记得每位乘客，却总错过末班车的值班员。" :disabled="busy" @input="subtitleEdited = true" />
            </label>
            <label class="field display-introduction">
              <span class="display-label">作品简介<span class="advanced-field-counter">{{ role.introduction.length }} / 800</span></span>
              <small>列表页看到的介绍，不参与对话。</small>
              <textarea v-model="workIntroduction" aria-label="作品简介" rows="2" maxlength="800" placeholder="写下相遇的地点，再留一个悬念。例如：每晚十点，旧车站会为一位失约的乘客留灯。" :disabled="busy" />
            </label>
            <RoleArtworkEditor ref="artworkEditor" :role="role" :busy="busy || !!testOnly" @busy="emit('presentation-uploading', $event)" />
            <label class="field">
              <span class="display-label">作者的话<span class="advanced-field-counter">{{ role.authorNote?.length || 0 }} / 1500</span></span>
              <small>给读者看的说明，不参与对话。</small>
              <textarea v-model="role.authorNote" aria-label="作者的话" rows="4" maxlength="1500" :disabled="busy" placeholder="可以向读者打个招呼，介绍适合的玩法。例如：第一次见面，可以问问他为什么一直守着车站。" />
            </label>
          </section>
          <WorkPublishingFields v-if="!testOnly" v-model:pending-tag="pendingTag" :role="role" :busy="busy" v-model:visibility="visibility" />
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
          <MultiCastFields v-if="structuredCast" :role="role" :busy="busy" :invalid-field="attempted ? visibleIssues[0]?.field : undefined" />
          <section v-else class="glass advanced-section" aria-label="主角设定">
            <h3>主角设定</h3>
            <label class="field" data-budget-field="characterName" :class="{ 'field-invalid': fieldInvalid('characterName') }">
              <span class="advanced-field-label-row"><span>角色名称 <span class="advanced-required">*</span></span><small>Token：{{ fieldUsage(role.characterName) }}</small></span>
              <small v-if="carriedName">已带入刚才填写的角色名称。</small>
              <input v-model="role.characterName" aria-label="角色名称" required placeholder="填写角色在对白中使用的名字，例如「林舟」。" :disabled="busy" :aria-invalid="fieldInvalid('characterName')" :aria-describedby="fieldHelp('characterName')" /><small v-if="fieldInvalid('characterName')" :id="'field-error-' + ('characterName')" class="field-error">请填写{{ fieldNames['characterName'] }}。</small>
            </label>
            <AuthoringAgeStepper v-model="characterAge" :disabled="busy" />
            <label class="field" data-budget-field="identity" :class="{ 'field-invalid': fieldInvalid('identity') }">
              <span class="advanced-field-label-row"><span>角色人设 <span class="advanced-required">*</span></span><small>Token：{{ fieldUsage(characterProfileText) }}</small></span>
              <small>写清角色的身份、在意的事，以及这些特点怎样影响他说话和行动。</small>
              <textarea v-model="characterProfileText" aria-label="角色人设" required rows="8" :disabled="busy" :aria-invalid="fieldInvalid('identity')" :aria-describedby="fieldHelp('identity')" :placeholder="authoringCopy.persona" /><small v-if="fieldInvalid('identity')" :id="'field-error-' + ('identity')" class="field-error">请填写{{ fieldNames['identity'] }}。</small>
            </label>
          </section>
          <template v-if="!structuredCast">
          <section v-for="(support, index) in role.supportingRoles" :key="support.id" class="glass advanced-section" :aria-label="'配角 ' + (index + 1)">
            <div class="advanced-group-heading"><h3>配角 {{ index + 1 }}</h3><SupportingRoleDelete :name="support.name" :index="index + 1" :disabled="busy" @confirm="removeSupport(index)" /></div>
            <label class="field" :data-budget-field="'supportingRoles.' + index + '.name'" :class="{ 'field-invalid': fieldInvalid('supportingRoles.' + index + '.name') }">
              <span class="advanced-field-label-row"><span>角色名称 <span class="advanced-required">*</span></span><small>Token：{{ fieldUsage(support.name) }}</small></span>
              <input v-model="support.name" :aria-label="'配角 ' + (index + 1) + ' 角色名称'" required placeholder="填写配角在故事里的称呼，例如「陈站长」。" :disabled="busy" :aria-invalid="fieldInvalid('supportingRoles.' + index + '.name')" :aria-describedby="fieldHelp('supportingRoles.' + index + '.name')" /><small v-if="fieldInvalid('supportingRoles.' + index + '.name')" :id="'field-error-' + ('supportingRoles.' + index + '.name')" class="field-error">请填写配角 {{ index + 1 }} 角色名称。</small>
            </label>
            <AuthoringAgeStepper :model-value="support.age ?? 18" :disabled="busy" :label="'配角 ' + (index + 1) + ' 年龄'" @update:model-value="support.age = $event" />
            <label class="field" :data-budget-field="'supportingRoles.' + index + '.description'" :class="{ 'field-invalid': fieldInvalid('supportingRoles.' + index + '.description') }">
              <span class="advanced-field-label-row"><span>角色人设</span><small>Token：{{ fieldUsage(support.description) }}</small></span>
              <small>写清配角与主角的关系，以及他会在什么情况下帮忙或阻拦。</small>
              <textarea v-model="support.description" :aria-label="'配角 ' + (index + 1) + ' 角色人设'" rows="6" :disabled="busy" :aria-invalid="fieldInvalid('supportingRoles.' + index + '.description')" :aria-describedby="fieldHelp('supportingRoles.' + index + '.description')" placeholder="例如：陈站长是林舟的师父。他愿意替徒弟顶班，唯独不肯说起十年前那班晚点的车。" />
            </label>
          </section>
          <button type="button" class="button supporting-add" aria-label="添加配角" :disabled="busy || (role.supportingRoles?.length || 0) >= 9" @click="addSupportingRole"><Plus :size="18" />添加配角（{{ role.supportingRoles?.length || 0 }}/9）</button>
          </template>
          <section v-if="role.player" class="glass advanced-section" aria-label="玩家默认设定">
            <h3>用户设定</h3>
            <label class="field" data-budget-field="player.name">
              <span class="advanced-field-label-row"><span>玩家名称</span><small>Token：{{ fieldUsage(role.player.name) }}</small></span>
              <input v-model="role.player.name" aria-label="玩家名称" placeholder="填写其他角色称呼玩家时使用的名字，例如「小满」。" :disabled="busy" />
            </label>
            <fieldset class="player-gender" :disabled="busy"><legend>玩家性别</legend><label v-for="[value, label] in [['female', '女'], ['male', '男'], ['other', '其他']]" :key="value"><input v-model="role.player.gender" type="radio" :value="value" name="player-gender" />{{ label }}</label></fieldset>
            <label class="field" data-budget-field="player.description">
              <span class="advanced-field-label-row"><span>玩家初始设定</span><small>Token：{{ fieldUsage(role.player.description) }}</small></span>
              <small>玩家在这段关系里的身份。</small>
              <textarea v-model="role.player.description" aria-label="玩家初始设定" rows="5" :disabled="busy" placeholder="例如：你是刚到镇上的修表师，提着一只旧工具箱。来车站的第一件事，是找回父亲寄存的怀表。" />
            </label>
          </section>
          <AuthoringChatOptions :role="role" :disabled="busy" />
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
              @click="storyTab = tab.key"
            >
              {{ tab.name }}
            </button>
          </nav>
          <section v-show="storyTab === 'intro'" class="glass advanced-section" aria-label="故事名称">
            <label class="field" data-budget-field="storyTitle" :class="{ 'field-invalid': fieldInvalid('storyTitle') }"><span class="advanced-field-label-row">故事名称 * <small>{{ role.storyTitle?.length || 0 }}/15</small></span>
              <input v-model="role.storyTitle" aria-label="故事名称" placeholder="给这条世界线取名，例如「末班车重逢」。" maxlength="15" required :disabled="busy" :aria-invalid="fieldInvalid('storyTitle')" :aria-describedby="fieldHelp('storyTitle')" />
              <small v-if="fieldInvalid('storyTitle')" id="field-error-storyTitle" class="field-error">{{ role.storyTitle?.trim() ? '故事名称最多 15 个字' : '请填写故事名称' }}</small>
            </label>
          </section>
          <section v-show="storyTab === 'intro'" class="glass advanced-section" aria-label="故事简介">
            <label class="field" data-budget-field="storyIntro"><span>故事简介 *</span><textarea v-model="role.storyIntro" aria-label="故事简介" placeholder="写下这条世界线从哪里开始。例如：停运三年的末班车再次进站，你在空车厢里听见了熟悉的声音。" maxlength="300" required :disabled="busy" :aria-invalid="fieldInvalid('storyIntro')" :aria-describedby="fieldHelp('storyIntro')" /><small v-if="fieldInvalid('storyIntro')" id="field-error-storyIntro" class="field-error">请填写故事简介</small></label>
          </section>
          <section v-show="storyTab === 'intro'" class="glass advanced-section" aria-label="背景图片">
            <StoryBackgroundEditor :role="role" :busy="busy || !!testOnly" @uploading="backgroundBusy" />
          </section>
          <section v-show="storyTab === 'intro'" class="glass advanced-section" aria-label="开场卡片">
            <label class="field"><span>开场卡片</span><small>读者进入会话时看到的卡面，可放海报、角色档案或折叠说明。</small>
              <textarea :value="storyShowcase" aria-label="开场卡片" rows="12" :disabled="busy" :placeholder="authoringCopy.showcase" @input="updatePresentationField('showcase', ($event.target as HTMLTextAreaElement).value)" />
              <small v-for="(item, index) in previewInspection.diagnostics.filter(item => item.path === 'presentation.showcase')" :key="index" :class="item.level === 'error' ? 'advanced-error' : 'advanced-help'" role="status">开场卡片：{{ item.message }}</small>
            </label>
          </section>
          <section v-show="storyTab === 'opening'" class="glass advanced-section" aria-label="开场白与状态栏">
            <label class="field" data-budget-field="opening" :class="{ 'field-invalid': fieldInvalid('opening') || !!styleErrors.opening }">
              <span class="advanced-field-label-row"><span>开场白 <span class="advanced-required">*</span></span><small :class="{ 'advanced-error': !!styleErrors.opening }">Token：{{ fieldUsage(openingForModel(role.opening)) }}</small></span>
              <small>可使用状态栏支持的布局标签。模型只读取正文和对白，美化请写在样式代码中。</small>
              <small v-if="styleErrors.opening" id="opening-style-error" class="advanced-error" role="alert">{{ styleErrors.opening }}</small>
              <textarea @blur="checkStyleField('opening')" @paste="pastedField($event, 'opening')" v-model="role.opening" aria-label="开场白" required rows="10" :disabled="busy" :aria-invalid="fieldInvalid('opening') || !!styleErrors.opening" :aria-describedby="styleErrors.opening ? 'opening-style-error' : fieldHelp('opening')" :placeholder="authoringCopy.opening" /><small v-if="fieldInvalid('opening')" :id="'field-error-' + ('opening')" class="field-error">请填写{{ fieldNames['opening'] }}。</small>
            </label>
            <AuthoringRuleHelp v-if="styleErrors.opening" />
            <button v-if="styleErrors.opening && /<(?:mes|sce|scenario)\b/i.test(role.opening)" type="button" class="button quiet" :disabled="busy" @click="reviewField('opening')">预览标签转换</button>
            <details v-for="field in (['before', 'after'] as const)" :key="field" class="advanced-status-fold" :data-budget-field="field" :class="{ 'field-invalid': fieldInvalid(field) || !!styleErrors[field] }">
              <summary><span><Plus :size="18" /><strong>{{ field === 'before' ? '前置状态栏' : '后置状态栏' }}</strong><small>选填</small></span><span :class="{ 'advanced-error': !!styleErrors[field] }">Token：{{ Array.from(statusBarSource(role, field)).length }} <ChevronDown :size="18" /></span></summary>
              <label class="field">
                <span class="advanced-sr-only">{{ field === 'before' ? '前置状态栏' : '后置状态栏' }}</span>
                <small>{{ field === 'before' ? '显示在回复前，可用已声明的变量呈现当前时间、地点或天气。' : '显示在回复后，可用已声明的变量呈现本轮的好感度或任务进展。' }}</small>
                <small v-if="styleErrors[field]" :id="field + '-style-error'" class="advanced-error" role="alert">{{ styleErrors[field] }}</small>
                <textarea @blur="checkStyleField(field)" @paste="pastedField($event, field)" :value="statusBarSource(role, field)" :aria-label="field === 'before' ? '前置状态栏' : '后置状态栏'" :aria-invalid="fieldInvalid(field) || !!styleErrors[field]" :aria-describedby="styleErrors[field] ? field + '-style-error' : fieldHelp(field)" rows="10" :placeholder="authoringCopy[field]" :disabled="busy" @input="updatePresentationField(field, ($event.target as HTMLTextAreaElement).value)" />
              </label>
              <AuthoringRuleHelp v-if="styleErrors[field]" />
              <button v-if="styleErrors[field]" type="button" class="button quiet" :disabled="busy" @click="reviewField(field)">预览样式转换</button>
            </details>
            <p v-if="statusSourceError" class="advanced-error" role="alert">{{ statusSourceError }}</p>
          </section>
          <section v-show="storyTab === 'opening'" class="glass advanced-section" aria-label="输出规范">
            <label class="field" data-budget-field="outputRules">
              <span class="advanced-field-label-row"><span>输出规范</span><small>Token：{{ fieldUsage(outputRules) }}</small></span>
              <small>说明每轮回复要遵守的规则，例如什么事件会改变变量，读者能用哪些指令。</small>
              <textarea v-model="outputRules" aria-label="输出规范" rows="10" :placeholder="authoringCopy.output" :disabled="busy" />
            </label>
          </section>
          <section v-show="storyTab === 'opening'" class="glass advanced-section" aria-label="样式代码">
            <div class="field authoring-style-code">
              <div class="style-code-heading"><label for="authoring-css">样式代码</label><button ref="codeHelpTrigger" type="button" class="style-code-help" aria-label="样式代码帮助" :aria-expanded="codeHelpOpen" aria-controls="style-code-hint" :aria-describedby="codeHelpOpen ? 'style-code-hint' : undefined" @click="codeHelpOpen = !codeHelpOpen">?</button><HelpHint v-if="codeHelpOpen" id="style-code-hint" :anchor="codeHelpTrigger" @close="codeHelpOpen = false">可将拆分指令和你的代码发给 AI，它会自动帮你拆分，你只需把结果填入对应位置即可。</HelpHint></div>
              <small>填写卡面和正文使用的 CSS 选择器与样式，可在沙盒预览配色和排版。</small>
              <button type="button" class="button quiet split-prompt-button" :disabled="busy" @click="copySplitPrompt">复制拆分指令</button>
              <textarea id="authoring-css" :value="storyCss" aria-label="样式代码" rows="8" :placeholder="authoringCopy.css" :disabled="busy" :aria-invalid="previewInspection.diagnostics.some(item => item.path === 'presentation.css' && item.level === 'error')" aria-describedby="xyuno-css-diagnostics" @input="updatePresentationField('css', ($event.target as HTMLTextAreaElement).value)" />
              <AuthoringRuleHelp v-if="pageCssIssues.length || previewInspection.diagnostics.some(item => item.path === 'presentation.css')" />
              <div id="xyuno-css-diagnostics" role="status" aria-live="polite"><p v-for="(item, index) in previewInspection.diagnostics.filter(item => item.path === 'presentation.css' && item.level === 'error')" :key="index" :class="item.level === 'error' ? 'advanced-error' : 'advanced-help'">样式代码：{{ cssIssue(item.code, item.message) }}</p></div>
            </div>
            <button type="button" class="button advanced-preview-button" :disabled="busy" @click="storyTab = 'preview'"><Eye :size="18" />生成沙盒预览</button>
          </section>
          <section v-if="storyTab === 'preview'" class="sandbox-preview-section">
            <div v-if="sandboxFeedback && !testOnly" class="sandbox-feedback">
              美化效果与预期不一致？<button type="button" @click="sandboxFeedback({ ...role, stories: lines, variables: previewVariables }, variablesText)">点我反馈</button>
            </div>
            <ConversationPreview :role="role" :variables="previewVariables" allow-external-resources />
            <p v-if="previewInspection.diagnostics.some(item => item.level === 'error')" class="advanced-error" role="status">{{ previewInspection.diagnostics.filter(item => item.level === 'error').map(item => item.message).join('；') }}</p>
          </section>
          <template v-if="storyTab === 'prompt'">
            <section class="glass advanced-section">
              <label class="field" data-budget-field="prompt">
                <span class="advanced-field-label-row"><span>角色核心提示词</span><small>Token：{{ fieldUsage(role.prompt) }}</small></span>
                <textarea v-model="role.prompt" aria-label="角色核心提示词" rows="8" :disabled="busy" />
              </label>
              <label class="field" data-budget-field="postHistoryInstruction">
                <span class="advanced-field-label-row"><span>历史后置指令（选填）</span><small>Token：{{ fieldUsage(role.postHistoryInstruction) }}</small></span>
                <textarea v-model="role.postHistoryInstruction" aria-label="历史后置指令" :aria-invalid="postHistoryError"
                  :aria-describedby="postHistoryError ? 'post-history-error' : undefined" rows="4" :disabled="busy" />
              </label>
            </section>
            <section class="glass advanced-section" aria-label="回复参数">
              <h3>回复参数</h3>
              <label class="field"><span>带入消息数（条）</span><small>决定每次回复参考多少条近期消息。</small><input type="number" min="1" max="30" step="1" :value="role.contextPolicy?.recentMessages" :disabled="busy" placeholder="例如 12 条；留空使用默认值" @input="updateReplyParameter('recentMessages', $event)" /></label>
              <label class="field"><span>单次输入上限（字符）</span><small>填写读者每次发送消息可使用的字符数。</small><input type="number" min="1" max="100000" step="1" :value="role.contextPolicy?.maxInput" :disabled="busy" placeholder="例如 1000 字符；留空使用默认值" @input="updateReplyParameter('maxInput', $event)" /></label>
              <label class="field"><span>历史摘要触发点（字符）</span><small>设置历史对话累计多少字符后开始整理摘要。</small><input type="number" min="1" max="100000" step="1" :value="role.contextPolicy?.summaryTrigger" :disabled="busy" placeholder="例如 8000 字符；留空使用默认值" @input="updateReplyParameter('summaryTrigger', $event)" /></label>
            </section>
            <section class="glass advanced-section">
              <label class="field" data-budget-field="plotRules">
                <span class="advanced-field-label-row"><span>故事走向</span><small>Token：{{ fieldUsage(role.plotRules) }}</small></span>
                <small>写出剧情转折的条件和后果，让角色在读者做出选择后再推进故事。</small>
                <textarea v-model="role.plotRules" aria-label="故事走向" rows="11" :disabled="busy" :placeholder="authoringCopy.plot" />
              </label>
            </section>
            <section class="glass advanced-section">
              <label class="field" data-budget-field="replyStyle">
                <span class="advanced-field-label-row"><span>回复风格</span><small>Token：{{ fieldUsage(role.replyStyle) }}</small></span>
                <small>设定模型回复正文的文风，以及针对偏好模型的禁用清单。可补充叙事视角和收尾方式。</small>
                <textarea v-model="role.replyStyle" aria-label="回复风格" rows="6" :disabled="busy" placeholder="例如：用第一人称写短句，紧张时让角色停顿。用一个动作收尾，避免反复解释感受或替读者作答。" />
              </label>
              <span class="preset-title">预设描述词 · 点一下替换</span>
              <div class="advanced-chips" aria-label="回复风格模板"><button v-for="preset in presets" :key="preset.name" type="button" class="advanced-chip" :class="{ selected: role.replyStyle === preset.text }" :aria-pressed="role.replyStyle === preset.text" :disabled="busy" @click="choosePreset(preset.text)">{{ preset.name }}</button></div>
            </section>
          </template>
        </template>

                <nav class="authoring-page-navigation" aria-label="上下页切换">
          <button v-if="sequenceIndex > 0" type="button" class="authoring-text-step" aria-label="上一页" :disabled="busy" @click="navigateRelative(-1)">← 上一页</button>
          <button v-if="sequenceIndex < pageSequence.length - 1" type="button" class="authoring-text-step next-page" aria-label="下一页" :disabled="busy" @click="navigateRelative(1)">下一页 →</button>
        </nav>
        <p v-if="extrasError || contextError" :id="postHistoryError ? 'post-history-error' : undefined" class="advanced-error" role="alert">{{ extrasError || contextError }}</p>
                <AuthoringFooter v-if="!testOnly">
          <div class="advanced-save-actions" :class="{ 'advanced-save-secondary': page !== 'createProBasic' }" style="width:100%">
            <AuthoringBudget :budget="budget" :reason="busy ? busyReason : backgroundUploading ? '正在上传图片…' : extrasError || (overIndex >= 0 && overIndex !== lineIndex ? issues[overIndex].reason : contextError || statusSourceError || stylePlacementError)" />
            <button type="button" class="button" :disabled="busy" @click="emit('draft')">暂存草稿</button>
            <button
              type="submit"
              form="advanced-role-form"
              class="button primary"
              :disabled="saveDisabled && blockedIndex<0 || busy" :aria-disabled="saveDisabled || blockedIndex>=0"
              @click="blockedIndex>=0 && ($event.preventDefault(), revealLine(blockedIndex))"
            >
              {{ uploading ? '正在上传图片…' : '提交' }}</button>
          </div>
        </AuthoringFooter>
      </form>
    </div>
  </div>
</template>

<style scoped>
.story-lines { align-self: center; margin-left: -12px; }
.story-warning { display:inline-block; width:6px; height:6px; border-radius:50%; background:var(--danger-text); margin-left:5px; }
.advanced-save-actions [aria-disabled=true] { background:var(--surface); color:var(--muted); box-shadow:none; }
.line-toggle { display: inline-flex; align-items: center; gap: 5px; height: 34px; min-height: 34px; padding: 0 11px; border: .75px solid hsl(0 0% 100% / .22); border-radius: 999px; background: rgb(0 0 0 / .12); color: var(--ink); font: 400 var(--text-13)/1 var(--serif); white-space: nowrap; anchor-name: --author-story-lines; }
.line-toggle svg { width: 13px; height: 13px; flex: none; }
.line-menu { position: fixed; position-anchor: --author-story-lines; inset: auto; top: anchor(bottom); right: anchor(right); margin: 4px 0; padding: 8px; border: 0; border-radius: 14px; color: var(--ink); background: var(--paper); box-shadow: var(--shadow); }
.line-menu div, .line-menu button { display: flex; align-items: center; }
.line-menu button { gap: 8px; min-height: 44px; border: 0; color: inherit; background: transparent; }
.line-menu > button { width: 100%; border-top: 1px solid var(--line); }
.line-menu button:disabled { color: var(--muted); }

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
.advanced-editor:not(.advanced-page-createProBasic) :is(.advanced-section, .v45-nested-card) { padding: 13px; gap: 3cqi; border-radius: 23px; }
.advanced-editor:not(.advanced-page-createProBasic) :is(h3, .advanced-fold-summary strong) { font-size: var(--text-15); font-weight: 600; margin: 0; }
.advanced-editor:not(.advanced-page-createProBasic) h4 { font-size: var(--text-12); font-weight: 600; }
.advanced-editor:not(.advanced-page-createProBasic) .advanced-required { position: static; display: inline; margin-left: .2em; color: var(--danger-text); font-size: var(--text-12); }
.advanced-editor:not(.advanced-page-createProBasic) .field { display: grid; gap: 2cqi; font-size: var(--text-13); font-weight: 500; }
.advanced-editor:not(.advanced-page-createProBasic) .field :is(input, textarea, select) { min-width: 0; width: 100%; font-size: var(--text-13); font-weight: 400; border-radius: 13px; }
.advanced-editor:not(.advanced-page-createProBasic) :is(.advanced-help, .field > small, .voice-selected) { color: var(--muted); font-size: var(--text-12); font-weight: 400; line-height: 1.6; }
.advanced-field-label-row { display: flex; justify-content: space-between; align-items: baseline; gap: 2%; }
.advanced-field-label-row small { font-size: var(--text-12); font-weight: 400; color: var(--muted); white-space: nowrap; }
.advanced-editor:not(.advanced-page-createProBasic) .button:where(:not(.supporting-add)) { width: auto; flex: 0 0 auto; min-height: 3.4em; height: 3.4em; padding: 0 3.3%; border-radius: 14px; font-size: var(--text-13); font-weight: 500; white-space: nowrap; }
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
.sandbox-feedback { text-align: right; color: var(--muted); font-size: var(--text-13); }
.sandbox-feedback button {
  background: none; border: 0; color: var(--accent); font: inherit; cursor: pointer;
  padding: 8px 0 8px 4px; text-decoration: underline; text-underline-offset: 3px;
}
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
