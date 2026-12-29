import { freeRoleWarning } from '../../../contracts/lingxin/role-prompt-budget.mjs';
import { playerPlatform } from './player-platform';
import { DeviceChat, localPath } from './local-chat/device';
import type { GatewayApi } from './api';
import {
  TASK_WAIT_TIMEOUT_MS,
  type Workspace,
  type Session,
  type Message,
  type RoleCard,
  type Story,
} from '../../../contracts/types';
import { emptyWorkspace, builtInStories } from '../catalog';
import { characterNameOf, isMultiCharacterCard } from '../../../contracts/runtime/character-contract.mjs';
import { roleContent } from './role-content';
import { normalizePureChat } from '../../../contracts/runtime/pure-chat.mjs';

type Row = Record<string, any>;
export type WorkSaveIssue = {
  workId: string;
  kind: 'character' | 'story';
  name: string;
  message: string;
};
export type WorkspaceSaveResult = { revision: number; workIssues?: WorkSaveIssue[] };
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const frontId = (r: Row) => r.client_ref || r.id;
const messageModel = (m: Row): Message => ({
  id: m.id, seq: m.seq, role: m.role, text: m.content, at: m.created_at,
  requestId: m.request_id || undefined, stateSnapshot: copy(m.state_snapshot || {}),
  innerOs: typeof m.inner_os === 'string' ? m.inner_os :
    typeof m.state_snapshot?.inner_os === 'string' ? m.state_snapshot.inner_os : undefined,
});
const canonical = (v: any): any =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, canonical(v[k])]),
        )
      : v;
const same = (a: any, b: any) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
export const requestId = () =>
  globalThis.crypto?.randomUUID?.() ||
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const n = (Math.random() * 16) | 0;
    return (c === 'x' ? n : (n & 3) | 8).toString(16);
  });
const failed = (code: string, message: string, details: Row = {}) =>
  Object.assign(new Error(message), { code, details });
export const isUncertainResponse = (error: any) =>
  error?.code === 'connection_error' ||
  error?.code === 'invalid_response' ||
  Number(error?.status) >= 500;
const storyFields = [
  'subtitle',
  'introduction',
  'tags',
  'cover',
  'imageId',
  'opening',
  'prompt',
  'castIds',
  'chapters',
];

/** Resource API facade for the existing view models. Messages are never saved
 * from a browser snapshot: only backend turn/rollback/candidate operations write them. */
