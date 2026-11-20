<script setup lang="ts">
import { cacheEditorRecovery } from '../store';
import { creatorMaterials, prepareOpening, renderOpening } from '../../shared/creator-content.mjs';
import { inspect as inspectStylePlacement, inspectAuthoringFields } from '../../shared/status-bar-rules.mjs';
import { thinkingPhrases } from '../../shared/thinking-phrases.mjs';
import { creatorInput, finalizeQuickRole, hasQuickPresentation, cleanCreatorText } from '../services/finalize-quick-role';
import { migrateArtworkPreferences } from '../services/authoring-artwork';
import RoleArtworkEditor from '../components/RoleArtworkEditor.vue';
import WorkPublishingFields from '../components/WorkPublishingFields.vue';
import AuthoringDisplayIntro from '../components/AuthoringDisplayIntro.vue';
import AuthoringFooter from '../components/AuthoringFooter.vue';
import AuthoringBudget from '../components/AuthoringBudget.vue';
import BackButton from '../components/BackButton.vue';
import { operationError } from '../services/error-feedback';
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import {
  ArrowRight,
  BookOpen,
  Check,
  ImagePlus,
  Layers,
  LoaderCircle,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Users,
  WandSparkles,
  X,
} from '@lucide/vue';
import {
  app,
  navigate,
  back,
  notify,
  persist,
  saveRole,
  deleteRole,
  openSession,
  callCreatorAI,
  uploadPortrait,
  uid,
  businessClient,
} from '../store';
import type { Chapter, RoleCard, Story } from '../types';
import { validateRoleVariables, compileStatusBars } from '../services/status-bar-source';
import AdvancedRoleEditor from '../components/AdvancedRoleEditor.vue';
import RoleCardView from '../components/RoleCard.vue';
import { validateContextPolicy } from '../../shared/context-policy.mjs';
import { inspectPresentation } from '../../shared/role-presentation.mjs';
import { validateCharacterExtras } from '../../shared/character-contract.mjs';
import {
  CHARACTER_CARD_LIMIT,
} from '../../shared/work-budget.mjs';
import { authoringCharacters as characterCardCharacters } from '../services/authoring-budget';
import '../styles/studio.css';
import { cropImage } from '../services/image-crop';
import { productList } from '../services/catalog';
import { creatorStatuses, currentPublicationVisibility, submitCreatorPublication } from '../services/creator-publication';
import { creatorCards, creatorDraftCards, retainRecentDrafts } from '../services/creator-drafts';
import { roleEditorTarget } from '../services/role-editor';
import { isLocalWork, localWorkKey, publicationVisibilityKey, savedPublicationVisibility, type PublicationVisibility } from '../services/publication-visibility';
import PureChatModeControl from '../components/PureChatModeControl.vue';
const cropBeforeUpload = ref(false);
const quickValidation = ref(false);
const quickErrors = computed(() => ({
  name: quickValidation.value && !role.name.trim() ? '请填写角色名称。' : '',
  identity: quickValidation.value && !role.identity.trim() && !role.personality.trim() ? '请填写角色描述。' : '',
}));

const id = uid;
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const stamp = () => new Date().toISOString();
const blankRole = (): RoleCard => ({
  id: id(),
  sourcePublicationId: undefined,
  artwork: undefined,
  name: '',
  characterName: '',
  age: undefined,
  outputRules: '',
  storyTags: [],
  backgroundImageId: '',
  voiceConfigurationId: '',
  statusBarMode: undefined,
  authorNote: '',
  cardType: 'single',
  source: 'original',
  player: { name: '', gender: 'unspecified', description: '' },
  supportingRoles: [],
  storyTitle: '',
  plotRules: '',
  replyStyle: '',
  innerOs: true,
  pureChat: { enabled: false, supplementalDescription: true, beforeStatus: true, afterStatus: true },
  displayRules: [],
  commands: [],
  subtitle: '',
  introduction: '',
  tags: [],
  categories: [],
  cover: '',
  imageId: '',
  identity: '',
  personality: '',
  scenario: '',
  opening: '',
  before: '',
  after: '',
  presentation: undefined,
  configurationId: '',
  allowStories: false,
  variables: {},
  contextPolicy: undefined,
  version: 0,
  updatedAt: stamp(),
});
const blankStory = (): Story => ({
  id: id(),
  name: '',
  subtitle: '',
  introduction: '',
  tags: [],
  cover: '',
  imageId: '',
  opening: '',
  prompt: '',
  castIds: [],
  chapters: [],
  updatedAt: stamp(),
  builtIn: false,
});
const role = reactive<RoleCard>(blankRole());
const openingStyleError = ref('');
watch(() => role.id, () => { openingStyleError.value = ''; });
const story = reactive<Story>(blankStory());
// Editor inputs stay private to this mounted editor until an explicit save.
const publicationVisibility = ref<PublicationVisibility>('private');
const visibilityReady = ref(false), visibilityLoading = ref(false);
const savedRoleStatus = ref('draft');
let visibilityTouched = false;
const rolePages = [
  'createPro',
  'createSimple',
  'createAI',
  'createProBasic',
  'createProSetting',
  'createProStory',
  'createProModel',
];
const storyPages = ['storyCreate', 'editor', 'castManage', 'publishCheck'];
const isRoleEditor = computed(() => rolePages.includes(app.route.page));
const isStoryEditor = computed(() => storyPages.includes(app.route.page));
type RoleEditorMode = 'simple' | 'professional' | 'ai';
const editorMode = (page: string): RoleEditorMode =>
  page === 'createSimple'
    ? 'simple'
    : page === 'createAI'
      ? 'ai'
      : 'professional';
const roleMode = computed(() => editorMode(app.route.page));
const isAdvancedRolePage = computed(() =>
  [
    'createPro',
    'createProBasic',
    'createProSetting',
    'createProStory',
    'createProModel',
  ].includes(app.route.page),
);
const roleVariablesText = ref('{}');
const roleVariablesError = computed(() => {
  try {
    if (isAdvancedRolePage.value) compileStatusBars(role);
    const value = JSON.parse(roleVariablesText.value || '{}');
    return validateRoleVariables(value);
  } catch (error) {
    return error instanceof SyntaxError ? '变量定义不是有效的 JSON，请修正后再保存；当前输入仍保留。' : (error as Error).message;
  }
});
const roles = computed(() => app.data.roles);
const editableStories = computed(() =>
  app.data.stories.filter((item) => !item.builtIn),
);
const currentRole = computed(() =>
  app.data.roles.find((item) => item.id === role.id),
);
const currentStory = computed(() =>
  app.data.stories.find((item) => item.id === story.id),
);
const storyTags = computed({
  get: () => story.tags.join('，'),
  set: (value: string) => {
    story.tags = [
      ...new Set(
        value
          .split(/[,，、]/)
          .map((tag) => tag.trim())
          .filter(Boolean),
      ),
    ].slice(0, 12);
  },
});
type RoleStatusFilter = 'pending' | 'approved' | 'rejected' | 'local' | 'draft';
const roleStatusFilter = ref<RoleStatusFilter>('approved');
const publicationStatuses = ref<Record<string, string>>({});
let publicationLoad = 0;
const creatorResults = new Map<string, { data: any; fallback: boolean; source: string }>();
const idea = ref(''),
  error = ref(''),
  saving = ref(false),
  submitting = ref(false),
  generating = ref(false),
  uploading = ref(false),
  removeId = ref('');
const chapterId = ref(''),
  draftStatus = ref(''),
  loadedKey = ref('');
const editorInstance = ref(0);
let loading = false,
  dirty = false,
  active = true,
  workspace = app.data,
  loadedDraft = false;
