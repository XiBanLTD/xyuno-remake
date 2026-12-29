<script setup lang="ts">
import { editorWriter, type SavedEditor } from '../../../../packages/web-shared/src/services/editor-recovery';
import LocalDrafts from '../components/LocalDrafts.vue';
import { cacheEditorRecovery } from '../../../../packages/web-shared/src/store';
import { creatorMaterials, prepareOpening, renderOpening } from '../../../../packages/contracts/runtime/creator-content.mjs';
import { authoringCopy } from '../../../../packages/web-shared/src/components/authoring-copy';
import creationGuideUrl from '../../resources/芯宇宙造物手册_写卡指南_第七版增补.html?url';
import { inspectOpening } from '../../../../packages/web-shared/src/services/status-bar-rules';
import { inspectAuthoringFields } from '../../../../packages/contracts/runtime/status-bar-rules.mjs';
import { thinkingPhrases } from '../../../../packages/contracts/runtime/thinking-phrases.mjs';
import { creatorInput, finalizeQuickRole, hasQuickPresentation, cleanCreatorText } from '../services/finalize-quick-role';
import { migrateArtworkPreferences } from '../../../../packages/web-shared/src/services/authoring-artwork';
import RoleArtworkEditor from '../../../../packages/web-shared/src/components/RoleArtworkEditor.vue';
import { addAuthorTag, TAG_LIMIT } from '../../../../packages/web-shared/src/services/author-tags';
import WorkPublishingFields from '../../../../packages/web-shared/src/components/WorkPublishingFields.vue';
import CardImport from '../components/CardImport.vue';
import MultiCastFields from '../../../../packages/web-shared/src/components/MultiCastFields.vue';
import AuthoringDisplayIntro from '../../../../packages/web-shared/src/components/AuthoringDisplayIntro.vue';
import AuthoringFooter from '../../../../packages/web-shared/src/components/AuthoringFooter.vue';
import AuthoringBudget from '../../../../packages/web-shared/src/components/AuthoringBudget.vue';
import BackButton from '../../../../packages/web-shared/src/components/BackButton.vue';
import { ApiError } from '../../../../packages/web-shared/src/services/api';
import { operationError } from '../../../../packages/web-shared/src/services/error-feedback';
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
  ensureWorkDetails,
  ensureEditorDrafts,
} from '../../../../packages/web-shared/src/store';
import type { Chapter, RoleCard, Story } from '../../../../packages/contracts/types';
import { validateRoleVariables, compileStatusBars } from '../../../../packages/web-shared/src/services/status-bar-source';
import AdvancedRoleEditor from '../../../../packages/web-shared/src/components/AdvancedRoleEditor.vue';
import RoleCardView from '../../../../packages/web-shared/src/components/RoleCard.vue';
import { ChartLine, Pencil as EditIcon, Trash2 as DeleteIcon } from '@lucide/vue';
import { validateContextPolicy } from '../../../../packages/contracts/runtime/context-policy.mjs';
import { inspectPresentation } from '../../../../packages/contracts/runtime/role-presentation.mjs';
import { MULTI_CHARACTER_LIMIT, protagonistFields, validateCharacterExtras } from '../../../../packages/contracts/runtime/character-contract.mjs';
import { DEFAULT_LINGXIN_TEMPLATE, freeRoleWarning } from '../../../../packages/contracts/lingxin/role-prompt-budget.mjs';
import { authoringBudget, authorSaveLimit, type RoleTemplate } from '../../../../packages/web-shared/src/services/authoring-budget';
import { editedStories } from '../../../../packages/web-shared/src/services/edit-story-lines';
import { selectedContent } from '../../../../packages/contracts/runtime/story-lines.mjs';
import '../styles/studio.css';
import { cropImage } from '../services/image-crop';
import { productList } from '../services/catalog';
import { creatorStatuses, currentPublicationVisibility, submitCreatorPublication } from '../services/creator-publication';
import { creatorCards, creatorDraftCards, retainRecentDrafts } from '../services/creator-drafts';
import { roleEditorTarget } from '../services/role-editor';
import { useListWindow } from '../services/list-window';
import { isLocalWork, localWorkKey, publicationVisibilityKey, savedPublicationVisibility, type PublicationVisibility } from '../../../../packages/web-shared/src/services/publication-visibility';
import AuthoringChatOptions from '../../../../packages/web-shared/src/components/AuthoringChatOptions.vue';
const cropBeforeUpload = ref(false);
const carriedRole = ref('');