export class BusinessWorkspace {
  account: Row = {};
  migration: Row = {};
  readonly works = new Map<string, Row>();
  readonly personas = new Map<string, Row>();
  readonly conversations = new Map<string, Row>();
  readonly memories = new Map<string, Row>();
  private pending = new Map<string, string>();
  private draftRetentions = new Set<string>();
  private inboxRequest?: Promise<Row>;
  private inboxDirty = false;
  private inboxView: 'summary' | 'full' = 'full';
  private workReads = new Map<string, Promise<Row>>();
  private directoryMode = false;
  constructor(readonly api: GatewayApi) {}
  device?: DeviceChat;
  local(path: string) { return localPath(path) ? this.device : undefined; }
  async read(path: string, signal?: AbortSignal) {
    if (this.local(path)) return this.device!.request(path, 'GET', undefined, undefined, signal);
    return this.api.request('/api/v1' + path, 'GET', undefined, undefined, signal);
  }
  inbox(view: 'summary' | 'full' = 'full', { revalidate = false } = {}): Promise<Row> {
    if (revalidate) this.invalidateInbox();
    if (!this.inboxRequest) this.inboxView = view;
    else if (view === 'full' && this.inboxView === 'summary') {
      this.inboxView = 'full';
      this.invalidateInbox();
    }
    return this.inboxRequest ??= this.readInbox();
  }
  private async readInbox(): Promise<Row> {
    // All callers await the same snapshot. A burst during one read needs
    // just one more pass, even if the superseded request failed.
    try {
      for (;;) {
        this.inboxDirty = false;
        try {
          const result = await this.read(this.inboxView === 'summary' ? '/social/inbox?view=summary' : '/social/inbox?limit=100');
          if (!this.inboxDirty) return result;
        } catch (error) {
          if (!this.inboxDirty) throw error;
        }
        if (globalThis.document?.hidden || this.api.sessionCurrent?.() === false)
          throw new DOMException('Inbox no longer visible', 'AbortError');
      }
    } finally {
      this.inboxRequest = undefined;
    }
  }
  invalidateInbox() {
    if (!this.inboxRequest) return false;
    // readInbox clears this flag at the start of each HTTP read. Signals
    // during that read share its successor, including when it is a retry.
    this.inboxDirty = true;
    return true;
  }
  async write(path: string, method: string, body: Row, key?: string, imageHash?: string, saveTarget?: string) {
    const signature = method + path + (path === '/assets' && imageHash ? imageHash : JSON.stringify(canonical(body)));
    key = key || this.pending.get(signature) || requestId();
    this.pending.set(signature, key);
    const receipt = saveTarget ? this.saveReceipt(saveTarget, key) : undefined;
    try {
      const result = this.local(path) ? await this.device!.request(path, method, body, key) :
        await this.api.request('/api/v1' + path, method, body, key);
      if (path.startsWith('/social/')) this.invalidateInbox();
      this.pending.delete(signature);
      receipt?.(true);
      return result;
    } catch (error) {
      // Retain the key after a lost response, but a definitive rejection may
      // be corrected and submitted as a new operation.
      if (!isUncertainResponse(error) && !(path === '/assets' && (error as any)?.code === 'image_busy'))
        this.pending.delete(signature);
      receipt?.(false, error);
      throw error;
    }
  }
  async list(path: string) {
    const rows: Row[] = [];
    let cursor = '';
    do {
      const page = await this.read(
        path +
          (path.includes('?') ? '&' : '?') +
          'limit=100' +
          (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
      );
      rows.push(...page.items);
      cursor = page.next_cursor || '';
    } while (cursor);
    return rows;
  }
  async initialize() {
    this.migration = await this.write('/migration/workspace', 'POST', {});
  }
  private cache(map: Map<string, Row>, rows: Row[]) {
    map.clear();
    for (const row of rows) map.set(frontId(row), row);
  }
  private own(map: Map<string, Row>, id: string) {
    const row = map.get(id);
    if (!row)
      throw failed(
        'resource_missing',
        '内容尚未保存或已不存在，请刷新后重试。',
      );
    return row;
  }
  work(id: string) {
    return this.own(this.works, id);
  }
  adoptWork(row: Row) {
    this.works.set(frontId(row), row);
    // Editable nested fields must not mutate the saved comparison baseline.
    return copy(this.modelWork(row));
  }
  async createDraftWork(role: RoleCard): Promise<RoleCard> {
    // Validate and persist before adding a preferences-only draft to the live
    // work list. A rejected draft must not break every later workspace save.
    const row = this.works.get(role.id) || await this.write('/works', 'POST', {
      client_id: role.id,
      kind: 'character',
      name: role.name,
      content: this.content(role, 'character'),
    });
    return this.adoptWork(row) as RoleCard;
  }
  async preparePublication(frontendId: string) {
    if (this.work(frontendId).directory) {
      const row = await this.read('/works/' + encodeURIComponent(this.work(frontendId).id));
      if (this.work(frontendId).directory) this.works.set(frontendId, row);
    }
    const work = this.work(frontendId);
    for (const serverId of work.content.castIds || []) {
      const role = [...this.works.values()].find((r) => r.id === serverId);
      if (role) await this.preparePublication(frontId(role));
    }
    if (/^[a-f0-9]{64}$/.test(work.content.imageId || '')) {
      const asset = await this.write('/assets', 'POST', {
        legacy_image_id: work.content.imageId,
      });
      const updated = await this.write('/works/' + work.id, 'PATCH', {
        revision: work.revision,
        content: { ...work.content, imageId: asset.id, cover: '' },
      });
      this.works.set(frontendId, updated);
    }
  }
  conversation(s: Session) {
    return this.own(this.conversations, s.id);
  }
  /** Persist one conversation setting without replaying unrelated workspace
   * edits. The full workspace save remains available for editor changes. */
  async patchConversation(s: Session, changes: Row) {
    const current = this.conversation(s);
    const updated = await this.write('/conversations/' + current.id, 'PATCH', {
      revision: current.revision,
      ...changes,
    });
    this.conversations.set(s.id, updated);
    s.conversationId = updated.id;
    s.revision = updated.revision;
    return updated;
  }
  private content(w: RoleCard | Story, kind: 'character' | 'story', resolveCast = true) {
    const result: Row = kind === 'character' ? copy(roleContent(w as RoleCard)) : {};
    if (kind === 'story') {
      for (const k of storyFields)
        if ((w as any)[k] !== undefined) result[k] = copy((w as any)[k]);
      result.castIds = ((w as Story).castIds || []).map(
        (id) => resolveCast ? this.work(id).id : id,
      );
    }
    // Signed addresses are resolved separately; stable image IDs are persisted.
    if (result.imageId) result.cover = '';
    return result;
  }
  async refreshWork(contentId: string, state: Workspace) {
    const row = await this.read('/works/' + this.work(contentId).id);
    this.works.set(contentId, row);
    const list = row.kind === 'character' ? state.roles : state.stories;
    const index = list.findIndex(value => value.id === contentId);
    if (index >= 0) list[index] = this.modelWork(row);
  }
  async ensureWork(contentId: string, state: Workspace) {
    if (!this.work(contentId).directory) {
      const row = this.work(contentId), list = row.kind === 'character' ? state.roles : state.stories;
      const index = list.findIndex(value => value.id === contentId);
      if (index >= 0 && list[index].detailLoaded === false) list[index] = this.modelWork(row);
      return;
    }
    let request = this.workReads.get(contentId);
    if (!request) {
      request = this.read('/works/' + encodeURIComponent(this.work(contentId).id));
      this.workReads.set(contentId, request);
      void request.finally(() => { if (this.workReads.get(contentId) === request) this.workReads.delete(contentId); }).catch(() => {});
    }
    const row = await request;
    // A concurrent save/full read takes precedence over an older directory read.
    if (!this.work(contentId).directory) return;
    const list = row.kind === 'character' ? state.roles : state.stories;
    const index = list.findIndex(value => value.id === contentId);
    if (index < 0) return;
    this.works.set(contentId, row);
    list[index] = this.modelWork(row);
  }
  async ensureDrafts(keys: string[], state: Workspace) {
    const unloaded = keys.filter(key => (state.drafts[key] as Row)?.directory === true);
    if (!unloaded.length) return;
    const result = await this.read('/me/drafts?' + unloaded.map(key => 'key=' + encodeURIComponent(key)).join('&'));
    if (result.revision !== this.account.revision) throw failed('revision_conflict', '资料已在其他窗口更新，请刷新后再打开草稿。');
    for (const key of unloaded) {
      if ((state.drafts[key] as Row)?.directory !== true) continue;
      if (Object.hasOwn(result.drafts, key)) {
        state.drafts[key] = copy(result.drafts[key]);
        this.account.preferences.library.drafts[key] = copy(result.drafts[key]);
      } else throw failed('draft_missing', '草稿已发生变化，请刷新后重试。');
    }
  }
  private modelWork(r: Row) {
    const base = {
      detailLoaded: !r.directory,
      id: frontId(r),
      name: r.name,
      subtitle: '',
      introduction: '',
      tags: [],
      cover: '',
      opening: '',
      updatedAt: r.updated_at,
      identity: '',
      personality: '',
      scenario: '',
      before: '',
      after: '',
      configurationId: '',
      allowStories: true,
      version: r.revision + 1,
      prompt: '',
      castIds: [],
      chapters: [],
      ...r.content,
      sourcePublicationId: r.source_publication_id || undefined,
    };
    if (r.kind === 'story')
      base.castIds = (r.content.castIds || []).map((id: string) =>
        frontId([...this.works.values()].find((w) => w.id === id) || { id }),
      );
    if (
      r.kind === 'story' &&
      builtInStories.some((s) => s.id === frontId(r) && s.name === r.name)
    )
      (base as any).builtIn = true;
    return base;
  }
  async exportState(): Promise<Workspace> {
    const snapshot = await this.read('/me/export');
    if (this.device) snapshot.conversations = await this.device.exportRooms();
    // Do not replace the live workspace's revision baselines or loaded windows.
    return (await new BusinessWorkspace(this.api).load(snapshot)).state;
  }
  async load(snapshot?: Row): Promise<{
    state: Workspace;
    revision: number;
    writeId: string;
  }> {
    this.directoryMode = !snapshot;
    this.account = snapshot ? snapshot.account : await this.read('/me?view=directory');
    if (!snapshot && playerPlatform && !this.account.device_chat)
      throw new Error('当前账号未开启设备会话，无法在应用中加载。原有记录已保留。');
    if (!snapshot && this.account.device_chat && this.account.account_id !== this.device?.owner)
      this.device = new DeviceChat(this.api, this.account.account_id);
    const [works, personas, conversations]: Row[][] = snapshot ? [snapshot.works, snapshot.personas, snapshot.conversations] : await Promise.all([
      this.list('/works?view=directory'),
      this.list('/personas'),
      this.list('/conversations?view=directory'),
    ]);
    this.cache(this.works, works);
    this.cache(this.personas, personas);
    this.cache(this.conversations, conversations);
    this.memories.clear();
    const state = emptyWorkspace(),
      // The account cache is the last persisted comparison baseline. Editable
      // drafts/albums must not mutate it through a shared object reference.
      prefs = copy(this.account.preferences || {}),
      library = prefs.library || {};
    state.roles = works
      .filter((w) => w.kind === 'character')
      .map((r) => this.modelWork(r));
    state.stories = works
      .filter((w) => w.kind === 'story')
      .map((r) => this.modelWork(r));
    state.masks = personas.map((r) => ({
      id: frontId(r),
      name: r.name,
      description: r.description,
      avatarImageId: r.avatar_asset_id || undefined,
    }));
    state.profile = { ...state.profile, ...this.account.display };
    const { library: unused, ...appearance } = prefs;
    state.preferences = { ...state.preferences, ...appearance };
    state.albums = library.albums || [];
    state.drafts = library.drafts || {};
    state.collections = (library.collections || []).map((item: Row) => ({
      ...item,
      contentId: frontId(
        works.find((w) => w.id === item.contentId) || { id: item.contentId },
      ),
    }));
    // The list contains a short preview; full windows load only when opened.
    for (const row of conversations) {
      const work = works.find((w) => w.id === row.work_id),
        persona = personas.find((p) => p.id === row.persona_snapshot?.id);
      const s: Session = {
        id: frontId(row),
        contentId: work ? frontId(work) : row.work_id || '',
        kind: row.kind === 'story' ? 'story' : 'role',
        title: row.title,
        cover: row.work_snapshot.content.cover || '',
        imageId: row.work_snapshot.content.imageId || undefined,
        prompt: '',
        configurationId: row.configuration_id,
        model: row.model,
        conversationId: row.id,
        revision: row.revision,
        messages: [],
        summary: '',
        choices: [],
        maskId: persona ? frontId(persona) : '',
        audio: false,
        updatedAt: row.updated_at,
        unread: !!row.unread,
        status: 'idle',
        scroll: 0,
      };
      if (!persona)
        s.maskId =
          row.persona_snapshot.client_ref || row.persona_snapshot.id || '';
      const preview = row.recent_messages || [];
      s.messages = (snapshot ? preview : preview.slice(-2)).map(messageModel);
      s.historyBefore = !snapshot && preview.length > 2 ? s.messages[0]?.seq : null;
      s.historyLoaded = !!snapshot;
      this.applyConversation(s, row, row.summary || {});
      state.sessions.push(s);
      s.memoriesState = snapshot ? 'loaded' : 'unloaded';
      for (const m of snapshot ? row.memories : []) {
        this.memories.set(frontId(m), m);
        state.memories.push({
          id: frontId(m),
          roleId: s.contentId,
          sourceSessionId: s.id,
          text: m.text,
          category: '事实',
          enabled: m.enabled,
          sourceMessageIds: m.source_message_ids,
          updatedAt: m.updated_at,
        });
      }
    }
    return { state, revision: this.account.revision, writeId: '' };
  }
  async pendingDisplay(s: Session, key: string) {
    if (!s.conversationId || !this.device) return;
    const screen = await this.device.pendingScreen(s.conversationId, key);
    if (!screen || screen.conversation.revision !== s.revision) return;
    // Project onto a detached session. Never publish old task state or write the save baseline.
    const display = { ...s };
    this.applyConversation(display, screen.conversation, screen.summary);
    const { roleSnapshot, playerDisplayName, chatOptions, innerOs } = display;
    const messages: Message[] = screen.messages.items.map(messageModel);
    return { roleSnapshot, playerDisplayName, chatOptions, innerOs, messages };
  }
  async refresh(s: Session, signal?: AbortSignal) {
    const existing = this.conversation(s),
      cid = existing.id;
    const { conversation: row, summary, candidates, messages: page } =
      await this.read(`/conversations/${cid}/view?candidates=latest`, signal);
    const messages: Message[] = page.items.map(messageModel);
    if (signal?.aborted) throw signal.reason;
    this.conversations.set(s.id, row);
    const last = messages.at(-1),
      anchor = messages.at(-2);
    if (last?.role === 'assistant' && anchor?.role === 'user') {
      const options = candidates.items.filter(
        (c: Row) => c.anchor_message_id === anchor.id,
      );
      if (options.length) {
        last.candidates = options.map((c: Row) => c.content);
        last.candidateIds = options.map((c: Row) => c.id);
        last.selectedCandidate = last.candidates!.indexOf(last.text);
      }
    }
    s.messages = messages;
    s.historyBefore = page.next_before_seq ?? null;
    s.historyLoaded = true;
    this.applyConversation(s, row, summary);
  }
  async loadOlder(s: Session, signal?: AbortSignal) {
    const before = s.historyBefore;
    if (!before) return;
    const revision = s.revision;
    const page = await this.read(`/conversations/${this.conversation(s).id}/messages?limit=50&before_seq=${before}`, signal);
    if (signal?.aborted) throw signal.reason;
    if (s.revision !== revision || s.historyBefore !== before) return;
    const ids = new Set(s.messages.map(m => m.id));
    s.messages = [...page.items.filter((m: Row) => !ids.has(m.id)).map(messageModel), ...s.messages];
    s.historyBefore = page.next_before_seq ?? null;
  }
  async openingMessage(s: Session, signal?: AbortSignal): Promise<Message | undefined> {
    const page = await this.read(`/conversations/${this.conversation(s).id}/messages?limit=1`, signal);
    if (signal?.aborted) throw signal.reason;
    return page.items[0] ? messageModel(page.items[0]) : undefined;
  }
  private applyConversation(s: Session, row: Row, summary: Row | null) {
    s.playerDisplayName = row.persona_snapshot?.name || row.player_defaults?.name || row.work_snapshot?.content?.player?.name;
    s.detailLoaded = !row.directory;
    s.appearance = copy(row.appearance || {});
    s.appearanceRevision = row.appearance_revision || 0;
    s.chatOptions = normalizePureChat(row.chat_options?.pure_chat);
    if (!row.work_snapshot.content.pureChat?.enabled) s.chatOptions.enabled = false;
    s.innerOs = row.kind === 'character'
      ? row.chat_options?.inner_os !== false && row.work_snapshot.content.innerOs !== false
      : undefined;
    s.storyId = row.work_snapshot?.storyId;
    s.roleSnapshot =
      row.kind === 'character'
        ? {
            name: row.work_snapshot.name,
            freeRoleWarning: !row.directory && freeRoleWarning(row.work_snapshot),
            hasOpeningText: !!row.work_snapshot.content.opening?.trim(),
            storyTitle: row.work_snapshot.content.storyTitle,
            authorNote: row.work_snapshot.content.authorNote,
            thinkingPhrases: row.work_snapshot.content.thinkingPhrases ? copy(row.work_snapshot.content.thinkingPhrases) : undefined,
            artwork: copy(row.work_snapshot.content.artwork || {}),
            imageId: row.work_snapshot.content.imageId || undefined,
            ...(row.work_snapshot.content.backgroundImageId ? { backgroundImageId: row.work_snapshot.content.backgroundImageId } : {}),
            ...(row.work_snapshot.content.voiceConfigurationId ? { voiceConfigurationId: row.work_snapshot.content.voiceConfigurationId } : {}),
            characterName: characterNameOf(row.work_snapshot),
            multiCharacter: isMultiCharacterCard(row.work_snapshot.content),
            displayRules: copy(row.work_snapshot.content.displayRules || []),
            commands: copy(row.work_snapshot.content.commands || []),
            ...(row.work_snapshot.content.presentation === undefined
              ? {}
              : { presentation: copy(row.work_snapshot.content.presentation) }),
            before: row.work_snapshot.content.before,
            after: row.work_snapshot.content.after,
            ...(row.work_snapshot.content.variables === undefined
              ? {}
              : { variables: copy(row.work_snapshot.content.variables) }),
            innerOs: row.work_snapshot.content.innerOs !== false,
            pureChat: { enabled: row.work_snapshot.content.pureChat?.enabled === true },
            stageEnabled: row.work_snapshot.content.stageEnabled,
          }
        : undefined;
    s.imageId = row.work_snapshot.content.imageId || undefined;
    s.chapters =
      row.kind === 'story'
        ? copy(row.work_snapshot.content.chapters || [])
        : undefined;
    s.cover = row.work_snapshot.content.cover || '';
    s.revision = row.revision;
    s.model = row.model;
    s.conversationId = row.id;
    s.summary = summary?.text || '';
    s.memoryNoticeId = summary?.memory_notice_id || undefined;
    s.memoryNoticeReason = summary?.memory_notice_reason || undefined;
    s.compressionNoticeId = summary?.compression_notice_id || undefined;
    s.updatedAt = row.updated_at;
    s.pending = row.active_task?.id;
    if (row.active_task) {
      s.pendingStartedAt ||= Date.now();
      s.status = 'uncertain';
    } else {
      s.pendingStartedAt = undefined;
      s.pendingNotice = undefined;
      s.status = 'idle';
    }
    s.lastTask = row.last_task;
  }
  syncMetadata(state: Workspace) {
    for (const s of state.sessions) {
      const r = this.conversations.get(s.id);
      if (r) {
        s.conversationId = r.id;
        s.revision = r.revision;
      }
    }
  }
  // Android only. Replays of a pending key share the order of its first
  // dispatch, even when another save has since targeted the same resource.
  private saveOrder = 0;
  private saveRequests?: Map<string, { order: number; confirmed: boolean }>;
  private uncertainSaves?: Map<string, number>;
  get hasUnconfirmedSave() { return !!this.uncertainSaves?.size; }
  private saveReceipt(target: string, key: string) {
    const requests = this.saveRequests ??= new Map();
    const attempt = requests.get(key) ?? { order: ++this.saveOrder, confirmed: false };
    requests.set(key, attempt);
    return (ok: boolean, error?: unknown) => {
      const unknown = !ok && isUncertainResponse(error);
      if (!unknown) requests.delete(key);
      const pending = this.uncertainSaves?.get(target) ?? 0;
      if (ok) {
        attempt.confirmed = true;
        if (attempt.order >= pending) this.uncertainSaves?.delete(target);
      } else if (!attempt.confirmed && attempt.order > pending &&
          (unknown || (error as any)?.code === 'revision_conflict')) {
        (this.uncertainSaves ??= new Map()).set(target, attempt.order);
      }
    };
  }
  private async saveWrite(path: string, method: string, body: Row) {
    const target = JSON.stringify([method, path, body.client_id]);
    return await this.write(path, method, body, undefined, undefined, target);
  }
  async save(state: Workspace, retainDraftIds: string[] = [], manualDeleteIds: string[] = []): Promise<WorkspaceSaveResult> {
    const write = playerPlatform ? this.saveWrite.bind(this) : this.write.bind(this);
    const workIssues: WorkSaveIssue[] = [];
    const blockedWorks = new Set<string>(), blockedSessions = new Set<string>();
    // Keep the deletion intent across a lost response and retrySave(). A retry
    // must never downgrade automatic cleanup into an unconditional deletion.
    for (const id of retainDraftIds) this.draftRetentions.add(id);
    for (const id of manualDeleteIds) this.draftRetentions.delete(id);
    // Create dependencies before stories and conversations. Only changed resource
    // bodies are sent, with each resource's server revision.
    for (const [kind, items] of [
      ['character', state.roles],
      ['story', state.stories],
    ] as const) {
      for (const w of items) {
        if (w.detailLoaded === false) continue;
        this.draftRetentions.delete(w.id);
        if (
          kind === 'story' &&
          (w as Story).builtIn &&
          !state.sessions.some((s) => s.contentId === w.id) &&
          !this.works.has(w.id)
        )
          continue;
        if (kind === 'story' && (w as Story).castIds.some(id => blockedWorks.has(id))) {
          blockedWorks.add(w.id);
          workIssues.push({ workId: w.id, kind, name: w.name, message: '参演角色的修改尚未保存，请先修正对应角色。' });
          continue;
        }
        const existing = this.works.get(w.id),
          editable = { name: w.name, content: this.content(w, kind, false) };
        if (existing?.directory) throw failed('work_not_loaded', '作品尚未完整读取，未保存不完整的内容。');
        const previous = existing && this.content(this.modelWork(existing), kind, false);
        if (
          existing &&
          // Compare the same editable projection on both sides. Loading an old
          // card adds UI defaults; that alone must never rewrite its content.
          same({ name: existing.name, content: previous }, editable)
        )
          continue;
        const body = { name: w.name, content: this.content(w, kind) };
        if (existing && previous && kind === 'character') {
          for (const key of Object.keys(body.content)) {
            if (!Object.hasOwn(existing.content, key) && same(previous[key], body.content[key]))
              delete body.content[key];
          }
        }
        try {
          const result = existing
            ? await write('/works/' + existing.id, 'PATCH', {
                revision: existing.revision,
                ...body,
              })
            : await write('/works', 'POST', {
                client_id: w.id,
                kind,
                ...body,
              });
          this.works.set(w.id, result);
        } catch (error) {
          // Only confirmed presentation rejections are independent failures.
          // Authentication, conflicts and uncertain writes still stop the save.
          const problem = error as { status?: number; code?: string; message?: string };
          if (problem.status !== 400 || !['style_placement', 'invalid_presentation'].includes(problem.code || '')) throw error;
          blockedWorks.add(w.id);
          workIssues.push({ workId: w.id, kind, name: w.name, message: problem.message || '展示内容未通过检查，请修正后保存。' });
        }
      }
    }
    for (const p of state.masks) {
      const old = this.personas.get(p.id),
        body = { name: p.name, description: p.description, avatar_asset_id: p.avatarImageId || null };
      if (old && same({ name: old.name, description: old.description, avatar_asset_id: old.avatar_asset_id || null }, body))
        continue;
      this.personas.set(
        p.id,
        old
          ? await write('/personas/' + old.id, 'PATCH', {
              revision: old.revision,
              ...body,
            })
          : await write('/personas', 'POST', { client_id: p.id, ...body }),
      );
    }
    for (const s of state.sessions) {
      if (!this.conversations.has(s.id) && blockedWorks.has(s.contentId)) {
        blockedSessions.add(s.id);
        continue; // Never create a new session from the old, rejected work body.
      }
      const old = this.conversations.get(s.id),
        persona = s.maskId
          ? this.personas.get(s.maskId)?.id ||
            ([
              old?.persona_snapshot?.id,
              old?.persona_snapshot?.client_ref,
            ].includes(s.maskId)
              ? old?.persona_snapshot.id
              : null)
          : null;
      if (s.maskId && !persona)
        throw failed('persona_missing', '所选自设不存在。');
      if (!old) {
        let work = this.work(s.contentId);
        if (s.storyId && work.source_publication_id && !work.source_author_id)
          work = await this.read('/works/' + encodeURIComponent(work.id));
        const row = await write('/conversations', 'POST', {
          client_id: s.id,
          ...(s.storyId ? {workId:work.id, storyId:s.storyId, authorId:work.source_author_id || this.account.account_id} : {work_id:work.id}),
          title: s.title,
          configuration_id: s.configurationId,
          persona_id: persona,
          model: s.model || 'bluecatfree',
        });
        this.conversations.set(s.id, row);
        continue;
      }
      const patch: Row = { revision: old.revision };
      if (s.model && s.model !== old.model) patch.model = s.model;
      if (s.title !== old.title) patch.title = s.title;
      if (s.configurationId !== old.configuration_id)
        patch.configuration_id = s.configurationId;
      // Directory previews omit card permissions. Never persist their display defaults.
      if (s.detailLoaded === true && !old.directory && s.kind === 'role' && old.kind === 'character') {
        const options: Row = {};
        const content = old.work_snapshot?.content;
        if (s.chatOptions) {
          const previous = normalizePureChat(old.chat_options?.pure_chat);
          const pure = normalizePureChat(s.chatOptions, previous);
          if (!same(pure, previous) && (!pure.enabled || content?.pureChat?.enabled === true))
            options.pure_chat = pure;
        }
        if (typeof s.innerOs === 'boolean' && s.roleSnapshot?.innerOs === true &&
            content && content.innerOs !== false && s.innerOs !== (old.chat_options?.inner_os !== false))
          options.inner_os = s.innerOs;
        if (Object.keys(options).length) patch.chat_options = options;
      }
      const selectedPersona = s.maskId ? this.personas.get(s.maskId) : undefined;
      const selectedChanged = selectedPersona && (
        selectedPersona.name !== old.persona_snapshot?.name ||
        selectedPersona.description !== old.persona_snapshot?.description ||
        (selectedPersona.avatar_asset_id || null) !== (old.persona_snapshot?.avatar_asset_id || null)
      );
      if (persona !== (old.persona_snapshot?.id || null) || (selectedChanged && !s.pending && !s.pendingRequestId))
        patch.persona_id = persona;
      if (Object.keys(patch).length > 1)
        this.conversations.set(
          s.id,
          await write('/conversations/' + old.id, 'PATCH', patch),
        );
    }
    for (const memory of state.memories) {
      if (memory.sourceSessionId && blockedSessions.has(memory.sourceSessionId)) continue;
      if (!memory.sourceSessionId)
        throw failed('memory_session_required', '请选择这条记忆所属的会话。');
      const conv = this.own(this.conversations, memory.sourceSessionId),
        old = this.memories.get(memory.id);
      const body = {
        text: memory.text,
        enabled: memory.enabled,
        source_message_ids: memory.sourceMessageIds,
      };
      if (old && old.conversation_id !== conv.id)
        throw failed(
          'memory_scope_locked',
          '请在目标会话新建记忆，不能转移原记忆。',
        );
      if (
        old &&
        same(
          {
            text: old.text,
            enabled: old.enabled,
            source_message_ids: old.source_message_ids,
          },
          body,
        )
      )
        continue;
      const result = await write(
        `/conversations/${conv.id}/memories` + (old ? '/' + old.id : ''),
        old ? 'PATCH' : 'POST',
        old
          ? { revision: old.revision, ...body }
          : { client_id: memory.id, ...body },
      );
      this.memories.set(memory.id, result);
      conv.revision = result.conversation_revision;
    }
    for (const [mid, m] of this.memories)
      if (state.sessions.some(s => this.conversations.get(s.id)?.id === m.conversation_id && s.memoriesState === 'loaded') &&
          !state.memories.some((x) => x.id === mid)) {
        // The saved snapshot must have actually loaded this collection. A
        // preference save queued before lazy loading must never erase memories.
        await write(
          `/conversations/${m.conversation_id}/memories/${m.id}`,
          'DELETE',
          { revision: m.revision },
        );
        this.memories.delete(mid);
        const entry = [...this.conversations.values()].find(
          (c) => c.id === m.conversation_id,
        );
        if (entry) entry.revision++;
      }
    for (const [sid, c] of this.conversations)
      if (!state.sessions.some((s) => s.id === sid)) {
        await write('/conversations/' + c.id, 'DELETE', {
          revision: c.revision,
        });
        this.conversations.delete(sid);
        for (const [mid, m] of this.memories)
          if (m.conversation_id === c.id) this.memories.delete(mid);
      }
    for (const [pid, p] of this.personas)
      if (!state.masks.some((x) => x.id === pid)) {
        await write('/personas/' + p.id, 'DELETE', {
          revision: p.revision,
        });
        this.personas.delete(pid);
      }
    for (const [wid, w] of this.works)
      if (![...state.roles, ...state.stories].some((x) => x.id === wid)) {
        await write('/works/' + w.id, 'DELETE', {
          revision: w.revision,
          ...(this.draftRetentions.has(wid) ? { draft_retention: true } : {}),
        });
        this.works.delete(wid);
        this.draftRetentions.delete(wid);
      }
    const preferences = {
      ...state.preferences,
      library: {
        albums: state.albums,
        collections: state.collections.map((x) => ({
          ...x,
          contentId: this.works.get(x.contentId)?.id || x.contentId,
        })),
        drafts: state.drafts,
      },
    };
    if (
      !same(preferences, this.account.preferences) ||
      !same(state.profile, this.account.display)
    ) {
      const draftChanges = { set: {} as Row, remove: [] as string[] };
      if (this.directoryMode) {
        const previous = this.account.preferences?.library?.drafts || {};
        for (const [key, value] of Object.entries(state.drafts)) {
          if ((value as Row)?.directory === true) continue;
          if (!Object.hasOwn(previous, key) || !same(previous[key], value)) draftChanges.set[key] = value;
        }
        draftChanges.remove = Object.keys(previous).filter(key => !Object.hasOwn(state.drafts, key));
      }
      const { drafts: _drafts, ...library } = preferences.library;
      const result = await write('/me/preferences', 'PATCH', {
        revision: this.account.revision,
        preferences: this.directoryMode ? { ...preferences, library } : preferences,
        display: state.profile,
        ...(this.directoryMode ? { draft_changes: draftChanges } : {}),
      });
      Object.assign(this.account, result);
      if (this.directoryMode) this.account.preferences = copy(preferences);
    }
    return { revision: this.account.revision, workIssues };
  }
  async task(path: string, body: Row, key: string = requestId(), completion?: Promise<void>, assertCurrent?: () => void) {
    if (this.local(path)) return this.device!.request(path, 'POST', body, key);
    let active = true, lookup: Promise<Row> | undefined;
    const lookupController = new AbortController();
    const unknown = () => failed('task_submission_unknown', '连接断了，正在重连；这次回复可能已经生成。', { requestId: key });
    const check = () => { if (!active) throw unknown(); assertCurrent?.(); };
    const recover = () => {
      check();
      // HTTP failure and WS completion may arrive together. Share one lookup;
      // neither path may replay a write because the other has already finished.
      return lookup ||= this.read('/requests/' + encodeURIComponent(key), lookupController.signal)
        .finally(() => { lookup = undefined; });
    };
    const submit = async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        check();
        try {
          const result = await this.write(path, 'POST', body, key);
          check();
          return result;
        } catch (error) {
          check();
          if (!isUncertainResponse(error)) throw error;
          try {
            return await recover();
          } catch (lookupError) {
            check();
            if ((lookupError as any).status !== 404 && !isUncertainResponse(lookupError))
              throw lookupError;
          }
        }
      }
      throw unknown();
    };
    // A completed subscription can wake a read while POST is still waiting
    // for its response. A failed socket/404 never authorizes another POST.
    const notified = new Promise<Row>((resolve, reject) => {
      void completion?.then(async () => {
        if (!active) return;
        try { const result = await recover(); check(); resolve(result); }
        catch (error) {
          if (active && (error as any).status !== 404 && !isUncertainResponse(error) && Number((error as any).status) !== 429)
            reject(error);
        }
      }, () => {});
    });
    try { return await Promise.race([submit(), notified]); }
    finally {
      active = false;
      // Only stop the redundant GET. The original durable submission remains
      // valid; a late POST failure is observed above but cannot trigger retries.
      lookupController.abort();
    }
  }
  async wait(
    task: Row,
    signal?: AbortSignal,
    onStatus?: (task: Row) => void,
    events?: { done: Promise<void>; readonly connected: boolean },
  ) {
    const deadline = Date.now() + TASK_WAIT_TIMEOUT_MS;
    const waiting = new Set([
      'queued',
      'pending',
      'waiting_license',
      'running',
      'awaiting_upstream',
    ]);
    let status = '';
    // `task_status` is the public, provider-neutral contract. Keep accepting
    // the legacy `status` field while older gateways are still in service.
    const stateOf = (row: Row) => row.task_status || row.status || 'unknown';
    let lastNoticeKey = '';
    const publish = (next: Row, initial = false) => {
      const state = stateOf(next);
      const queued = state === 'queued' || state === 'pending';
      const noticeKey = queued ? [state, next.error?.code || '', initial].join('|') : state;
      if (noticeKey === lastNoticeKey) return;
      lastNoticeKey = noticeKey;
      status = state;
      onStatus?.(next);
    };
    let delay = 1000, wakePending = false, disposed = false;
    let wake: (() => void) | undefined;
    const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
    const wakeNow = () => {
      if (disposed) return;
      wakePending = true;
      delay = 1000;
      wake?.();
    };
    const visibility = () => { if (!hidden()) wakeNow(); };
    const pause = (ms: number) => new Promise<void>(resolve => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        clearTimeout(timer);
        wake = undefined;
        wakePending = false;
        resolve();
      };
      wake = finish;
      timer = setTimeout(finish, wakePending ? 0 : ms);
    });
    // A notification never supplies the authoritative result or creates a turn.
    void events?.done.then(wakeNow, wakeNow);
    signal?.addEventListener('abort', wakeNow);
    if (typeof window !== 'undefined') window.addEventListener('online', wakeNow);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', visibility);
    try {
      publish(task, true);
      while (waiting.has(stateOf(task))) {
        if (signal?.aborted)
          throw failed('cancelled', '操作已停止。', { taskId: task.id });
        if (Date.now() > deadline)
          throw failed('task_pending', '任务仍在执行，可以稍后查询。', {
            taskId: task.id,
          });
        const hint = Math.min(8000, Math.max(1000, Number(task.next_poll_ms) || 1000));
        const queued = status === 'queued' || status === 'pending';
        await pause(hidden() || offline() ? 30000 : events?.connected && !queued ? 15000 : Math.max(delay, hint));
        if (signal?.aborted) throw failed('cancelled', '操作已停止。', { taskId: task.id });
        if (offline()) continue;
        delay = Math.min(8000, delay * 2);
        try {
          task = await this.read('/tasks/' + task.id, signal);
        } catch (error) {
          // A temporary network outage does not make a durable job fail.
          if (signal?.aborted) throw failed('cancelled', '操作已停止。', { taskId: task.id });
          if (isUncertainResponse(error) || Number((error as any)?.status) === 429) continue;
          throw error;
        }
        if (stateOf(task) !== status) delay = 1000;
        publish(task);
      }
    } finally {
      disposed = true;
      signal?.removeEventListener('abort', wakeNow);
      if (typeof window !== 'undefined') window.removeEventListener('online', wakeNow);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', visibility);
    }
    const finalState = stateOf(task);
    if (finalState !== 'completed')
      throw failed(
        task.error?.code || 'generation_failed',
        task.error?.message || '生成未完成，原对话已保留。',
        { terminalStatus: finalState, taskId: task.id },
      );
    return task.result;
  }
}