let stagedContent = '';
let retentionTask: Promise<void> | undefined;
const unavailable = computed(
  () =>
    app.busy ||
    saving.value || submitting.value ||
    generating.value ||
    uploading.value || visibilityLoading.value,
);
const cardLength = computed(() => characterCardCharacters(role));
const chapter = computed(() =>
  story.chapters.find((item) => item.id === chapterId.value),
);
const versions = computed(
  () =>
    (app.data.drafts['storyVersions:' + story.id] as
      { at: string; story: Story }[] | undefined) || [],
);
const roleStatus = (roleId: string) => {
  // Review results can outlive a deleted work. They must not classify its
  // surviving manual draft as a local/reviewed work until the next refresh.
  if (!roles.value.some(role => role.id === roleId)) return 'draft';
  const status = publicationStatuses.value[roleId];
  if (status === 'pending' || status === 'approved') return status;
  if (status === 'rejected') return 'rejected';
  if (status === 'local' || (!status && roles.value.some(role => role.id === roleId) && isLocalWork(app.data.drafts, roleId))) return 'local';
  return 'draft';
};
const roleCards = computed(() => creatorCards(roles.value, app.data.drafts, publicationStatuses.value));
const shownRoleCards = computed(() =>
  roleStatusFilter.value === 'draft'
    ? creatorDraftCards(roles.value, app.data.drafts, Object.fromEntries(roleCards.value.map(card => [card.id, roleStatus(card.id)])))
    : roleCards.value.filter(
    (item) =>
      roleStatus(item.id) === roleStatusFilter.value || (roleStatusFilter.value === 'local' && roleStatus(item.id) === 'draft'),
  ),
);
const roleStatusLabel = (filter: RoleStatusFilter) =>
  filter === 'pending'
      ? '审核中'
      : filter === 'approved'
        ? '已发布'
        : filter === 'rejected'
          ? '未通过'
          : filter === 'local' ? '本地' : '草稿';
