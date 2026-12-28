import { randomUUID } from 'node:crypto';
import type { Conversation, ConversationScope, ConversationAccount, ConversationSnapshot, ConversationAlgorithms, ConversationInference, ConversationMemory, ConversationState, ConversationPersona, ConversationMessageQuery } from '../ports/conversations.js';
const id = (prefix: string) => `${prefix}_${randomUUID()}`;
async function owned(c: Pick<ConversationScope, 'conversations'>, account: ConversationAccount, table: 'conversations', resource: unknown, lock?: boolean): Promise<Conversation>;
async function owned(c: Pick<ConversationScope, 'conversations'>, account: ConversationAccount, table: 'personas', resource: unknown, lock?: boolean): Promise<ConversationPersona>;
async function owned(c: Pick<ConversationScope, 'conversations'>, account: ConversationAccount, table: 'personal_works', resource: unknown, lock?: boolean): Promise<import('../ports/conversations.js').ConversationSourceWork>;
async function owned(c: Pick<ConversationScope, 'conversations'>, account: ConversationAccount, table: 'conversations' | 'personas' | 'personal_works', resource: unknown, lock = false) {
    const row = table === 'conversations' ? await c.conversations.findOwned(account.id, resource, lock) : table === 'personas' ? await c.conversations.findPersona(account.id, resource, lock) : await c.conversations.findWork(account.id, resource, lock);
    if (!row)
        throw new BusinessError('missing', 'not_found', '内容不存在或无权访问。');
    return row;
}
import { BusinessError, fields, text, requireValue, revision, } from '../rules.js';
import { page, tailPage, forwardPage, type BoundedPaging } from '../pagination.js';
import { candidateBounds, memoryBounds } from './page-bounds.js';
import { fingerprint } from '../idempotency/mutation.js';
import { validateContextPolicy } from '../context/policy.js';
import { validateCardBudget } from '../works/service.js';
import { semanticAssetIds } from '@xinyuzhou/contracts/semantic-prose';
import { initialVariables, validateVariables, } from '../context/variables.js';
import { normalizePureChat } from '@xinyuzhou/contracts/pure-chat';
// Presentation-only inner OS data is kept on message snapshots for display,
// but must never become part of the mutable gameplay state after a candidate
// selection or rollback.
function gameplayState(snapshot: unknown = {}): Record<string, unknown> {
    const state = snapshot && typeof snapshot === 'object'
        ? structuredClone(snapshot) as Record<string, unknown>
        : {};
    delete state.inner_os;
    return state;
}
export async function idleConversation(c: Pick<ConversationScope, 'conversations'>, account: ConversationAccount, conversationId: string, { queueBehindAutomatic = false } = {}) {
    const conv = await owned(c, account, 'conversations', conversationId, true);
    const active = await c.conversations.activeJobs([conv.id, queueBehindAutomatic]);
    if (active.rows.length)
        throw new BusinessError('conflict', 'conversation_busy', '当前会话正在生成或整理，请稍后再试。');
    return conv;
}
export async function touch(c: Pick<ConversationScope, 'conversations'>, conversationId: string, invalidates: unknown = false) {
    if (invalidates)
        await c.conversations.deleteSummary([conversationId]);
    return (await c.conversations.touch([conversationId])).rows[0];
}
function validateFixedContext(algorithms: ConversationAlgorithms, conversation: Record<string, unknown>, state: Record<string, unknown> = {}, memories: ReadonlyArray<{
    text: string;
    enabled?: boolean;
}> = []) {
    // The full provider/application budget is checked again before inference.
    // Catch an impossible Lingxin snapshot here, including the combined cast and
    // selected chapter, without imposing Lingxin limits on external models.
    if ((conversation.model || 'qwen3.7-plus') === 'qwen3.7-plus')
        algorithms.compressionPlan(algorithms.assemble({ conversation, state, memories }), { force: true });
}
export class ConversationsService {
    constructor(private readonly db: ConversationScope, private readonly algorithms: ConversationAlgorithms, readonly inference?: ConversationInference) { }
    async validateFixedContext(account: ConversationAccount, conversation: Conversation, state: Record<string, unknown> = {}, memories: ReadonlyArray<{
        text: string;
        enabled?: boolean;
    }> = []) {
        if (!this.inference)
            return validateFixedContext(this.algorithms, conversation, state, memories);
        const budget = await this.inference.budget(account, conversation.configuration_id, AbortSignal.timeout(10000), conversation.model);
        this.algorithms.compressionPlan(this.algorithms.assemble({ conversation, state, memories,
            applicationCharacters: budget.applicationCharacters, measure: budget.measure,
            unit: budget.unit, contextBudget: budget.budget, promptBudget: budget.promptBudget,
            inputBudget: budget.inputBudget }), { ...budget, force: true });
    }
    async appearance(c: ConversationScope, account: ConversationAccount, convId: string, body: unknown) {
        fields(body, ['revision', 'background_asset_id', 'update_notice']);
        const conv = await owned(c, account, 'conversations', convId, true);
        revision(body, conv.appearance_revision);
        const appearance = { ...conv.appearance };
        if ('update_notice' in body) {
            const notice = body.update_notice;
            requireValue(notice && typeof notice === 'object' && !Array.isArray(notice), 'invalid_notice', '更新提示设置无效。');
            fields(notice, ['disabled', 'dismissed']);
            requireValue(typeof notice.disabled === 'boolean' && typeof notice.dismissed === 'string' && notice.dismissed.length <= 128, 'invalid_notice', '更新提示设置无效。');
            appearance.update_notice = notice;
        }
        if ('background_asset_id' in body) {
            const assetId = body.background_asset_id;
            requireValue(!assetId || !conv.work_snapshot.content.backgroundImageId, 'author_background_locked', '作者已设置背景，不能替换为个人背景。', 'conflict');
            requireValue(assetId === null || typeof assetId === 'string' && /^asset_[a-f0-9-]{36}$/.test(assetId), 'invalid_asset', '请选择有效的背景图片。');
            if (assetId)
                await c.assets.privateAccess(account, assetId);
            await c.conversations.deleteAppearanceReferences([account.id, 'appearance:' + convId]);
            if (assetId)
                await c.assets.grant(account, assetId, 'conversation', 'appearance:' + convId);
            if (assetId)
                appearance.background_asset_id = assetId;
            else
                delete appearance.background_asset_id;
        }
        return (await c.conversations.updateAppearance([convId, JSON.stringify(appearance)])).rows[0];
    }
    async detail(c: ConversationScope, account: ConversationAccount, convId: string) {
        const conv = await owned(c, account, 'conversations', convId);
        const tasks = (await c.conversations.recentTasks([convId])).rows;
        return {
            ...conv,
            active_task: tasks.find((t) => ['pending', 'running'].includes(t.status)) || null,
            last_task: tasks[0] || null,
        };
    }
    async view(c: ConversationScope, account: ConversationAccount, convId: string, latestCandidates = false) {
        // One snapshot for the first screen: a concurrent turn/rollback must not
        // mix a new revision with the previous messages or candidate selection.
        const conversation = await this.detail(c, account, convId);
        const summary = (await c.conversations.summary([convId])).rows[0]
            || { text: '', covered_through_seq: 0, revision: 0 };
        const messages = await this.#messagePage(c, convId, { limit: '50', latest: 'true', after_seq: null, before_seq: null, has_after_seq: false, has_before_seq: false, has_latest: true });
        const last = messages.items.at(-1), anchor = messages.items.at(-2);
        const candidates = latestCandidates
            ? { items: last?.role === 'assistant' && anchor?.role === 'user'
                    ? (await c.conversations.screenCandidates([convId, anchor.id])).rows : [] }
            : await this.#candidateList(c, convId, { limit: candidateBounds.limit, cursor: null });
        return { conversation, summary, candidates, messages };
    }
    async list(account: ConversationAccount, { limit, cursor }: {
        limit: number;
        cursor: string;
    }, client = this.db) {
        return page((await client.conversations.list([account.id, cursor, limit + 1])).rows, limit);
    }
    async workPreview(c: ConversationScope, account: ConversationAccount, convId: string) {
        const conv = await owned(c, account, 'conversations', convId);
        if (!conv.work_id)
            return { available: false, revision: conv.revision };
        if (!(await c.conversations.personalExists([conv.work_id, account.id])).rows.length)
            return { available: false, revision: conv.revision };
        const personal = await owned(c, account, 'personal_works', conv.work_id);
        let sourceUpdate;
        if (personal.source_publication_id) {
            try {
                const publication = await c.works.publicGet(account, personal.source_publication_id, true);
                const comparable = (content: import('../ports/works.js').WorkContent) => { const { configurationId, castIds, cast, cover, ...rest } = content; return rest; };
                const newer = new Date(publication.updated_at as string).getTime() > new Date(conv.created_at).getTime();
                const changed = newer && (publication.name !== conv.work_snapshot.name || fingerprint(comparable(publication.content)) !== fingerprint(comparable(conv.work_snapshot.content)));
                sourceUpdate = { available: true, changed, fingerprint: fingerprint({ id: publication.id, revision: publication.revision }) };
            }
            catch (error) {
                if (!(error instanceof BusinessError) || !['forbidden', 'missing'].includes(error.kind))
                    throw error;
                sourceUpdate = { available: false };
            }
        }
        const proposed = await c.works.snapshot(account, conv.work_id);
        const { context_policy: _sessionPolicy, ...sourceSnapshot } = conv.work_snapshot;
        return {
            available: true,
            revision: conv.revision,
            current: conv.work_snapshot,
            proposed,
            ...(sourceUpdate ? { source_update: sourceUpdate } : {}),
            fingerprint: fingerprint(proposed),
            changed: fingerprint(proposed) !== fingerprint(sourceSnapshot),
        };
    }
    async create(c: ConversationScope, account: ConversationAccount, body: unknown) {
        fields(body, [
            'work_id',
            'persona_id',
            'title',
            'configuration_id',
            'model',
            'client_id',
        ]);
        const work = await c.works.snapshot(account, body.work_id);
        const persona = body.persona_id
            ? await owned(c, account, 'personas', body.persona_id)
            : {};
        const playerDefaults = (await c.conversations.playerPreferences([account.id])).rows[0]?.preferences?.player || {};
        const title = body.title === undefined
            ? work.name
            : text(body.title, 'title', 150, true);
        const configuration = text(body.configuration_id ?? work.content.configurationId ?? '', 'configuration_id', 200);
        const model = text(body.model ?? 'qwen3.7-plus', 'model', 100, true);
        const convId = id('conv');
        const opening = work.content.opening || '';
        const variables = initialVariables(work);
        const initialState = Object.keys(variables).length ? { variables } : {};
        const chatOptions = work.kind === 'character'
            ? { pure_chat: normalizePureChat(work.content.pureChat) }
            : {};
        const initialConversation = { work_snapshot: work, persona_snapshot: persona, player_defaults: playerDefaults, model, chat_options: chatOptions };
        if (this.inference) {
            const budget = await this.inference.budget(account, configuration, AbortSignal.timeout(10000), model);
            this.algorithms.compressionPlan(this.algorithms.assemble({ conversation: initialConversation, state: initialState,
                // Check a minimal first message before persisting an unusable session.
                input: '你好', applicationCharacters: budget.applicationCharacters,
                measure: budget.measure, unit: budget.unit, contextBudget: budget.budget,
                promptBudget: budget.promptBudget, inputBudget: budget.inputBudget,
                messages: opening ? [{ seq: 1, role: 'assistant', content: opening }] : [],
            }), { ...budget, force: true });
        }
        else
            validateFixedContext(this.algorithms, initialConversation, initialState);
        const conv = (await c.conversations.create([
            convId,
            account.id,
            body.work_id,
            title,
            work.kind,
            JSON.stringify(work),
            JSON.stringify(persona.id
                ? {
                    id: persona.id,
                    client_ref: persona.client_ref,
                    name: persona.name,
                    description: persona.description,
                    avatar_asset_id: persona.avatar_asset_id || null,
                    revision: persona.revision,
                }
                : {}),
            configuration,
            model,
            opening ? 2 : 1,
            body.client_id === undefined
                ? null
                : text(body.client_id, 'client_id', 100, true),
            JSON.stringify(playerDefaults),
            JSON.stringify(chatOptions),
        ])).rows[0];
        await c.assets.references(account, 'conversation', convId, work.content, { additionalIds: persona.avatar_asset_id ? [persona.avatar_asset_id] : [] });
        if (work.kind === 'character' && work.content.imageId && !work.content.backgroundImageId) {
            await c.assets.grant(account, work.content.imageId, 'conversation', 'appearance:' + convId);
            conv.appearance = { background_asset_id: work.content.imageId };
            await c.conversations.setInitialAppearance([convId, JSON.stringify(conv.appearance)]);
        }
        if (opening)
            await c.conversations.insertOpening([id('msg'), convId, opening, JSON.stringify(initialState)]);
        await c.conversations.insertState([
            convId,
            JSON.stringify(initialState),
        ]);
        return conv;
    }
    async patch(c: ConversationScope, account: ConversationAccount, convId: string, body: unknown) {
        fields(body, [
            'revision',
            'title',
            'persona_id',
            'configuration_id',
            'apply_work',
            'work_fingerprint',
            'chapter_index',
            'model',
            'context_policy',
            'chat_options',
        ]);
        const conv = await idleConversation(c, account, convId);
        revision(body, conv.revision);
        if ('model' in body)
            conv.model = text(body.model, 'model', 100, true);
        if ('chat_options' in body) {
            requireValue(body.chat_options && typeof body.chat_options === 'object' && !Array.isArray(body.chat_options), 'invalid_chat_options', '纯聊模式设置无效。');
            fields(body.chat_options, ['pure_chat']);
            if (body.chat_options.pure_chat !== undefined)
                conv.chat_options = { pure_chat: normalizePureChat(body.chat_options.pure_chat) };
            else
                conv.chat_options = {};
        }
        if ('title' in body)
            conv.title = text(body.title, 'title', 150, true);
        if ('configuration_id' in body)
            conv.configuration_id = text(body.configuration_id, 'configuration_id', 200);
        if ('persona_id' in body) {
            const p = body.persona_id
                ? await owned(c, account, 'personas', body.persona_id)
                : {};
            conv.persona_snapshot = p.id
                ? {
                    id: p.id,
                    client_ref: p.client_ref,
                    name: p.name,
                    description: p.description,
                    avatar_asset_id: p.avatar_asset_id || null,
                    revision: p.revision,
                }
                : {};
        }
        requireValue(!('chapter_index' in body) || body.apply_work === true, 'invalid_chapter', '更新设定时才能在此选择章节；普通进度请使用会话状态接口。');
        requireValue(!('work_fingerprint' in body) || body.apply_work === true, 'invalid_field', 'work_fingerprint 只能用于应用作品设定。');
        if ('apply_work' in body) {
            requireValue(typeof body.apply_work === 'boolean', 'invalid_field', 'apply_work must be boolean');
            if (body.apply_work) {
                const previous = conv.work_snapshot;
                conv.work_snapshot = await c.works.snapshot(account, conv.work_id);
                if ('work_fingerprint' in body)
                    requireValue(body.work_fingerprint === fingerprint(conv.work_snapshot), 'work_preview_changed', '作品或参演角色在预览后发生了修改，请重新检查最新设定。', 'conflict');
                // Applying a newer work version does not reset a session preference.
                if (previous.context_policy !== undefined)
                    conv.work_snapshot.context_policy = previous.context_policy;
                const current = (await c.conversations.state([convId])).rows[0];
                const selected = this.algorithms.chapterSelection(previous, current.data);
                const chapters = conv.work_snapshot.content.chapters || [];
                const data = { ...current.data };
                if ('chapter_index' in body) {
                    if (body.chapter_index === null && !chapters.length)
                        delete data.chapter_index;
                    else
                        data.chapter_index = body.chapter_index;
                }
                else if (selected &&
                    JSON.stringify(previous.content.chapters) !== JSON.stringify(chapters)) {
                    const matches = chapters
                        .map((chapter, index) => ({ chapter, index }))
                        .filter(({ chapter }) => selected.chapter.id && chapter.id === selected.chapter.id);
                    requireValue(matches.length === 1, 'chapter_mapping_required', '新设定中的当前章节已移除或无法匹配，请同时选择新的 chapter_index。', 'conflict');
                    data.chapter_index = matches[0].index;
                }
                this.algorithms.chapterSelection(conv.work_snapshot, data);
                await c.conversations.updateAppliedState([convId, JSON.stringify(data)]);
            }
        }
        if ('context_policy' in body) {
            if (body.context_policy === null)
                delete conv.work_snapshot.context_policy;
            else
                conv.work_snapshot.context_policy = validateContextPolicy(body.context_policy);
        }
        if (body.apply_work || 'persona_id' in body || 'model' in body || 'context_policy' in body) {
            const state = (await c.conversations.stateData([convId])).rows[0]?.data || {};
            const memories = (await c.conversations.enabledMemories([convId])).rows;
            await this.validateFixedContext(account, conv, state, memories);
        }
        await c.assets.references(account, 'conversation', convId, conv.work_snapshot.content, { additionalIds: conv.persona_snapshot.avatar_asset_id ? [conv.persona_snapshot.avatar_asset_id] : [] });
        await c.conversations.updateSettings([
            convId,
            conv.title,
            conv.configuration_id,
            JSON.stringify(conv.persona_snapshot),
            JSON.stringify(conv.work_snapshot),
            conv.model,
            JSON.stringify(conv.chat_options || {}),
        ]);
        // Summaries describe message history, not the editable work/persona. New
        // settings enter fixed context directly; rereading all old messages would
        // lose the rolling boundary (including deliberately omitted memory).
        return touch(c, convId);
    }
    async remove(c: ConversationScope, account: ConversationAccount, convId: string, body: unknown) {
        fields(body, ['revision']);
        const conv = await idleConversation(c, account, convId);
        revision(body, conv.revision);
        await c.conversations.deleteResourceReferences([account.id, convId]);
        await c.conversations.remove([
            convId,
            account.id,
        ]);
        return { id: convId, deleted: true };
    }
    async messages(c: ConversationScope, account: ConversationAccount, convId: string, search: ConversationMessageQuery) {
        await owned(c, account, 'conversations', convId);
        return this.#messagePage(c, convId, search);
    }
    async #messagePage(c: ConversationScope, convId: string, search: ConversationMessageQuery) {
        const limit = Number(search.limit || 50), after = Number(search.after_seq || 0), backwards = search.has_before_seq || search.latest === 'true', before = Number(search.before_seq || 2147483647);
        requireValue(Number.isSafeInteger(limit) &&
            limit > 0 &&
            limit <= 100 &&
            Number.isSafeInteger(after) &&
            after >= 0 && after <= 2147483647 &&
            Number.isSafeInteger(before) && before > 0 && before <= 2147483647 &&
            !(backwards && search.has_after_seq) &&
            !(search.has_before_seq && search.has_latest) &&
            (!search.has_latest || search.latest === 'true'), 'invalid_pagination', 'Invalid message pagination');
        const { rows } = await c.conversations.messagePage([convId, backwards ? before : after, limit + 1], backwards);
        const items = rows.slice(0, limit);
        if (backwards)
            items.reverse();
        return {
            items: items.map((row) => ({
                ...row,
                ...(typeof row.state_snapshot?.inner_os === 'string'
                    ? { inner_os: row.state_snapshot.inner_os }
                    : {}),
            })),
            next_after_seq: !backwards && rows.length > limit ? items[items.length - 1].seq : null,
            ...(backwards ? { next_before_seq: rows.length > limit ? items[0].seq : null } : {}),
        };
    }
    async memory(c: ConversationScope, account: ConversationAccount, convId: string, memoryId: string | null, method: string, body: unknown, paging: BoundedPaging = { limit: memoryBounds.limit, cursor: null }) {
        if (method === 'GET') {
            await owned(c, account, 'conversations', convId);
            return forwardPage((await c.conversations.memoryPage([convId, paging.cursor, paging.limit + 1])).rows, paging.limit);
        }
        const conv = await idleConversation(c, account, convId);
        fields(body, method === 'DELETE'
            ? ['revision']
            : ['revision', 'text', 'enabled', 'source_message_ids', 'client_id']);
        let existing;
        if (memoryId) {
            existing = (await c.conversations.lockMemory([memoryId, convId])).rows[0];
            if (!existing)
                throw new BusinessError('missing', 'not_found', '记忆不存在。');
            revision(body, existing.revision);
        }
        if (method === 'DELETE') {
            await c.conversations.deleteMemory([
                memoryId,
            ]);
            await touch(c, convId);
            return { id: memoryId, deleted: true };
        }
        const value = 'text' in body ? text(body.text, 'text', 2000, true) : existing?.text;
        requireValue(!!value, 'invalid_field', '记忆内容不能为空。');
        const enabled = body.enabled ?? existing?.enabled ?? true;
        requireValue(typeof enabled === 'boolean', 'invalid_field', 'enabled must be boolean');
        const sources = body.source_message_ids ?? existing?.source_message_ids ?? [];
        requireValue(Array.isArray(sources) &&
            sources.length <= 30 &&
            sources.every((x) => typeof x === 'string'), 'invalid_sources', 'Invalid sources');
        if (sources.length) {
            const valid = await c.conversations.activeMessageIds([convId, sources]);
            requireValue(valid.rows.length === new Set(sources).size, 'invalid_sources', '只能引用本会话的有效消息。');
        }
        const mid = memoryId || id('mem');
        // Disabling/deleting or reducing an existing memory must remain possible
        // even when an old conversation is already over budget.
        if (enabled && !(existing?.enabled &&
            JSON.stringify(value).length <= JSON.stringify(existing.text).length)) {
            const memories: {
                text: string;
                enabled: boolean;
            }[] = (await c.conversations.enabledMemories([conv.id])).rows.filter(row => row.id !== mid);
            memories.push({ text: value, enabled: true });
            const state = (await c.conversations.stateData([conv.id])).rows[0]?.data || {};
            await this.validateFixedContext(account, conv, state, memories);
        }
        const memory = (await c.conversations.saveMemory([
            mid,
            conv.id,
            value,
            enabled,
            JSON.stringify(sources),
            body.client_id === undefined
                ? null
                : text(body.client_id, 'client_id', 100, true),
        ])).rows[0];
        const updated = await touch(c, convId);
        return { ...memory, conversation_revision: updated.revision };
    }
    async state(c: ConversationScope, account: ConversationAccount, convId: string, method: string, body: unknown) {
        const conv = method === 'GET'
            ? await owned(c, account, 'conversations', convId)
            : await idleConversation(c, account, convId);
        const current = (await c.conversations.state([convId])).rows[0];
        if (method === 'GET')
            return current;
        fields(body, ['revision', 'data']);
        revision(body, current.revision);
        requireValue(body.data &&
            typeof body.data === 'object' &&
            !Array.isArray(body.data) &&
            JSON.stringify(body.data).length <= 64000, 'invalid_state', '状态应为不超过 64000 字符的 JSON 对象。');
        const data = body.data as Record<string, unknown>;
        this.algorithms.chapterSelection(conv.work_snapshot, data);
        if (data.notes !== undefined)
            requireValue(typeof data.notes === 'string' && data.notes.length <= 12000, 'invalid_progress_note', '进度笔记不能超过 12000 字。');
        if (data.todos !== undefined) {
            const todos = data.todos;
            requireValue(Array.isArray(todos) && todos.length <= 30, 'invalid_todos', '待办最多 30 条。');
            const ids = new Set();
            for (const todo of todos) {
                requireValue(todo && typeof todo === 'object' && !Array.isArray(todo), 'invalid_todos', '待办格式不正确。');
                fields(todo, ['id', 'text', 'done']);
                text(todo.id, 'todo.id', 100, true);
                text(todo.text, 'todo.text', 2082, true);
                requireValue(typeof todo.done === 'boolean' && !ids.has(todo.id), 'invalid_todos', '待办状态或编号不正确。');
                ids.add(todo.id);
            }
        }
        if (data.variables !== undefined)
            validateVariables(conv.work_snapshot, data.variables);
        const memories = (await c.conversations.enabledMemories([convId])).rows;
        await this.validateFixedContext(account, conv, data, memories);
        const row = (await c.conversations.saveState([conv.id, JSON.stringify(data)])).rows[0];
        return { ...row, conversation_revision: (await touch(c, convId)).revision };
    }
    async listSaves(c: ConversationScope, account: ConversationAccount, convId: string) {
        await owned(c, account, 'conversations', convId);
        const { rows } = await c.conversations.saveStats([convId]);
        return { items: rows.map(({ total_count, ...row }) => row), total: rows[0]?.total_count || 0 };
    }
    async save(c: ConversationScope, account: ConversationAccount, convId: string, body: unknown) {
        fields(body, ['name', 'revision']);
        const conv = await idleConversation(c, account, convId);
        revision(body, conv.revision);
        // idleConversation holds this conversation's row lock for the transaction,
        // so concurrent requests cannot both claim the twentieth slot.
        const count = (await c.conversations.saveCount([convId])).rows[0].total;
        requireValue(count < 20, 'save_limit_reached', '每个会话最多20条存档，请先删除一条。', 'conflict');
        const messages = (await c.conversations.activeMessageContents([convId])).rows;
        const authorizedImages = new Set((await c.conversations.conversationAssetIds([account.id, convId])).rows.map((row) => row.asset_id));
        const snapshot = {
            conversation: conv,
            messages: messages.map((x) => x.id),
            memories: (await c.conversations.memories([convId])).rows,
            summary: (await c.conversations.summary([convId])).rows[0] || null,
            state: (await c.conversations.state([convId])).rows[0],
        };
        const saveId = id('save');
        await c.assets.references(account, 'save', saveId, conv.work_snapshot.content, { additionalIds: conv.work_snapshot.content.presentation?.version === 2
                ? messages.flatMap((message) => semanticAssetIds(message.content)).filter((assetId) => authorizedImages.has(assetId)) : [] });
        return (await c.conversations.insertSave([
            saveId,
            convId,
            text(body.name, 'name', 150, true),
            JSON.stringify(snapshot),
        ])).rows[0];
    }
    async deleteSave(c: ConversationScope, account: ConversationAccount, convId: string, saveId: string, body: unknown) {
        fields(body, ['revision']);
        const conv = await idleConversation(c, account, convId);
        revision(body, conv.revision);
        const { rows } = await c.conversations.deleteSave([saveId, convId]);
        requireValue(rows.length, 'not_found', '存档不存在。', 'missing');
        await c.conversations.deleteSaveReferences([account.id, saveId]);
        return { id: saveId, deleted: true, conversation_revision: (await touch(c, convId)).revision };
    }
    async restore(c: ConversationScope, account: ConversationAccount, convId: string, saveId: string, body: unknown) {
        fields(body, ['revision']);
        const conv = await idleConversation(c, account, convId);
        revision(body, conv.revision);
        const save = (await c.conversations.save([saveId, convId])).rows[0];
        if (!save)
            throw new BusinessError('missing', 'not_found', '存档不存在。');
        const s = save.snapshot;
        requireValue(s.state && typeof s.state === 'object', 'invalid_save', '存档状态无效。');
        if (s.summary) {
            const summary = s.summary;
            requireValue(summary.conversation_id === convId && typeof summary.text === 'string' &&
                Number.isInteger(summary.covered_through_seq) && summary.covered_through_seq >= 0 &&
                summary.covered_through_seq < s.conversation.next_seq &&
                Number.isInteger(summary.source_revision) && summary.source_revision <= s.conversation.revision, 'invalid_save', '存档记忆边界无效。');
            if (summary.covered_through_seq)
                requireValue((await c.conversations.summaryMessages([convId, summary.covered_through_seq, s.messages])).rows.length, 'invalid_save', '存档记忆与聊天记录不匹配。');
        }
        validateCardBudget(s.conversation.work_snapshot);
        await this.validateFixedContext(account, { ...s.conversation, model: conv.model, configuration_id: conv.configuration_id }, s.state.data, s.memories);
        validateVariables(s.conversation.work_snapshot, s.state.data?.variables || {});
        await c.assets.references(account, 'conversation', convId, s.conversation.work_snapshot.content, {
            additionalIds: (await c.conversations.saveAssetIds([account.id, save.id])).rows.map((row) => row.asset_id),
        });
        await c.conversations.restoreActiveMessages([convId, s.messages]);
        await c.conversations.deleteMemories([convId]);
        for (const m of s.memories)
            await c.conversations.restoreMemory([
                m.id,
                convId,
                m.text,
                JSON.stringify(m.source_message_ids),
                m.enabled,
                m.revision + 1,
                JSON.stringify(m.origin || {}),
                m.client_ref || null,
            ]);
        await c.conversations.restoreState([convId, JSON.stringify(gameplayState(s.state.data)), !!s.state.invalidated, s.state.saved_at || null]);
        await c.conversations.restoreSettings([
            convId,
            JSON.stringify(s.conversation.work_snapshot),
            JSON.stringify(s.conversation.persona_snapshot),
            s.conversation.configuration_id,
        ]);
        // Restore the memory captured with this exact branch, never the current
        // (possibly future) summary. Legacy saves without memory rebuild normally.
        // Restoring is not a new compression event: do not replay historical toasts.
        const updated = await touch(c, convId, true);
        if (s.summary)
            await c.conversations.insertSummary([convId, s.summary.text, s.summary.covered_through_seq, updated.revision,
                null, null, s.summary.memory_notice_reason || null]);
        return updated;
    }
    async candidates(c: ConversationScope, account: ConversationAccount, convId: string, paging: BoundedPaging) {
        await owned(c, account, 'conversations', convId);
        return this.#candidateList(c, convId, paging);
    }
    /** The newest candidates, oldest first within the page; `cursor` is the id of the oldest candidate already held. */
    async #candidateList(c: ConversationScope, convId: string, paging: BoundedPaging) {
        if (paging.cursor !== null)
            requireValue(await c.conversations.candidateExists([convId, paging.cursor]), 'invalid_pagination', 'Invalid cursor');
        return tailPage((await c.conversations.candidatePage([convId, paging.cursor, paging.limit + 1])).rows, paging.limit);
    }
    async selectCandidate(c: ConversationScope, account: ConversationAccount, convId: string, candidateId: string, body: unknown) {
        fields(body, ['revision']);
        const conv = await idleConversation(c, account, convId);
        revision(body, conv.revision);
        const candidate = (await c.conversations.candidate([candidateId, convId])).rows[0];
        if (!candidate)
            throw new BusinessError('missing', 'not_found', '候选不存在。');
        const candidateSnapshot = candidate.state_snapshot || {};
        const candidateState = gameplayState(candidateSnapshot);
        validateVariables(conv.work_snapshot, candidateState.variables || {});
        const recent = (await c.conversations.recentMessages([convId])).rows;
        requireValue(recent.length === 2 &&
            recent[0].role === 'assistant' &&
            recent[1].id === candidate.anchor_message_id, 'candidate_stale', '只能切换当前最后一轮的候选回复；历史消息请先回溯。', 'conflict');
        const source = candidate.job_id ? (await c.conversations.candidateSource([candidate.job_id, account.id, convId])).rows[0] : null;
        const candidateSummary = source?.result?.candidate_summary;
        if (candidateSummary)
            requireValue(source.source_revision === conv.revision &&
                candidateSummary.covered_through_seq < recent[1].seq, 'candidate_stale', '会话记忆已变化，请重新生成。', 'conflict');
        const old = recent[0], mid = id('msg');
        await c.conversations.deactivateMessage([old.id]);
        await c.conversations.insertCandidateMessage([
            mid,
            convId,
            conv.next_seq,
            candidate.content,
            old.request_id,
            JSON.stringify(candidateSnapshot),
            source?.request_id || old.request_id,
        ]);
        await c.conversations.advanceSequence([
            convId,
        ]);
        await c.conversations.disableMemoryForMessage([convId, old.id]);
        // The candidate carries the state produced by its own answer. Selecting it
        // commits that snapshot atomically; an unselected candidate never changes
        // the live state.
        await c.conversations.setLiveState([convId, JSON.stringify(candidateState)]);
        const existingSummary = (await c.conversations.summaryBoundary([convId])).rows[0];
        // Replacing the last reply cannot invalidate a summary strictly before its
        // user message. Preserve it for legacy candidates without a saved summary.
        const updated = await touch(c, convId, !!candidateSummary ||
            (existingSummary && existingSummary.covered_through_seq >= recent[1].seq));
        if (candidateSummary)
            await c.conversations.insertSummary([convId, candidateSummary.text, candidateSummary.covered_through_seq, updated.revision, candidateSummary.memory_notice_id, candidateSummary.compression_notice_id || null, candidateSummary.memory_notice_reason || null]);
        if (candidateSummary?.memory_notice_id === candidate.job_id)
            await c.conversations.advanceProfileWatermark([convId, candidateSummary.covered_through_seq]);
        return {
            conversation_id: convId,
            revision: updated.revision,
            message: { id: mid, role: 'assistant', text: candidate.content },
        };
    }
    async rollback(c: ConversationScope, account: ConversationAccount, convId: string, body: unknown) {
        fields(body, ['revision', 'message_id']);
        const conv = await idleConversation(c, account, convId);
        revision(body, conv.revision);
        const source = (await c.conversations.activeMessage([body.message_id, convId])).rows[0];
        if (!source)
            throw new BusinessError('missing', 'not_found', '消息不存在。');
        const removed = (await c.conversations.rollbackMessages([convId, source.seq])).rows.map((m) => m.id);
        await c.conversations.disableMemoriesForMessages([convId, removed]);
        const previous = (await c.conversations.previousState([convId, source.seq])).rows[0];
        const initial = initialVariables(conv.work_snapshot);
        const restoredState = gameplayState(previous?.state_snapshot ||
            (Object.keys(initial).length ? { variables: initial } : {}));
        validateVariables(conv.work_snapshot, restoredState.variables || {});
        await c.conversations.setLiveState([convId, JSON.stringify(restoredState)]);
        // A rollback after the covered boundary only changes the recent suffix.
        // Keep both text and empty discard watermarks; invalidate only overlap.
        await c.conversations.deleteOverlappingSummary([convId, source.seq]);
        return touch(c, convId);
    }
}