const id = uid;
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const stamp = () => new Date().toISOString();
const blankRole = (): RoleCard => ({
  id: id(),
  promptTier: 'standard',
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
  protagonists: undefined,
  source: 'original',
  player: { name: '', gender: 'unspecified', description: '' },
  supportingRoles: [],
  storyTitle: '',
  plotRules: '',
  replyStyle: '',
  innerOs: true,
  pureChat: { enabled: false },
  displayRules: [],
  commands: [],
  subtitle: '',
  introduction: '',
  tags: [],
  categories: [],
  cover: '',
  imageId: '',
  prompt: '',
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
const castLimit = computed(() => Math.max(MULTI_CHARACTER_LIMIT, protagonistFields(currentRole.value).protagonists?.length || 0));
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
const creatorApproved = ref<boolean>();
const publishedIds = ref(new Map<string,string>());
const withdrawnIds = ref(new Set<string>());
let publicationLoad = 0;
const creatorResults = new Map<string, { data: any; fallback: boolean; source: string }>();
const idea = ref(''),
  error = ref(''),
  saving = ref(false),
  submitting = ref(false),
  generating = ref(false),
  uploading = ref(false);
const chapterId = ref(''),
  draftStatus = ref(''),
  loadedKey = ref('');
const editorInstance = ref(0);
// Keep unconfirmed input across editor tabs, but never carry it to another work.
const pendingTag = ref('');
watch([editorInstance, () => role.id], () => { pendingTag.value = ''; }, { flush: 'sync' });
const editorLoading = ref(false), editorLoadError = ref('');
let editorLoad = 0;
let loading = false,
  dirty = false,
  active = true,
  workspace = app.data,
  loadedDraft = false;
let stagedContent = '';
let savedRoleForm: RoleCard | undefined;
let retentionTask: Promise<void> | undefined;
const unavailable = computed(
  () =>
    app.busy ||
    saving.value || submitting.value ||
    generating.value ||
    uploading.value || visibilityLoading.value || editorLoading.value || !!editorLoadError.value,
);
const roleTemplate = ref<RoleTemplate>(DEFAULT_LINGXIN_TEMPLATE);
let templatePending = false;
const busyReason = computed(() => uploading.value ? '正在上传图片…' : submitting.value || saving.value ? '正在保存作品…' : generating.value ? '正在装扮这张卡…' : '正在读取作品…');
const budget = computed(() => authoringBudget(role, app.route.page === 'createSimple'));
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
const { visible: visibleRoleCards, edge: roleListEdge, more: moreRoleCards, extend: extendRoleCards } =
  useListWindow(shownRoleCards, () => app.key + ':studio:' + roleStatusFilter.value);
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
const recoveryAccount = computed(() => {
  if (!app.authenticated || !app.businessMode || app.data !== workspace) return '';
  return String(businessClient()?.account?.account_id || '');
});
let writer: ReturnType<typeof editorWriter> | undefined;
let writeNumber = 0;
const localStatus = ref('');
function saveLocal() {
  const current = writer;
  if (!current || !recoveryAccount.value || workspace !== app.data) return;
  const number = ++writeNumber;
  localStatus.value = '正在保存到本机';
  const value = { content: copy(isRoleEditor.value ? role : story), page: app.route.page,
    variables: isRoleEditor.value ? roleVariablesText.value : '{}',
    idea: isRoleEditor.value ? idea.value : '',
    visibility: isRoleEditor.value ? publicationVisibility.value : 'private' as const };
  void cacheEditorRecovery(draftKey(), value, () => current.write(value)).then(() => {
    if (writer === current && number === writeNumber) localStatus.value = '已自动保存到本机';
  }, () => {
    if (writer === current && number === writeNumber) localStatus.value = '本机保存失败，请暂存草稿';
  });
}
function clearSubmittedCopies() {
  writeNumber++;
  localStatus.value = '';
  void writer?.clear().catch(() => notify('作品已保存，本机自动草稿未能清理。'));
}
function restoreEditor(item: SavedEditor) {
  if (unavailable.value || loading || !recoveryAccount.value || item.draft !== draftKey()) return;
  if (isStoryEditor.value && currentStory.value?.builtIn) return;
  loading = true;
  writer?.checkpoint();
  try {
    if (isRoleEditor.value) {
      for (const key of Object.keys(role)) Reflect.deleteProperty(role, key);
      Object.assign(role, blankRole(), copy(item.content));
      roleVariablesText.value = item.variables ?? JSON.stringify(role.variables || {});
      idea.value = item.idea || '';
      publicationVisibility.value = item.visibility || 'private';
      visibilityTouched = true;
    } else {
      for (const key of Object.keys(story)) Reflect.deleteProperty(story, key);
      Object.assign(story, blankStory(), copy(item.content));
      chapterId.value = story.chapters[0]?.id || '';
    }
    editorInstance.value++;
  } finally { loading = false; }
  stageDraft();
  notify('已恢复到编辑器，未修改云端草稿。');
}
function stageDraft() {
  if (
    loading ||
    !app.authenticated ||
    (!isRoleEditor.value && !isStoryEditor.value)
  )
    return;
  if (isStoryEditor.value && currentStory.value?.builtIn) return;
  const changed = dirty;
  dirty = editorContent() !== stagedContent;
  draftStatus.value = dirty ? '尚未手动暂存' : '';
  if (dirty || changed) saveLocal();
}
async function load() {
  const attempt = ++editorLoad, owner = app.data, key = app.key;
  editorLoading.value = false;
  editorLoadError.value = '';
  if (workspace !== app.data) {
    writer = undefined;
    localStatus.value = '';
    creatorResults.clear();
    workspace = app.data;
    loadedKey.value = '';
    dirty = false;
  }
  const kind = isRoleEditor.value ? 'role' : isStoryEditor.value ? 'story' : '';
  if (!kind) {
    writer = undefined;
    localStatus.value = '';
    loadedKey.value = '';
    loadedDraft = false;
    visibilityLoading.value = false;
    return;
  }
  // All creation modes/steps edit the same in-memory card and ID.
  const routeKey = kind + ':' + (app.route.id || 'new') + ':' + (app.route.draft ? 'draft' : 'saved');
  if (loadedKey.value === routeKey) return;
  writer = undefined;
  localStatus.value = '';
  const client = businessClient();
  if (client && (kind === 'role' || app.route.id)) {
    const id = app.route.id;
    loading = true;
    editorLoading.value = true;
    try {
      if (kind === 'role') {
        // Only local editing can proceed without the published template.
        // Never bypass a failed work/draft read or an authorization error.
        const published = await client.read('/role-template').catch(cause => {
          if (import.meta.env.MODE === 'direct' && cause instanceof ApiError &&
              (cause.code === 'connection_error' && !cause.status || cause.status === 503)) return null;
          throw cause;
        });
        if (!active || attempt !== editorLoad || owner !== app.data || key !== app.key) return;
        templatePending = published === null;
        if (published) roleTemplate.value = published.template;
      }
      if (id && (app.route.draft || kind === 'story' || !client.works.has(id))) await ensureEditorDrafts(id);
      if (id && client.works.has(id)) await ensureWorkDetails(id);
    } catch (cause) {
      if (attempt === editorLoad && owner === app.data && key === app.key) editorLoadError.value = operationError(cause);
      return;
    } finally { if (attempt === editorLoad) editorLoading.value = false; }
    if (!active || attempt !== editorLoad || owner !== app.data || key !== app.key) return;
  } else if (kind === 'role') {
    templatePending = false;
    roleTemplate.value = DEFAULT_LINGXIN_TEMPLATE;
  }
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
  savedRoleForm = undefined;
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
    carriedRole.value = '';
    const previous = (cache || saved) as Partial<RoleCard> | undefined;
    for (const key of Object.keys(role)) Reflect.deleteProperty(role, key);
    Object.assign(
      role,
      blankRole(),
      copy(previous || {}),
    );
    if (previous && !Object.hasOwn(previous, 'cardType')) delete role.cardType;
    if (role.cardType === 'multi') {
      const cast = protagonistFields(role).protagonists;
      if (cast?.length) {
        role.protagonists = cast;
        delete role.supportingRoles;
      }
    }
    role.stories = previous?.stories;
    if (role.presentation?.openingHtml) {
      const { openingHtml, ...presentation } = role.presentation;
      role.opening = openingHtml;
      role.presentation = presentation;
    }
    role.editingStoryId = previous?.editingStoryId;
    role.storyIntro = previous?.storyIntro ?? previous?.introduction ?? '';
    if (saved && !cache && !role.storyTitle?.trim()) role.storyTitle = '世界线1';
    if (!cache && !saved && roleMode.value === 'professional') {
      role.presentation = { version: 2, runtime: 'isolated', shell: 'none' };
      role.contextPolicy = { recentMessages: 10 };
    }
    if (app.route.id) role.id = app.route.id;
    if (saved && !cache) savedRoleForm = copy(role);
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
    for (const key of Object.keys(story)) Reflect.deleteProperty(story, key);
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
  if (recoveryAccount.value) writer = editorWriter(recoveryAccount.value, draftKey());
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
    const [publications, reviews] = await Promise.all([client.list('/publications?view=directory'), client.list('/creator/reviews?view=directory')]);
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
    let approved = false;
    const [rows, publications] = await Promise.all([
      productList('/creator/reviews?view=directory', page => { approved = page.creator_approved === true; }),
      client.list('/publications?view=directory'),
    ]);
    if (!active || attempt !== publicationLoad || owner !== app.key || client !== businessClient() || !['myCreation', 'myCharacters'].includes(app.route.page)) return;
    creatorApproved.value = approved;
    const ids = new Map<string,string>();
    const withdrawn = new Set<string>();
    publicationStatuses.value = creatorStatuses(client.works, publications, rows, app.data.drafts, ids, withdrawn);
    withdrawnIds.value = withdrawn;
    publishedIds.value = ids;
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
        const [reviews, publications] = await Promise.all([productList('/creator/reviews?view=directory'), client.list('/publications?view=directory')]);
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
  creatorApproved.value = app.businessMode ? undefined : false;
  publishedIds.value.clear();
  withdrawnIds.value.clear();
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
  if (app.route.page === 'createSimple' && page === 'createProBasic' && !role.characterName?.trim() && role.name.trim()) {
    role.characterName = role.name.trim();
    carriedRole.value = role.id;
  }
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
      await ensureEditorDrafts(card.id);
      if (!active || owner !== app.data || client !== businessClient()) return;
      const complete = owner.drafts['role:' + card.id] as RoleCard | undefined;
      if (!complete) throw new Error('草稿已不存在，请刷新后重试。');
      const draft = { ...copy(complete), name: complete.name.trim() || '未命名角色' };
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
function checkQuickOpening() {
  openingStyleError.value = inspectOpening(role.opening).message;
}
async function saveCharacter(chat = false) {
  if (unavailable.value) return;
  if (addAuthorTag(role, pendingTag.value) === 'full') {
    error.value = `最多可选 ${TAG_LIMIT} 个标签，请移除一个标签或清空待添加的标签。`;
    return;
  }
  pendingTag.value = '';
  checkQuickOpening();
  const placementProblem = inspectAuthoringFields(role)[0];
  if (placementProblem) { error.value = placementProblem.message; return; }
  submitting.value = true;
  const owner = app.data, target = role.id;
  let fallback = creatorResults.get(target)?.fallback || false;
  try {
    if (templatePending) {
      const client = businessClient(), attempt = editorLoad;
      if (!client) return;
      const published = await client.read('/role-template');
      if (!active || attempt !== editorLoad || client !== businessClient() || owner !== app.data || target !== role.id) return;
      if (!published?.template) throw new Error('暂时无法读取角色模板，请稍后重试。');
      roleTemplate.value = published.template;
      templatePending = false;
    }
    if (!await resolvePublicationVisibility()) return;
    if (!active || owner !== app.data || target !== role.id) return;
    // Validate required form fields before spending an inference request.
    if (app.route.page === 'createSimple' && !currentRole.value && !hasQuickPresentation(role) && !(role.cardType === 'multi' && role.protagonists)
      && role.name.trim() && (role.identity.trim() || role.personality.trim())
      && budget.value.contentUsed <= authorSaveLimit) {
      const signature = () => [role.name, role.characterName, role.identity, role.personality, role.subtitle, role.introduction, role.opening].map(value => (value || '').trim());
      const original = signature();
      const source = JSON.stringify(creatorInput(role));
      let result = creatorResults.get(target);
      if (!result || result.source !== source) {
        result = { ...await callCreatorAI(source, { json: true }), source };
        if (!active || owner !== app.data || target !== role.id || app.route.page !== 'createSimple') return;
        if (signature().some((value, index) => value !== original[index])) {
          const updated = JSON.stringify(creatorInput(role));
          result = { ...await callCreatorAI(updated, { json: true }), source: updated };
          if (!active || owner !== app.data || target !== role.id || app.route.page !== 'createSimple') return;
        }
        creatorResults.set(target, result);
      }
      fallback = result.fallback;
      Object.assign(role, finalizeQuickRole(copy(role), result.data, roleTemplate.value));
      roleVariablesText.value = JSON.stringify(role.variables || {}, null, 2);
    }
    if (!role.opening.trim()) role.opening = renderOpening(prepareOpening(creatorInput(role)), role.characterName || role.name);
    await saveCharacterPrepared(chat, fallback);
  } catch (e) {
    if (active && owner === app.data && target === role.id) { error.value = operationError(e); stageDraft(); }
  } finally { submitting.value = false; }
}
async function saveCharacterPrepared(chat = false, fallback = false) {
  try {
    validateCharacterExtras(role, {castLimit: castLimit.value});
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
    error.value = '';
    void nextTick(() => { const input = document.getElementById(!role.name.trim() ? 'quick-role-name' : 'quick-role-identity'); input?.focus(); input?.scrollIntoView({ block: 'center' }); });
    return;
  }
  if (budget.value.contentUsed > authorSaveLimit) {
    error.value = `Token 超了 ${budget.value.contentUsed - budget.value.limit}，当前上限 ${budget.value.limit}。`;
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
  const card = copy(role);
  const lines = isAdvancedRolePage.value || card.stories
    ? editedStories(card).map(line => selectedContent(card, line)) : [card];
  const overFreeLimit = lines.some(content =>
    freeRoleWarning({ kind: 'character', name: card.name.trim(), content }));
  if (overFreeLimit && !await confirmAction('温馨提示',
    '蓝色猫猫 Free 处理超长文本的能力有限。内容超过 5000 字时，会优先读取前后状态栏、变量和开场白，可能会「记不全」部分角色设定。\n\n想让设定更稳定，可以精简状态栏和开场白，或使用其他模型。',
    true)) return;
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
    presentation: role.presentation === undefined ? undefined : presentation.presentation,
    version: (previousRole?.version || 0) + 1,
    updatedAt: stamp(),
  };
  if (next.cardType !== 'multi') delete next.protagonists;
  if (isAdvancedRolePage.value || next.stories) {
    const lines = editedStories(next);
    Object.assign(next,selectedContent(next,lines[0]),{stories:lines});
    delete next.editingStoryId;
  }
  if (savedRoleForm && previousRole) {
    // Blank editor fields and inferred tiers do not change a sparse saved card.
    for (const key of Object.keys(savedRoleForm) as (keyof RoleCard)[]) {
      if (!(key === 'protagonists' && next.cardType === 'multi') && !Object.hasOwn(previousRole, key) && JSON.stringify(role[key]) === JSON.stringify(savedRoleForm[key]))
        Reflect.deleteProperty(next, key);
    }
  }
  const editorCurrent = () =>
    active && owner === app.data && role.id === target && isRoleEditor.value;
  let saved = false;
  try {
    next.artwork = await migrateArtworkPreferences(next, String(client?.account.account_id || ''), uploadPortrait);
    if (!editorCurrent()) return false;
    validateCharacterExtras(next, {castLimit: castLimit.value});
    rememberRoleEditor();
    app.data.drafts[publicationVisibilityKey(target)] = requestedVisibility;
    await saveRole(next, false, roleTemplate.value);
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
    clearSubmittedCopies();
    roleStatusFilter.value = requestedVisibility === 'private' ? 'local' : publish ? 'pending' : savedRoleStatus.value as RoleStatusFilter;
    creatorResults.delete(target);
    const savedMessage = fallback ? 'AI 润色未完成，已用默认样式创建，请检查开场白。' : requestedVisibility === 'private' ? '作品已保存到本地。' : publish ? '作品已提交审核。' : '作品已保存，发布范围保持不变。';
    notify(savedMessage + inspectOpening(next.opening, next).speakerNotice);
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
  if (isRoleEditor.value && role.stories) (value as RoleCard).stories = editedStories(copy(role));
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
      writer?.checkpoint();
      stagedContent = content;
      dirty = editorContent() !== content;
      draftStatus.value = dirty ? '修改尚未保存' : '草稿已保存';
      const speakerNotice = isRoleEditor.value ? inspectOpening(value.opening, value).speakerNotice : '';
      if (speakerNotice) notify(speakerNotice);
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
    error.value = '图片不能超过 5 MB，请压缩后再试。';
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
function cardStatus(key: string) {
  const status = roleStatus(key);
  if (roleStatusFilter.value === 'draft') return 'draft';
  return status === 'local' && withdrawnIds.value.has(key) ? 'withdrawn' : status;
}
async function removeRole(card: RoleCard) {
  if (unavailable.value) return;
  const key = card.id, owner = app.data, client = businessClient();
  const state = cardStatus(key), draftOnly = state === 'draft';
  const label = state === 'withdrawn' ? '已下架' : roleStatusLabel(state);
  const message = draftOnly
    ? '删除草稿《' + card.name + '》？已保存作品和已有会话保留。'
    : '删除' + label + '作品《' + card.name + '》？' + (state === 'approved' ? '作品将同时下架。' : '') + '手动草稿和已有会话保留。';
  if (!await confirmAction('确认删除', message)) return;
  if (!active || unavailable.value || owner !== app.data || client !== businessClient() || state !== cardStatus(key)) return;
  saving.value = true;
  error.value = '';
  try {
    let status = roleStatus(key);
    if (draftOnly && client) {
      const [reviews, publications] = await Promise.all([client.list('/creator/reviews?view=directory'), client.list('/publications?view=directory')]);
      if (!active || owner !== app.data || client !== businessClient()) return;
      status = creatorStatuses(client.works, publications, reviews, owner.drafts)[key] || 'draft';
    }
    if (draftOnly && status !== 'draft') {
      await removeRoleDraft(key);
      if (active && owner === app.data) notify('草稿已删除，已保存作品和已有会话保留。');
    } else await deleteRole(key, true, { draft: draftOnly });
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
const actionDialog = ref<HTMLDialogElement>();
const actionPrompt = ref({ title: '', message: '', freeLimit: false });
let resolveAction: ((accepted: boolean) => void) | undefined;

function confirmAction(title: string, message: string, freeLimit = false): Promise<boolean> {
  const dialog = actionDialog.value;
  if (!dialog || resolveAction) return Promise.resolve(false);
  actionPrompt.value = { title, message, freeLimit };
  return new Promise(resolve => {
    resolveAction = resolve;
    dialog.returnValue = '';
    dialog.showModal();
  });
}
function finishAction(accepted: boolean) {
  resolveAction?.(accepted);
  resolveAction = undefined;
}
watch(() => [app.route.page, app.route.id, app.route.draft, app.data], () => {
  actionDialog.value?.close();
  finishAction(false);
}, { flush: 'sync' });
onBeforeUnmount(() => finishAction(false));

async function removeChapter(key: string) {
  if (!await confirmAction('删除章节', '删除这个草稿章节？已保存的历史版本不受影响。')) return;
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
    clearSubmittedCopies();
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
async function restoreVersion(version: Story) {
  if (await confirmAction('恢复版本', '将此版本恢复为编辑草稿？当前已保存作品保持不变。')) {
    Object.assign(story, copy(version));
    chapterId.value = story.chapters[0]?.id || '';
    stageDraft();
    notify('已载入历史版本，请确认后保存');
  }
}
async function discardDraft(key: string) {
  if (!await confirmAction('删除草稿', '删除这份未完成草稿？已保存作品不受影响。')) return;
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
      'studio-writing': isRoleEditor || isStoryEditor,
      'creation-home': app.route.page === 'myCreation',
      'studio-index': !isRoleEditor && !isStoryEditor && !['creatorApply', 'portraitLib'].includes(app.route.page),
      'studio-advanced': isAdvancedRolePage || app.route.page === 'createSimple',
    }"
  >
    <dialog ref="actionDialog" class="studio-action-dialog dialog glass" :class="{ 'free-limit-dialog': actionPrompt.freeLimit }" aria-labelledby="studio-action-title"
      aria-describedby="studio-action-message" @close="finishAction(actionDialog?.returnValue === 'confirm')">
      <form method="dialog">
        <h2 id="studio-action-title">{{ actionPrompt.title }}</h2>
        <p id="studio-action-message">{{ actionPrompt.message }}</p>
        <footer class="toolbar">
          <button type="submit" class="button quiet" value="cancel" autofocus>{{ actionPrompt.freeLimit ? '去精简文本' : '取消' }}</button>
          <button type="submit" class="button" :class="{ primary: actionPrompt.freeLimit }" value="confirm">{{ actionPrompt.freeLimit ? '知道了，继续' : actionPrompt.title }}</button>
        </footer>
      </form>
    </dialog>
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
        <p v-if="!isAdvancedRolePage && !['createSimple', 'myCreation'].includes(app.route.page)" class="muted">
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
      >{{ creatorApproved === undefined ? '创作者' : creatorApproved ? '创作者中心' : '申请创作者' }}</button>
      <BackButton
        v-else
        :disabled="unavailable"
        @click="isAdvancedRolePage ? navigate({ page: 'myCreation' }) : back()"
      />
      <a v-if="isAdvancedRolePage" :href="creationGuideUrl" target="_blank" rel="noopener"
        class="button chip creation-guide"><BookOpen :size="14" aria-hidden="true" />创作指南</a>
    </header>
    <LocalDrafts v-if="recoveryAccount && !editorLoading && !editorLoadError &&
      (isRoleEditor || isStoryEditor || ['myCreation', 'myCharacters'].includes(app.route.page))"
      :account="recoveryAccount" :draft="draftKey()" :status="localStatus" :busy="unavailable"
      @restore="restoreEditor" />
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

    <section v-else-if="editorLoading || editorLoadError" class="glass panel empty-state" :aria-busy="editorLoading">
      <p role="status">{{ editorLoadError || '正在加载完整作品…' }}</p>
      <button v-if="editorLoadError" class="button" @click="load">重试加载作品</button>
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
      <template v-else-if="isAdvancedRolePage">
      <AdvancedRoleEditor
        :key="editorInstance"
        v-model:pending-tag="pendingTag"
        :role="role"
        v-model:visibility="publicationVisibility"
        :page="app.route.page"
        :configurations="app.configurations"
        v-model:variables-text="roleVariablesText"
        :variables-error="roleVariablesError"
        :budget="budget"
        :cast-limit="castLimit"
        :uploading="uploading"
        :carried-name="carriedRole === role.id"
        :busy="unavailable"
        :busy-reason="busyReason"
        :draft-status="draftStatus"
        @navigate="routeRole"
        @save="saveCharacter"
        @draft="saveCharacterDraft"
        @upload="(event, crop) => upload(event, 'role', crop)"
        @presentation-uploading="uploading = $event"
      >
      </AdvancedRoleEditor>
      </template>
      <div v-else class="advanced-editor advanced-page-createProBasic quick-creation">
        <form v-validate id="quick-role-form" class="advanced-form" novalidate @submit.prevent="saveCharacter()">
          <AuthoringDisplayIntro quick />
          <section class="glass advanced-section display-work" aria-label="角色信息">
            <label class="field" for="quick-role-name">
              <span class="display-label">角色名称 <span aria-hidden="true">*</span></span>
              <input id="quick-role-name" placeholder="例如「林舟」，读者会用这个名字找到角色。" v-model="role.name" aria-label="角色名称" :disabled="unavailable" maxlength="40" required />

            </label>
            <label class="field">
              <span class="display-label">一句话介绍<span class="advanced-field-counter">{{ role.subtitle?.length || 0 }} / 120</span></span>
              <input v-model="role.subtitle" aria-label="一句话介绍" placeholder="例如：一位记得每位乘客，却总错过末班车的值班员。" maxlength="120" :disabled="unavailable" />
            </label>
            <label class="field display-introduction">
              <span class="display-label">作品简介<span class="advanced-field-counter">{{ role.introduction?.length || 0 }} / 800</span></span>
              <small>列表页看到的介绍，不参与对话。</small>
              <textarea v-model="role.introduction" aria-label="作品简介" rows="3" maxlength="800" placeholder="写下相遇的地点，再留一个悬念。例如：每晚十点，旧车站会为一位失约的乘客留灯。" :disabled="unavailable" />
            </label>
            <RoleArtworkEditor :role="role" :busy="unavailable" @busy="uploading = $event" />
            <label class="field" for="quick-role-identity">
              <span class="display-label">角色描述 <span aria-hidden="true">*</span></span>
              <small>介绍角色是谁、怎样说话，以及他与读者第一次见面时的关系。</small>
              <textarea :placeholder="authoringCopy.persona" id="quick-role-identity" v-model="role.identity" aria-label="角色描述" :disabled="unavailable" :required="!role.personality.trim()" rows="5" />

            </label>
            <label class="field">
              <span class="display-label">开场白</span>
              <small>写下故事的第一幕。可直接写文字，也可用标签区分对白和旁白。</small>
              <small v-if="openingStyleError" id="quick-opening-style-error" class="field-error" role="alert">{{ openingStyleError }}</small>
              <textarea v-model="role.opening" aria-label="开场白" :placeholder="authoringCopy.opening" maxlength="1500" rows="4" :disabled="unavailable" :aria-invalid="!!openingStyleError" :aria-describedby="openingStyleError ? 'quick-opening-style-error' : undefined" @blur="checkQuickOpening" />
            </label>
            <AuthoringChatOptions :role="role" :disabled="unavailable" />
          </section>
          <WorkPublishingFields v-model:pending-tag="pendingTag" :role="role" :busy="unavailable" v-model:visibility="publicationVisibility" minimal />
          <MultiCastFields v-if="role.cardType === 'multi' && role.protagonists" :role="role" :busy="unavailable" />
          <button type="button" class="upgrade-authoring" :disabled="unavailable" @click="routeRole('createProBasic')">不够写，切换复杂创建~</button>
          <AuthoringFooter>
            <AuthoringBudget :budget="budget" :reason="unavailable ? busyReason : budget.contentUsed > budget.limit ? 'Token 超了 ' + (budget.contentUsed - budget.limit) : openingStyleError" />
            <button type="button" class="button" :disabled="unavailable" @click="saveCharacterDraft">暂存草稿</button>
            <button type="submit" form="quick-role-form" class="button primary" :disabled="unavailable || budget.contentUsed > authorSaveLimit || !!openingStyleError" >{{ uploading ? '正在上传图片…' : submitting ? '正在装扮这张卡…' : '提交' }}</button>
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
        >
        <CardImport :home="app.route.page === 'myCreation'" />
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
          v-for="card in visibleRoleCards"
          :key="card.id"
          :role="card"
          variant="studio"
          :disabled="unavailable || app.connecting || !app.ready"
          :status="cardStatus(card.id)"
          @open="openRole(card)"
        >
          <template #actions>
            <button
              class="button chip quiet"
              type="button"
              @click="editRole(card)"
            ><EditIcon v-if="roleStatusFilter==='approved'" :size="14" aria-hidden="true"/>编辑</button>
            <button v-if="roleStatusFilter === 'approved' && publishedIds.has(card.id)"
              class="button chip quiet" type="button"
              @click="navigate({page:'workAnalysis',id:publishedIds.get(card.id)})"
            ><ChartLine :size="14" aria-hidden="true"/>数据分析</button>
            <button
              class="button chip danger"
              type="button"
              :aria-label="'删除 ' + card.name"
              :disabled="unavailable"
              @click="removeRole(card)"
            ><DeleteIcon v-if="roleStatusFilter==='approved'" :size="14" aria-hidden="true"/>删除</button>
          </template>
        </RoleCardView>
      </TransitionGroup>
      <div v-if="moreRoleCards" ref="roleListEdge"><button class="quiet" @click="extendRoleCards">加载更多作品</button></div>
      <section v-if="!shownRoleCards.length" class="glass panel empty-state">
        <Sparkles :size="20" :stroke-width="1.5" aria-hidden="true" />
        <h2>还没有{{ roleStatusLabel(roleStatusFilter) }}角色</h2>
        <p class="muted">从上方选择一种创作方式，写下第一次相遇。</p>
        <button class="button chip" type="button" @click="beginRole('createProBasic')">去创建</button>
      </section>
    </template>
  </div>
</template>