const allowedCast = computed(() =>
  roles.value.filter((item) => item.allowStories),
);
const checklist = computed(() => [
  { label: '作品名称', done: !!story.name.trim() },
  { label: '作品简介', done: !!story.introduction.trim() },
  {
    label: '至少一章完整正文',
    done: story.chapters.some((item) => item.title.trim() && item.text.trim()),
  },
  {
    label: '参演角色均已授权故事创作',
    done:
      story.castIds.length > 0 &&
      story.castIds.every((key) =>
        roles.value.some((item) => item.id === key && item.allowStories),
      ),
  },
]);
function draftKey() {
  return isRoleEditor.value
    ? 'role:' + role.id
    : isStoryEditor.value
      ? 'story:' + story.id
      : '';
}
function rememberRoleEditor(key = role.id, mode = roleMode.value) {
  const previous = app.data.drafts['roleEditor:' + key] as { group?: string } | undefined;
  app.data.drafts['roleEditor:' + key] = { mode, group: previous?.group || key };
}
function draftContent(value: RoleCard | Story) {
  const { updatedAt: _updatedAt, ...content } = value;
  return JSON.stringify(content);
}
function editorContent() {
  return JSON.stringify([
    draftContent(isRoleEditor.value ? role : story),
    isRoleEditor.value ? roleVariablesText.value : '',
    isRoleEditor.value ? idea.value : '',
    isRoleEditor.value ? publicationVisibility.value : '',
  ]);
}
function stageDraft() {
  if (
    loading ||
    !app.authenticated ||
    (!isRoleEditor.value && !isStoryEditor.value)
  )
    return;
  if (isStoryEditor.value && currentStory.value?.builtIn) return;
  dirty = editorContent() !== stagedContent;
  draftStatus.value = dirty ? '修改尚未保存' : '';
  if (dirty) cacheEditorRecovery(draftKey(), { content: copy(isRoleEditor.value ? role : story), variables: roleVariablesText.value, idea: idea.value, visibility: publicationVisibility.value });
}
function load() {
  if (workspace !== app.data) {
    creatorResults.clear();
    workspace = app.data;
    loadedKey.value = '';
    dirty = false;
  }
  const kind = isRoleEditor.value ? 'role' : isStoryEditor.value ? 'story' : '';
  if (!kind) {
    loadedKey.value = '';
    loadedDraft = false;
    visibilityLoading.value = false;
    return;
  }
  // All creation modes/steps edit the same in-memory card and ID.
  const routeKey = kind + ':' + (app.route.id || 'new') + ':' + (app.route.draft ? 'draft' : 'saved');
  if (loadedKey.value === routeKey) return;
  editorInstance.value += 1;
  visibilityReady.value = false;
  visibilityLoading.value = false;
  visibilityTouched = false;
  savedRoleStatus.value = 'draft';
  loading = true;
  error.value = '';
  idea.value = '';
  draftStatus.value = '';
  const saved =
    kind === 'role'
      ? roles.value.find((item) => item.id === app.route.id)
      : app.data.stories.find((item) => item.id === app.route.id);
  if (kind === 'story' && saved && (saved as Story).builtIn) {
    Object.assign(story, copy(saved));
    error.value = '内置故事为只读内容，请新建自己的作品。';
    loadedKey.value = routeKey;
    loading = false;
    return;
  }
  // Formal works and manual drafts are independent entry points. A newer
  // draft is only a fallback when there is no saved work to edit.
  const cache = app.route.id && (kind !== 'role' || app.route.draft || !saved)
    ? app.data.drafts[kind + ':' + app.route.id]
    : undefined;
  loadedDraft = kind === 'role' && !!cache;
  if (kind === 'role') {
    quickValidation.value = false;
    Object.assign(
      role,
      blankRole(),
      copy((cache || saved || {}) as Partial<RoleCard>),
    );
    if (!cache && !saved && roleMode.value === 'professional') {
      role.presentation = { version: 2, shell: 'none' };
      role.contextPolicy = { recentMessages: 10 };
    }
    if (roleMode.value === 'professional') {
      // Normalize before recording the editor's initial comparison baseline.
      role.presentation = { ...role.presentation, version: 2, runtime: 'isolated' };
    }
    if (app.route.id) role.id = app.route.id;
    roleVariablesText.value = String(
      loadedDraft
        ? app.data.drafts['roleVariables:' + role.id] ?? JSON.stringify(role.variables || {}, null, 2)
        : JSON.stringify(role.variables || {}, null, 2),
    );
    idea.value = loadedDraft ? String(app.data.drafts['roleIdea:' + role.id] || '') : '';
    publicationVisibility.value = loadedDraft
      ? savedPublicationVisibility(app.data.drafts, role.id) ?? 'private'
      : 'private';
  } else {
    Object.assign(
      story,
      blankStory(),
      copy((cache || saved || {}) as Partial<Story>),
    );
    if (app.route.id) story.id = app.route.id;
    chapterId.value = story.chapters[0]?.id || '';
  }
  loadedKey.value = routeKey;
  stagedContent = editorContent();
  dirty = false;
  loading = false;
  if (cache) draftStatus.value = '已恢复未完成的草稿';
  if (kind === 'role') void resolvePublicationVisibility();
}
async function resolvePublicationVisibility(): Promise<boolean> {
  if (visibilityReady.value) return true;
  const client = businessClient(), owner = app.data, key = app.key;
  const target = role.id, instance = editorInstance.value;
  const work = client?.works.get(target);
  if (!client || !work) { visibilityReady.value = true; return true; }
  const current = () => active && owner === app.data && key === app.key && client === businessClient()
    && instance === editorInstance.value && role.id === target && isRoleEditor.value;
  visibilityLoading.value = true;
  try {
    const [publications, reviews] = await Promise.all([client.list('/publications'), client.list('/creator/reviews')]);
    if (!current()) return false;
    const actual = currentPublicationVisibility(work.id, publications, reviews);
    const intended = loadedDraft && owner.drafts['role:' + target]
      ? savedPublicationVisibility(owner.drafts, target)
      : undefined;
    savedRoleStatus.value = creatorStatuses(client.works, publications, reviews, owner.drafts)[target] || 'draft';
    if (!visibilityTouched) {
      loading = true;
      // Both editors restore saved publication intent, otherwise the real state.
      publicationVisibility.value = intended ?? actual;
      loading = false;
      if (!dirty) stagedContent = editorContent();
    }
    visibilityReady.value = true;
    return true;
  } catch (e) {
    if (current()) error.value = operationError(e, '发布范围加载失败，输入已保留，请重试保存。');
    return false;
  } finally {
    if (current()) visibilityLoading.value = false;
  }
}
watch(() => [app.route.page, app.route.id, app.route.draft, app.authenticated, app.data], load, {
  immediate: true,
});
async function refreshPublicationStatuses() {
  const attempt = ++publicationLoad;
  const client = businessClient(), owner = app.key;
  if (!app.authenticated || !app.ready || !['myCreation', 'myCharacters'].includes(app.route.page)) return;
  if (!client || !app.businessMode) {
    try { await enforceDraftRetention(); } catch (e) { error.value = operationError(e); }
    return;
  }
  try {
    const [rows, publications] = await Promise.all([productList('/creator/reviews'), client.list('/publications')]);
    if (!active || attempt !== publicationLoad || owner !== app.key || client !== businessClient() || !['myCreation', 'myCharacters'].includes(app.route.page)) return;
    publicationStatuses.value = creatorStatuses(client.works, publications, rows, app.data.drafts);
    await enforceDraftRetention();
  } catch (e) {
    if (active && attempt === publicationLoad && owner === app.key) error.value = operationError(e, '审核状态加载失败，请刷新重试。');
  }
}
function enforceDraftRetention(): Promise<void> {
  if (retentionTask) return retentionTask;
  const task = runDraftRetention();
  retentionTask = task;
  void task.finally(() => {
    if (retentionTask === task) retentionTask = undefined;
  }).catch(() => {});
  return task;
}
async function runDraftRetention() {
  const owner = app.data, key = app.key, client = businessClient();
  const current = () => owner === app.data && key === app.key && client === businessClient() && app.authenticated && !app.busy && !app.saveError;
  if (!current()) return;
  const count = await retainRecentDrafts({
    owner, current,
    statuses: async () => {
      let statuses: Record<string, string> = {};
      if (client) {
        const [reviews, publications] = await Promise.all([productList('/creator/reviews'), client.list('/publications')]);
        if (!current()) return {};
        statuses = creatorStatuses(client.works, publications, reviews, owner.drafts);
      }
      for (const card of creatorCards(owner.roles, owner.drafts))
        if (!client || !client.works.has(card.id)) statuses[card.id] = owner.roles.some(role => role.id === card.id) && isLocalWork(owner.drafts, card.id) ? 'local' : 'draft';
      return statuses;
    },
    remove: (id, status) => status === 'draft' ? deleteRole(id, false, { draft: true, retention: true }) : removeRoleDraft(id),
  });
  if (count && current()) notify(`已保留最近 5 条草稿，移除 ${count} 条更早草稿。`);
}
watch(() => [app.route.page, app.key, app.businessMode, app.ready], () => {
  publicationLoad++;
  publicationStatuses.value = {};
  void refreshPublicationStatuses();
}, { immediate: true });
const refreshOnFocus = () => { if (document.visibilityState === 'visible') void refreshPublicationStatuses(); };
window.addEventListener('focus', refreshOnFocus);
document.addEventListener('visibilitychange', refreshOnFocus);
const reviewPoll = setInterval(refreshOnFocus, 15000);
watch(role, () => stageDraft(), { deep: true, flush: 'sync' });
watch(story, () => stageDraft(), { deep: true, flush: 'sync' });
watch(
  roleVariablesText,
  (value) => {
    if (loading) return;
    if (!roleVariablesError.value) role.variables = JSON.parse(value || '{}');
    stageDraft();
  },
  { flush: 'sync' },
);
watch(idea, () => stageDraft(), { flush: 'sync' });
watch(publicationVisibility, () => {
  if (!loading) visibilityTouched = true;
  stageDraft();
}, { flush: 'sync' });
onBeforeUnmount(() => {
  active = false;
  publicationLoad++;
  clearInterval(reviewPoll);
  window.removeEventListener('focus', refreshOnFocus);
  document.removeEventListener('visibilitychange', refreshOnFocus);
});
function routeRole(page: string) {
  if (unavailable.value) return;
  navigate({ page, id: role.id, ...(app.route.draft ? { draft: true } : {}) });
}
function routeStory(page: string) {
  if (unavailable.value) return;
  navigate({ page, id: story.id });
}
function beginRole(page: string) {
  navigate({ page, id: id() });
}
function editRole(card: RoleCard) {
  if (unavailable.value) return;
  const preferDraft = roleStatusFilter.value === 'draft'
    || (roleStatusFilter.value === 'local' && !roles.value.some((item) => item.id === card.id));
  navigate(roleEditorTarget(card, app.data.drafts, preferDraft));
}
async function openRole(card: RoleCard) {
  if (unavailable.value) return;
  // Legacy AI copies may have a conversation on their linked saved version.
  const meta = app.data.drafts['roleEditor:' + card.id] as { group?: string } | undefined;
  const group = meta?.group ? app.data.drafts['roleEditorGroup:' + meta.group] : undefined;
  const related = new Set([card.id, ...Object.values((group || {}) as Record<string, string>)]);
  const sessions = app.data.sessions.filter(item => item.kind === 'role' && related.has(item.contentId))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const session = sessions.find(item => item.contentId === card.id) || sessions[0];
  const owner = app.data, client = businessClient();
  // A manual draft can exist only in preferences. Materialize its own private
  // work before opening a conversation, keeping the draft and creation mode.
  saving.value = true;
  error.value = '';
  try {
    if (!session && !owner.roles.some(item => item.id === card.id)) {
      const draft = { ...copy(card), name: card.name.trim() || '未命名角色' };
      const saved = client ? await client.createDraftWork(draft) : draft;
      if (!active || owner !== app.data || client !== businessClient()) return;
      owner.roles.push(saved);
    }
    await openSession(session?.contentId || card.id, 'role');
  }
  catch (e) {
    if (active && owner === app.data) error.value = operationError(e);
  } finally { saving.value = false; }
}
function beginStory() {
  navigate({ page: 'storyCreate', id: id() });
}
async function saveCharacter(chat = false) {
  if (unavailable.value) return;
  openingStyleError.value = inspectStylePlacement(role.opening).message;
  const placementProblem = inspectAuthoringFields(role)[0];
  if (placementProblem) { error.value = placementProblem.message; return; }
  submitting.value = true;
  const owner = app.data, target = role.id;
  let fallback = creatorResults.get(target)?.fallback || false, finalized = false;
  try {
    if (!await resolvePublicationVisibility()) return;
    if (!active || owner !== app.data || target !== role.id) return;
    // Validate required form fields before spending an inference request.
    if (app.route.page === 'createSimple' && !currentRole.value && !hasQuickPresentation(role)
      && role.name.trim() && (role.identity.trim() || role.personality.trim())
      && cardLength.value <= CHARACTER_CARD_LIMIT) {
      const source = JSON.stringify(creatorInput(role));
      let result = creatorResults.get(target);
      if (!result || result.source !== source) {
        result = { ...await callCreatorAI(source, { json: true }), source };
        if (!active || owner !== app.data || target !== role.id || app.route.page !== 'createSimple') return;
        if (source !== JSON.stringify(creatorInput(role))) {
          error.value = '开场白或角色设定已修改，请重新提交以润色最新内容。';
          return;
        }
        creatorResults.set(target, result);
      }
      fallback = result.fallback;
      Object.assign(role, finalizeQuickRole(copy(role), result.data));
      finalized = true;
      roleVariablesText.value = JSON.stringify(role.variables || {}, null, 2);
    }
    // Complex/manual creation uses the same step-2 contract, without a second AI chain.
    if (!finalized && !/<[a-z][\w:-]*(?:\s|>|\/)/i.test(role.opening)) role.opening = renderOpening(prepareOpening(creatorInput(role)), role.characterName || role.name);
    await saveCharacterPrepared(chat, fallback);
  } catch (e) {
    if (active && owner === app.data && target === role.id) { error.value = operationError(e); stageDraft(); }
  } finally { submitting.value = false; }
}
async function saveCharacterPrepared(chat = false, fallback = false) {
  try {
    validateCharacterExtras(role);
  } catch (problem) {
    error.value = (problem as Error).message;
    stageDraft();
    return;
  }
  let contextPolicy: RoleCard['contextPolicy'];
  try {
    const normalized = validateContextPolicy(role.contextPolicy);
    contextPolicy = role.contextPolicy == null ? undefined : normalized;
  } catch (e) {
    const detail = (e as Error).message
      .replaceAll('contextPolicy', '上下文设置')
      .replaceAll('compressionTrigger', '压缩触发比例')
      .replaceAll('compressionTarget', '压缩目标比例')
      .replaceAll('recentTurns', '保留最近轮数');
    error.value = `上下文设置未通过检查：${detail} 原设定已保留，请检查该草稿的上下文参数。`;
    return;
  }
  if (roleVariablesError.value) {
    error.value = roleVariablesError.value;
    return;
  }
  const presentation = inspectPresentation(role.presentation, role.variables);
  if (!presentation.valid) {
    const detail = presentation.diagnostics
      .filter((item) => item.level === 'error')
      .map((item) => `${item.path}：${item.message}`)
      .join('；');
    error.value = `展示模板未通过检查：${detail} 当前输入仍保留，请到「故事设定 → 开场白」中修正。`;
    stageDraft();
    return;
  }
  if (
    !role.name.trim() ||
    (!role.identity.trim() && !role.personality.trim())
  ) {
    quickValidation.value = true;
    error.value = '';
    void nextTick(() => { const input = document.getElementById(!role.name.trim() ? 'quick-role-name' : 'quick-role-identity'); input?.focus(); input?.scrollIntoView({ block: 'center' }); });
    return;
  }
  if (cardLength.value > CHARACTER_CARD_LIMIT) {
    error.value =
      '角色卡当前为 ' +
      cardLength.value.toLocaleString() +
      ` Token，最多允许 ${CHARACTER_CARD_LIMIT} Token，请精简后保存。`;
    return;
  }
  if (
    role.configurationId &&
    !app.configurations.some(
      (item) => item.id === role.configurationId && item.available,
    )
  ) {
    error.value = '原音色已不可用，请重新选择。';
    return;
  }
  saving.value = true;
  error.value = '';
  const owner = app.data,
    target = role.id;
  const client = businessClient(), key = app.key;
  const requestedVisibility = publicationVisibility.value;
  const previousLocal = owner.drafts[localWorkKey(target)];
  let localStateChanged = false;
  const publish = isAdvancedRolePage.value || app.route.page === 'createSimple';
  const previousRole = currentRole.value ? copy(currentRole.value) : undefined;
  const next = {
    ...copy(role),
    name: role.name.trim(),
    contextPolicy,
    presentation: presentation.presentation,
    version: (previousRole?.version || 0) + 1,
    updatedAt: stamp(),
  };
  const editorCurrent = () =>
    active && owner === app.data && role.id === target && isRoleEditor.value;
  let saved = false;
  try {
    next.artwork = await migrateArtworkPreferences(next, String(client?.account.account_id || ''), uploadPortrait);
    if (!editorCurrent()) return false;
    validateCharacterExtras(next);
    rememberRoleEditor();
    app.data.drafts[publicationVisibilityKey(target)] = requestedVisibility;
    await saveRole(next, false);
    saved = true;
    if (!editorCurrent()) return;
    if (editorCurrent()) {
      loading = true;
      Object.assign(
        role,
        app.data.roles.find((item) => item.id === target) || next,
      );
      loading = false;
      dirty = false;
    }
    if (client && publish) {
      await submitCreatorPublication(client, target, requestedVisibility,
        () => editorCurrent() && key === app.key && client === businessClient());
    } else if (!client && requestedVisibility !== 'private') {
      throw new Error('作品已保留，当前连接无法提交审核，请重新连接后重试。');
    }
    if (!editorCurrent()) return;
    if (requestedVisibility === 'private') owner.drafts[localWorkKey(target)] = true;
    else delete owner.drafts[localWorkKey(target)];
    localStateChanged = true;
    // Formal submission does not delete an independently saved manual draft.
    // Only explicit draft deletion and the five-draft retention rule remove it.
    await persist();
    if (!editorCurrent()) return;
    roleStatusFilter.value = requestedVisibility === 'private' ? 'local' : publish ? 'pending' : savedRoleStatus.value as RoleStatusFilter;
    creatorResults.delete(target);
    notify(fallback ? 'AI 润色未完成，已用默认样式创建，请检查开场白。' : requestedVisibility === 'private' ? '作品已保存到本地。' : publish ? '作品已提交审核。' : '作品已保存，发布范围保持不变。');
    if (chat) await openSession(target, 'role', true);
    else navigate({ page: 'myCharacters' });
  } catch (e) {
    if (owner === app.data) {
      if (localStateChanged) {
        if (previousLocal === undefined) delete owner.drafts[localWorkKey(target)];
        else owner.drafts[localWorkKey(target)] = previousLocal;
      }
    }
    if (owner === app.data && !saved) {
      app.data.roles = previousRole
        ? app.data.roles.map((item) =>
            item.id === target ? previousRole : item,
          )
        : app.data.roles.filter((item) => item.id !== target);
      if (editorCurrent()) stageDraft();
    }
    if (editorCurrent()) {
      if (saved) stageDraft();
      error.value = operationError(e);
    }
  } finally {
    saving.value = false;
  }
}
async function saveCharacterDraft() {
  if (unavailable.value) return;
  if (isRoleEditor.value && (!await resolvePublicationVisibility() || unavailable.value)) return;
  const draft = draftKey();
  if (!draft || !app.authenticated) return;
  const owner = app.data, sourceKey = loadedKey.value, content = editorContent();
  const value = { ...copy(isRoleEditor.value ? role : story), updatedAt: stamp() };
  if (isRoleEditor.value && savedRoleStatus.value === 'local') owner.drafts[localWorkKey(role.id)] = true;
  owner.drafts[draft] = value;
  if (isRoleEditor.value) {
    rememberRoleEditor();
    owner.drafts['roleIdea:' + role.id] = idea.value;
    owner.drafts['roleVariables:' + role.id] = roleVariablesText.value;
    owner.drafts[publicationVisibilityKey(role.id)] = publicationVisibility.value;
  }
  saving.value = true;
  error.value = '';
  try {
    if (isRoleEditor.value) {
      const key = app.key, target = role.id;
      (value as RoleCard).artwork = await migrateArtworkPreferences(value as RoleCard, String(businessClient()?.account.account_id || ''), uploadPortrait);
      if (!active || owner !== app.data || key !== app.key || target !== role.id) return;
      // Drafts preserve unfinished fields (for example an empty supporting
      // role). The complete contract is checked when submitting or chatting.
      role.artwork = (value as RoleCard).artwork;
      owner.drafts[draft] = value;
    }
    await persist();
    if (owner === app.data) await enforceDraftRetention();
    if (active && owner === app.data && sourceKey === loadedKey.value) {
      stagedContent = content;
      dirty = editorContent() !== content;
      draftStatus.value = dirty ? '修改尚未保存' : '草稿已保存';
      notify('草稿已保存。');
    }
  } catch (e) {
    if (active && owner === app.data && sourceKey === loadedKey.value) {
      draftStatus.value = '草稿未同步';
      error.value = operationError(e);
    }
  }
  finally { saving.value = false; }
}
async function generateRole() {
  if (unavailable.value || !idea.value.trim()) return;
  generating.value = true;
  error.value = '';
  const target = role.id,
    owner = app.data;
  try {
    const result = await callCreatorAI(idea.value.trim(), { json: true, mode: 'idea' });
    if (!active || owner !== app.data || target !== role.id || !isRoleEditor.value) return;
    const value = result.data as any, hero = value.hero || {}, before = value.before || {}, text = value.text || {};
    const clean = cleanCreatorText;
    const generated = copy(role);
    generated.name = clean(hero.name, 12, clean(idea.value, 12, '新的相遇'));
    generated.characterName = generated.name;
    generated.thinkingPhrases = thinkingPhrases(value.thinkingPhrases);
    generated.subtitle = clean(hero.roleLine, 120, clean(idea.value, 120));
    generated.introduction = generated.subtitle;
    generated.identity = clean(Array.isArray(hero.intro) ? hero.intro.join(' ') : '', 1000, clean(idea.value, 1000));
    generated.personality = clean(Array.isArray(hero.tags) ? hero.tags.join('、') : '', 300);
    generated.scenario = clean(before.place, 300);
    const source = { ...creatorInput(generated), idea: idea.value.trim(), openingRaw: '' };
    const materials = creatorMaterials(source, value);
    generated.scenario = materials.place;
    generated.opening = renderOpening(prepareOpening(source, text.opening, { idea: true, polish: true }), generated.name);
    generated.tags = Array.isArray(hero.tags) ? hero.tags.slice(0, 6).map((tag: unknown) => clean(tag, 8)).filter(Boolean) : [];
    // Reuse the idea result only while the editable quick form still matches
    // it. An opening/setting edit must get its own polished result on submit.
    creatorResults.set(target, { ...result, source: JSON.stringify(creatorInput(generated)) });
    Object.assign(role, generated);
    stageDraft();
    navigate({ page: 'createSimple', id: target, ...(app.route.draft ? { draft: true } : {}) });
    notify('角色已生成，请确认后保存或开始聊天');
  } catch (e) {
    error.value = operationError(e);
  } finally {
    generating.value = false;
  }
}
async function upload(
  event: Event,
  kind: 'role' | 'story',
  crop = cropBeforeUpload.value,
) {
  const input = event.target as HTMLInputElement,
    file = input.files?.[0];
  input.value = '';
  if (!file || uploading.value) return;
  if (file.size > 5 * 1024 * 1024) {
    error.value = '图片不能超过 5 MiB，请压缩后再上传。';
    return;
  }
  uploading.value = true;
  error.value = '';
  const target = kind === 'role' ? role.id : story.id,
    owner = app.data;
  try {
    const prepared = crop ? await cropImage(file, { aspect: 0.75 }) : file;
    if (
      !active ||
      owner !== app.data ||
      target !== (kind === 'role' ? role.id : story.id)
    )
      return;
    const result = await uploadPortrait(prepared);
    if (
      !active ||
      owner !== app.data ||
      target !== (kind === 'role' ? role.id : story.id) ||
      (kind === 'role' ? !isRoleEditor.value : !isStoryEditor.value)
    )
      return;
    if (kind === 'role') {
      role.cover = result.url;
      role.imageId = result.id;
    } else {
      story.cover = result.url;
      story.imageId = result.id;
    }
    stageDraft();
  } catch (e) {
    error.value = operationError(e);
  } finally {
    uploading.value = false;
  }
}
async function removeRoleDraft(key: string) {
  const owner = app.data;
  const removed: Record<string, unknown> = {};
  for (const prefix of ['role:', 'roleIdea:', 'roleVariables:']) {
    const name = prefix + key;
    if (Object.hasOwn(owner.drafts, name)) removed[name] = owner.drafts[name];
    delete owner.drafts[name];
  }
  try { await persist(); }
  catch (e) {
    if (owner === app.data) for (const [name, value] of Object.entries(removed))
      if (!Object.hasOwn(owner.drafts, name)) owner.drafts[name] = value;
    throw e;
  }
}
async function removeRole(key: string) {
  if (unavailable.value) return;
  const owner = app.data, client = businessClient(), draftOnly = roleStatusFilter.value === 'draft' || roleStatus(key) === 'draft';
  saving.value = true;
  error.value = '';
  try {
    let status = roleStatus(key);
    if (draftOnly && client) {
      const [reviews, publications] = await Promise.all([client.list('/creator/reviews'), client.list('/publications')]);
      if (!active || owner !== app.data || client !== businessClient()) return;
      status = creatorStatuses(client.works, publications, reviews, owner.drafts)[key] || 'draft';
    }
    if (draftOnly && status !== 'draft') {
      await removeRoleDraft(key);
      notify('草稿已删除，已保存作品保留。');
    } else await deleteRole(key, true, { draft: draftOnly });
    if (!active || owner !== app.data) return;
    removeId.value = '';
  } catch (e) {
    if (active && owner === app.data) error.value = operationError(e);
  } finally {
    saving.value = false;
  }
}
function addChapter() {
  const item: Chapter = {
    id: id(),
    title: '第 ' + (story.chapters.length + 1) + ' 章',
    text: '',
    updatedAt: stamp(),
  };
  story.chapters.push(item);
  chapterId.value = item.id;
}
function removeChapter(key: string) {
  if (!window.confirm('删除这个草稿章节？已保存的历史版本不受影响。')) return;
  story.chapters = story.chapters.filter((item) => item.id !== key);
  chapterId.value = story.chapters[0]?.id || '';
}
function moveChapter(key: string, direction: number) {
  const from = story.chapters.findIndex((item) => item.id === key),
    to = from + direction;
  if (from < 0 || to < 0 || to >= story.chapters.length) return;
  const [item] = story.chapters.splice(from, 1);
  if (item) story.chapters.splice(to, 0, item);
}
function chooseCast(key: string) {
  story.castIds = story.castIds.includes(key)
    ? story.castIds.filter((item) => item !== key)
    : [...story.castIds, key];
}
async function saveStory(): Promise<boolean> {
  if (unavailable.value) return false;
  if (currentStory.value?.builtIn) {
    error.value = '内置作品不允许编辑。';
    return false;
  }
  if (!story.name.trim()) {
    error.value = '请先为作品取一个名字。';
    return false;
  }
  saving.value = true;
  error.value = '';
  const owner = app.data, target = story.id;
  const previousStory = currentStory.value
    ? copy(currentStory.value)
    : undefined;
  const previousVersions = owner.drafts['storyVersions:' + target];
  const previousDraft = owner.drafts['story:' + target];
  try {
    if (!active || owner !== app.data) return false;
    const next = {
      ...copy(story),
      name: story.name.trim(),
      updatedAt: stamp(),
    };
    const old = app.data.stories.find((item) => item.id === next.id);
    if (old)
      app.data.drafts['storyVersions:' + next.id] = [
        { at: old.updatedAt, story: copy(old) },
        ...versions.value,
      ].slice(0, 10);
    app.data.stories = [
      next,
      ...app.data.stories.filter((item) => item.id !== next.id),
    ];
    delete app.data.drafts['story:' + next.id];
    dirty = false;
    await persist(target);
    if (!active || owner !== app.data || story.id !== target || !isStoryEditor.value) return false;
    draftStatus.value = '作品已保存';
    notify('作品已保存到我的创作');
    return true;
  } catch (e) {
    if (owner === app.data) {
      app.data.stories = previousStory
        ? app.data.stories.map((item) =>
            item.id === target ? previousStory : item,
          )
        : app.data.stories.filter((item) => item.id !== target);
      if (previousVersions === undefined)
        delete owner.drafts['storyVersions:' + target];
      else owner.drafts['storyVersions:' + target] = previousVersions;
      if (previousDraft !== undefined && !Object.hasOwn(owner.drafts, 'story:' + target))
        owner.drafts['story:' + target] = previousDraft;
      if (active && story.id === target && isStoryEditor.value) {
        stageDraft();
        error.value = operationError(e);
      }
    }
    return false;
  } finally {
    saving.value = false;
  }
}
async function saveStoryAndOpenDetail() {
  const saved = await saveStory();
  if (saved && !error.value) navigate({ page: 'novelDetail', id: story.id });
}
function restoreVersion(version: Story) {
  if (window.confirm('将此版本恢复为编辑草稿？当前已保存作品保持不变。')) {
    Object.assign(story, copy(version));
    chapterId.value = story.chapters[0]?.id || '';
    stageDraft();
    notify('已载入历史版本，请确认后保存');
  }
}
async function discardDraft(key: string) {
  if (!window.confirm('删除这份未完成草稿？已保存作品不受影响。')) return;
  const previous = copy(app.data.drafts),
    owner = app.data;
  delete app.data.drafts[key];
  if (key.startsWith('role:')) {
    delete app.data.drafts['roleIdea:' + key.slice(5)];
    delete app.data.drafts['roleVariables:' + key.slice(5)];
    delete app.data.drafts['roleEditor:' + key.slice(5)];
  }
  try {
    await persist();
    notify('草稿已删除');
  } catch (e) {
    if (owner === app.data) app.data.drafts = previous;
    error.value = operationError(e);
  }
}
</script>

<template>
  <div
    class="studio-view stack"
    :class="{
      'studio-index': !isRoleEditor && !isStoryEditor && !['creatorApply', 'portraitLib'].includes(app.route.page),
      'studio-advanced': isAdvancedRolePage || app.route.page === 'createSimple',
    }"
  >
    <header class="page-heading">
      <div class="page-heading-copy">
        <span class="eyebrow page-ornament" lang="en" aria-hidden="true">MAKE A UNIVERSE</span>
        <h1>
          {{
            isRoleEditor
              ? isAdvancedRolePage
                ? '复杂创建'
                : app.route.page === 'createAI'
                  ? '随便聊聊角色'
                  : '快速创建角色'
              : isStoryEditor
                ? '把故事写下来'
                : app.route.page === 'creatorApply'
                  ? '创作者计划'
                  : app.route.page === 'portraitLib'
                    ? '角色封面库'
                    : '我的创作'
          }}
        </h1>
        <p v-if="!isAdvancedRolePage && app.route.page !== 'createSimple'" class="muted">
          {{
            isRoleEditor
              ? isAdvancedRolePage
                ? '四步配置，可编辑美化。'
                : app.route.page === 'createAI'
                  ? '把一个灵感，变成可以继续雕琢的角色草稿。'
                  : '写下角色描述和第一句话，让故事开始。'
              : isStoryEditor
                ? '让你创造的人物，在新的章节里相遇。'
                : '你写下的人物与世界，都留在自己的空间。'
          }}
        </p>
      </div>
      <button
        v-if="!isRoleEditor && !isStoryEditor && !['creatorApply', 'portraitLib'].includes(app.route.page)"
        class="button chip studio-creator-apply"
        :disabled="unavailable"
        @click="navigate({ page: 'creatorApply' })"
      >申请创作者</button>
      <BackButton
        v-else
        :disabled="unavailable"
        @click="isAdvancedRolePage ? navigate({ page: 'myCreation' }) : back()"
      />
    </header>
    <div v-if="error" class="studio-alert status-banner" role="alert">
      {{ error
      }}<button class="icon-button" aria-label="关闭提示" @click="error = ''">
        <X :size="15" />
      </button>
    </div>
    <section v-if="!app.authenticated" class="glass panel empty-state">
      <Sparkles :size="28" />
      <h2>先连接你的故事空间</h2>
      <p class="muted">登录后，可以保存角色、草稿和作品。</p>
      <button class="button primary" @click="navigate({ page: 'login' })">
        登录
      </button>
    </section>

    <template v-else-if="isRoleEditor">
      <form v-validate
        v-if="app.route.page === 'createAI'"
        class="glass panel studio-ai stack"
        @submit.prevent="generateRole"
      >
        <span class="studio-symbol"><Sparkles :size="28" /></span>
        <h2>先给我一点灵感</h2>
        <p class="muted">
          一个身份、一种性格，或某次相遇。生成后可以继续编辑，确认后保存或开始聊天。
        </p>
        <label class="field"
          >角色灵感<textarea
            v-model="idea"
            required
            maxlength="600"
            rows="6"
            placeholder="写下你想遇见的人……"
            :disabled="generating"
          />
        </label>
        <div class="toolbar">
          <span class="muted">{{ idea.length }} / 600</span
          ><button type="button" class="button" :disabled="unavailable" @click="saveCharacterDraft">暂存草稿</button>
          <button
            class="button primary"
            :disabled="unavailable"
          >
            <LoaderCircle
              v-if="generating"
              class="spin"
              :size="16"
            /><WandSparkles v-else :size="16" />{{
              generating ? '正在构思' : '生成角色草稿'
            }}
          </button>
        </div>
        <p class="muted" role="status">{{ draftStatus || '点击暂存草稿后保存' }}</p>
      </form>
      <AdvancedRoleEditor
        v-else-if="isAdvancedRolePage"
        :key="editorInstance"
        :role="role"
        v-model:visibility="publicationVisibility"
        :page="app.route.page"
        :configurations="app.configurations"
        v-model:variables-text="roleVariablesText"
        :variables-error="roleVariablesError"
        :card-length="cardLength"
        :busy="unavailable"
        :draft-status="draftStatus"
        @navigate="routeRole"
        @save="saveCharacter"
        @draft="saveCharacterDraft"
        @upload="(event, crop) => upload(event, 'role', crop)"
        @presentation-uploading="uploading = $event"
      >
      </AdvancedRoleEditor>
      <div v-else class="advanced-editor advanced-page-createProBasic quick-creation">
        <form v-validate id="quick-role-form" class="advanced-form" novalidate @submit.prevent="saveCharacter()">
          <AuthoringDisplayIntro quick />
          <section class="glass advanced-section display-work" aria-label="角色信息">
            <label class="field" for="quick-role-name">
              <span class="display-label">角色名称 <span aria-hidden="true">*</span></span>
              <input id="quick-role-name" v-model="role.name" aria-label="角色名称" :disabled="unavailable" :aria-invalid="quickErrors.name ? 'true' : undefined" :aria-describedby="quickErrors.name ? 'quick-role-name-error' : undefined" maxlength="40" required />
              <small v-if="quickErrors.name" id="quick-role-name-error" class="field-error" role="alert">{{ quickErrors.name }}</small>
            </label>
            <label class="field">
              <span class="display-label">一句话介绍</span>
              <input v-model="role.subtitle" aria-label="一句话介绍" maxlength="120" :disabled="unavailable" />
            </label>
            <RoleArtworkEditor :role="role" :busy="unavailable" @busy="uploading = $event" />
            <label class="field" for="quick-role-identity">
              <span class="display-label">角色描述 <span aria-hidden="true">*</span></span>
              <textarea id="quick-role-identity" v-model="role.identity" aria-label="角色描述" :disabled="unavailable" :required="!role.personality.trim()" :aria-invalid="quickErrors.identity ? 'true' : undefined" :aria-describedby="quickErrors.identity ? 'quick-role-identity-error' : undefined" rows="5" />
              <small v-if="quickErrors.identity" id="quick-role-identity-error" class="field-error" role="alert">{{ quickErrors.identity }}</small>
            </label>
            <label class="field">
              <span class="display-label">开场白</span>
              <small v-if="openingStyleError" id="quick-opening-style-error" class="field-error" role="alert">{{ openingStyleError }}</small>
              <textarea v-model="role.opening" aria-label="开场白" maxlength="1500" rows="4" :disabled="unavailable" :aria-invalid="!!openingStyleError" :aria-describedby="openingStyleError ? 'quick-opening-style-error' : undefined" @blur="openingStyleError = inspectStylePlacement(role.opening).message" />
            </label>
            <PureChatModeControl v-model="role.pureChat" :disabled="unavailable" />
          </section>
          <WorkPublishingFields :role="role" :busy="unavailable" v-model:visibility="publicationVisibility" minimal />
          <button type="button" class="button quiet" :disabled="unavailable" @click="routeRole('createProBasic')">复杂编辑</button>
          <AuthoringFooter>
            <AuthoringBudget :card="role" />
            <button type="button" class="button" :disabled="unavailable" @click="saveCharacterDraft">暂存草稿</button>
            <button type="submit" form="quick-role-form" class="button primary" :disabled="unavailable || cardLength > CHARACTER_CARD_LIMIT || !!openingStyleError" :title="openingStyleError || undefined">{{ submitting ? '正在装扮这张卡…' : '提交' }}</button>
          </AuthoringFooter>
        </form>
      </div>
    </template>

    <template v-else-if="isStoryEditor">
      <section v-if="currentStory?.builtIn" class="glass panel empty-state">
        <BookOpen :size="28" />
        <h2>这是内置故事</h2>
        <button class="button primary" @click="beginStory">
          创建自己的故事
        </button>
      </section>
      <template v-else>
        <nav class="segmented studio-tabs" aria-label="故事编辑步骤">
          <button
            :class="{ active: app.route.page === 'storyCreate' }"
            @click="routeStory('storyCreate')"
          >
            作品资料</button
          ><button
            :class="{ active: app.route.page === 'castManage' }"
            @click="routeStory('castManage')"
          >
            参演角色</button
          ><button
            :class="{ active: app.route.page === 'editor' }"
            @click="routeStory('editor')"
          >
            章节编辑</button
          ><button
            :class="{ active: app.route.page === 'publishCheck' }"
            @click="routeStory('publishCheck')"
          >
            保存与检查
          </button>
        </nav>
        <section
          v-if="app.route.page === 'storyCreate'"
          class="glass panel stack"
        >
          <label class="field"
            >作品名称<input
              v-model="story.name"
              maxlength="80"
              placeholder="给这个世界一个名字" /></label
          ><label class="field"
            >一句话介绍<input v-model="story.subtitle" maxlength="160" /></label
          ><label class="field"
            >作品简介<textarea
              v-model="story.introduction"
              maxlength="2000"
              rows="5"
            /></label
          ><label class="field"
            >分类标签<input
              v-model="storyTags"
              placeholder="用逗号分隔"
              maxlength="180" /></label
          ><label class="studio-cover-upload studio-story-upload"
            ><img v-if="story.cover" :src="story.cover" alt="故事封面" /><span
              v-else
              class="studio-cover-placeholder"
              ><ImagePlus :size="26" />上传故事封面</span
            ><input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              :disabled="uploading"
              @change="upload($event, 'story')"
          /></label>
          <label class="field"
            ><span
              ><input v-model="cropBeforeUpload" type="checkbox" />
              上传前裁剪封面（GIF 裁剪会变为静态首帧）</span
            ></label
          >
          <label class="field"
            >开篇<textarea
              v-model="story.opening"
              rows="5"
              maxlength="3000"
              placeholder="读者第一次走入故事时看到的文字"
            /></label
          ><label class="field"
            >续写规则<textarea
              v-model="story.prompt"
              rows="5"
              maxlength="4000"
              placeholder="世界规则、文风、推进方式与不能违背的设定"
            /></label
          ><button class="button primary" @click="routeStory('castManage')">
            选择参演角色<ArrowRight :size="16" />
          </button>
        </section>
        <section
          v-else-if="app.route.page === 'castManage'"
          class="glass panel stack"
        >
          <h2>让他们在这里相遇</h2>
          <p class="muted">
            只可选择已允许用于故事的自有角色。这里不会公开或改变角色本身。
          </p>
          <div v-if="allowedCast.length" class="card-grid">
            <button
              v-for="card in allowedCast"
              :key="card.id"
              class="studio-cast-card"
              :class="{ selected: story.castIds.includes(card.id) }"
              :aria-pressed="story.castIds.includes(card.id)"
              @click="chooseCast(card.id)"
            >
              <img v-if="card.cover" :src="card.cover" alt="" /><span
                v-else
                class="studio-cast-letter"
                >{{ card.name.slice(0, 1) }}</span
              ><strong>{{ card.name }}</strong
              ><Check v-if="story.castIds.includes(card.id)" :size="17" />
            </button>
          </div>
          <div v-else class="empty-state">
            <Users :size="28" />
            <h3>还没有可选角色</h3>
            <p class="muted">
              先保存一个角色，并在基础信息中允许它用于故事创作。
            </p>
            <button
              class="button quiet"
              @click="navigate({ page: 'myCharacters' })"
            >
              管理角色
            </button>
          </div>
          <p
            v-if="
              story.castIds.some(
                (key) => !allowedCast.some((card) => card.id === key),
              )
            "
            class="status-banner"
          >
            部分已选角色已删除或撤销授权，请重新选择。<button
              class="button quiet"
              @click="
                story.castIds = story.castIds.filter((key) =>
                  allowedCast.some((card) => card.id === key),
                )
              "
            >
              移除不可用角色
            </button>
          </p>
          <button class="button primary" @click="routeStory('editor')">
            开始写章节<ArrowRight :size="16" />
          </button>
        </section>
        <div
          v-else-if="app.route.page === 'editor'"
          class="studio-chapter-layout"
        >
          <aside class="glass panel stack">
            <div class="toolbar">
              <h2>章节</h2>
              <button
                class="icon-button"
                aria-label="新增章节"
                @click="addChapter"
              >
                <Plus :size="18" />
              </button>
            </div>
            <div
              v-for="(item, index) in story.chapters"
              :key="item.id"
              class="studio-chapter-item"
              :class="{ selected: chapterId === item.id }"
            >
              <button
                class="studio-chapter-select"
                @click="chapterId = item.id"
              >
                <small>{{ String(index + 1).padStart(2, '0') }}</small
                ><span>{{ item.title || '未命名章节' }}</span>
              </button>
              <div class="toolbar">
                <button
                  class="icon-button"
                  :disabled="index === 0"
                  aria-label="章节上移"
                  @click="moveChapter(item.id, -1)"
                >
                  ↑</button
                ><button
                  class="icon-button"
                  :disabled="index === story.chapters.length - 1"
                  aria-label="章节下移"
                  @click="moveChapter(item.id, 1)"
                >
                  ↓</button
                ><button
                  class="icon-button"
                  aria-label="删除章节"
                  @click="removeChapter(item.id)"
                >
                  <Trash2 :size="14" />
                </button>
              </div>
            </div>
            <button class="button quiet" @click="addChapter">
              <Plus :size="15" />新增章节
            </button>
          </aside>
          <section v-if="chapter" class="glass panel stack">
            <label class="field"
              >章节名称<input v-model="chapter.title" maxlength="100" /></label
            ><label class="field"
              >正文<textarea
                v-model="chapter.text"
                class="studio-manuscript"
                maxlength="30000"
                placeholder="从故事里的第一个声音写起……"
                @input="chapter.updatedAt = stamp()"
              /></label
            ><span class="muted"
              >{{ chapter.text.length.toLocaleString() }} 字符 ·
              正文用于阅读，AI 续写仍受会话预算约束</span
            >
          </section>
          <section v-else class="glass panel empty-state">
            <BookOpen :size="30" />
            <h2>第一页，留给你</h2>
            <button class="button primary" @click="addChapter">
              写下第一章
            </button>
          </section>
        </div>
        <section v-else class="glass panel stack">
          <h2>让故事准备好与自己见面</h2>
          <div
            v-for="item in checklist"
            :key="item.label"
            class="studio-capability"
          >
            <span>{{ item.label }}</span
            ><span :class="['badge', { 'studio-check-done': item.done }]">{{
              item.done ? '已完成' : '待补充'
            }}</span>
          </div>
          <p class="muted">
            {{
              app.businessMode
                ? '保存后可前往作品详情提交审核，通过后公开分享设定与章节。私人聊天和记忆不会分享。'
                : '可以保存为私人作品，当前暂不支持公开发布。'
            }}
          </p>
          <button
            v-if="app.businessMode"
            class="button"
            :disabled="saving"
            @click="saveStoryAndOpenDetail"
          >
            保存并管理发布
          </button>
          <button v-else class="button" disabled>公开发布 · 尚未开放</button>
          <details v-if="versions.length" class="studio-details">
            <summary>历史版本 · 最近 {{ versions.length }} 次保存</summary>
            <div
              v-for="(version, index) in versions"
              :key="version.at + index"
              class="studio-version"
            >
              <span>{{ new Date(version.at).toLocaleString() }}</span
              ><button
                class="button quiet"
                @click="restoreVersion(version.story)"
              >
                恢复为草稿
              </button>
            </div>
          </details>
        </section>
        <AuthoringFooter>
          <span class="muted" role="status">{{
            draftStatus || '点击暂存草稿后保存'
          }}</span
          ><button class="button" :disabled="unavailable" @click="saveCharacterDraft">暂存草稿</button>
          <button
            class="button primary"
            :disabled="unavailable"
            @click="saveStory"
          >
            <Save :size="16" />保存作品</button
          ><button
            v-if="currentStory"
            class="button quiet"
            :disabled="unavailable"
            @click="openSession(story.id, 'story', true)"
          >
            体验已保存版本<ArrowRight :size="16" />
          </button>
        </AuthoringFooter>
      </template>
    </template>

    <section
      v-else-if="app.route.page === 'creatorApply'"
      class="glass panel empty-state"
    >
      <Sparkles :size="32" />
      <h2>先创作自己的世界</h2>
      <p class="muted">你现在可以创建私人角色和故事，创作者申请暂未开放。</p>
      <button class="button" disabled>申请审核暂未开放</button
      ><button class="button quiet" @click="navigate({ page: 'myCreation' })">
        返回我的创作
      </button>
    </section>
    <section
      v-else-if="app.route.page === 'portraitLib'"
      class="glass panel stack"
    >
      <p class="muted">这里收录角色正在使用的封面，点击可编辑对应角色。</p>
      <div class="card-grid">
        <button
          v-for="card in roles.filter((item) => item.cover)"
          :key="card.id"
          class="studio-work-card"
          @click="editRole(card)"
        >
          <img :src="card.cover" :alt="card.name" /><strong>{{
            card.name
          }}</strong>
        </button>
      </div>
      <div v-if="!roles.some((item) => item.cover)" class="empty-state">
        <ImagePlus :size="30" />
        <p>为第一个角色上传封面后，会显示在这里。</p>
      </div>
    </section>
    <template v-else>
      <section class="creation-tools" aria-label="创作入口">
        <button
          class="studio-create-card glass tool--simple"
          :disabled="unavailable"
          @click="beginRole('createSimple')"
        >
          <span class="tool__head"><span class="tool__icon"><Plus :size="16" :stroke-width="1.5" aria-hidden="true" /></span><span class="tool__name">快速创建</span></span>
          <span class="tool__desc">填封面、名称和一句话简介，直接生成</span>
        </button
        ><button
          class="studio-create-card glass tool--pro"
          :disabled="unavailable"
          @click="beginRole('createProBasic')"
        >
          <span class="tool__head"><span class="tool__icon"><Layers :size="16" :stroke-width="1.5" aria-hidden="true" /></span><span class="tool__name">复杂创建</span></span>
          <span class="tool__desc">四步配置，可编辑美化</span>
        </button
        ><button
          class="studio-create-card glass tool--chat"
          :disabled="unavailable"
          @click="beginRole('createAI')"
        >
          <span class="tool__head"><span class="tool__icon"><Sparkles :size="16" :stroke-width="1.5" aria-hidden="true" /></span><span class="tool__name">随便聊聊</span></span>
          <span class="tool__desc">AI 反推人设标签</span>
        </button
        ><button
          class="studio-create-card glass tool--story"
          disabled
        >
          <span class="tool__head"><span class="tool__icon"><BookOpen :size="16" :stroke-width="1.5" aria-hidden="true" /></span><span class="tool__name">故事创作</span></span>
          <span class="tool__desc">暂未开放</span>
        </button>
      </section>
      <header class="studio-works-heading">
        <h2>我的作品</h2>
        <div class="filter-row" role="tablist" aria-label="按状态筛选角色">
          <button
            v-for="filter in (['approved', 'pending', 'rejected', 'local', 'draft'] as RoleStatusFilter[])"
            :key="filter"
            class="chip chip--filter"
            :class="{ 'is-active': roleStatusFilter === filter }"
            role="tab"
            :aria-selected="roleStatusFilter === filter"
            @click="roleStatusFilter = filter"
          >{{ roleStatusLabel(filter) }}</button>
        </div>
      </header>
      <TransitionGroup
        v-if="shownRoleCards.length"
        name="role-card-list"
        tag="div"
        class="card-grid"
      >
        <RoleCardView
          v-for="card in shownRoleCards"
          :key="card.id"
          :role="card"
          variant="studio"
          :disabled="unavailable || app.connecting || !app.ready"
          :status="roleStatusFilter === 'draft' ? 'draft' : roleStatus(card.id)"
          @open="openRole(card)"
        >
          <template #actions>
            <button
              class="button chip quiet"
              type="button"
              @click="editRole(card)"
            >编辑</button>
            <button
              class="button chip danger"
              type="button"
              :aria-label="'删除 ' + card.name"
              :disabled="unavailable"
              @click="removeId = removeId === card.id ? '' : card.id"
            >删除</button>
            <div v-if="removeId === card.id" class="studio-delete-confirm">
              <p>{{ roleStatusFilter === 'draft' || roleStatus(card.id) === 'draft' ? '删除这份草稿？已保存作品和已有会话保留。' : '删除作品？手动草稿和已有会话保留。' }}</p>
              <button class="button" type="button" :disabled="unavailable" @click="removeRole(card.id)">确认删除</button>
              <button class="button quiet" type="button" @click="removeId = ''">取消</button>
            </div>
          </template>
        </RoleCardView>
      </TransitionGroup>
      <section v-else class="glass panel empty-state">
        <Sparkles :size="20" :stroke-width="1.5" aria-hidden="true" />
        <h2>还没有{{ roleStatusLabel(roleStatusFilter) }}角色</h2>
        <p class="muted">从上方选择一种创作方式，写下第一次相遇。</p>
        <button class="button chip" type="button" @click="beginRole('createProBasic')">去创建</button>
      </section>
    </template>
  </div>
</template>
