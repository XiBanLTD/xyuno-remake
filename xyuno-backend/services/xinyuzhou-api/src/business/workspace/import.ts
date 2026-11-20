import { id } from '../product/values.js';
import type { WorkspaceRepository, LegacyWorkspace, ImportReport, LegacyWork, LegacyMessage } from '../ports/workspace.js';
import type { WorkContent } from '../ports/works.js';
import { fingerprint } from '../idempotency/mutation.js';
import { BusinessError, requireValue } from '../rules.js';
import { initialVariables, validateVariables } from '../context/variables.js';
import { validatePresentationSnapshot } from '../works/service.js';
// Reads only a server-owned SQLite snapshot selected by the authenticated token
// digest. A client cannot upload another account's workspace or supply its owner.
export async function importWorkspace(c: WorkspaceRepository, account: {
    id: string;
    tokenHash: string;
}, legacyInput: unknown) {
    const legacy = legacyInput as LegacyWorkspace | null;
    const source = 'sqlite-workspace:' + account.tokenHash;
    const old = (await c.findImport([account.id, source])).rows[0];
    const digest = fingerprint(legacy?.state ?? null);
    if (old) {
        if (old.source_digest !== digest)
            throw new BusinessError('conflict', 'migration_source_changed', '旧工作区在导入后发生变化，请先核对迁移记录。');
        return old.report;
    }
    const state = legacy?.state;
    const report: ImportReport = {
        source_revision: legacy?.revision ?? 0,
        source_digest: digest,
        counts: {
            works: 0,
            personas: 0,
            conversations: 0,
            messages: 0,
            memories: 0,
            summaries: 0,
        },
        mapping: { roles: {}, stories: {}, sessions: {}, masks: {}, messages: {} },
        unresolved: [],
        preferences: null,
    };
    if (state) {
        const retainClientRef = async (table: 'personal_works' | 'personas' | 'conversations', resource: string, legacyId: unknown) => {
            if (typeof legacyId !== 'string' || !legacyId || legacyId.length > 100)
                return;
            await c.retainClientRef(table, [resource, legacyId, account.id]);
        };
        requireValue(state.version === 2, 'migration_unsupported', '不支持此工作区格式。', 'conflict');
        // A complete immutable source snapshot supports audit and rollback. Even
        // unsupported or orphaned records remain recoverable here.
        await c.snapshot([account.id, source, digest, JSON.stringify(state)]);
        const insertWork = async (w: LegacyWork, kind: 'character' | 'story') => {
            if (!w || typeof w.id !== 'string' || typeof w.name !== 'string') {
                report.unresolved.push({
                    kind,
                    id: w?.id ?? null,
                    reason: 'invalid_work',
                });
                return;
            }
            const wid = id('work'), content = structuredClone(w);
            for (const field of ['id', 'name', 'version', 'updatedAt', 'builtIn'])
                delete content[field];
            if (kind === 'story') {
                const cast = [];
                for (const cid of content.castIds || []) {
                    if (report.mapping.roles[cid])
                        cast.push(report.mapping.roles[cid]);
                    else
                        report.unresolved.push({
                            kind,
                            id: w.id,
                            reason: 'missing_cast',
                            reference: cid,
                        });
                }
                content.castIds = cast;
            }
            // Keep legacy budget compatibility, but never import executable display
            // code into new works. The untouched source remains in the audit snapshot.
            validatePresentationSnapshot({ kind, name: w.name, content });
            await c.insertWork([wid, account.id, kind, w.name, JSON.stringify(content)]);
            report.mapping[kind === 'character' ? 'roles' : 'stories'][w.id] = wid;
            await retainClientRef('personal_works', wid, w.id);
            report.counts.works++;
        };
        for (const w of state.roles || [])
            await insertWork(w, 'character');
        for (const w of state.stories || [])
            await insertWork(w, 'story');
        for (const p of state.masks || []) {
            const pid = id('persona');
            await c.insertPersona([pid, account.id, p.name || '自设', p.description || '']);
            report.mapping.masks[p.id] = pid;
            await retainClientRef('personas', pid, p.id);
            report.counts.personas++;
        }
        for (const s of state.sessions || []) {
            const kind = s.kind === 'story' ? 'story' : 'character';
            const wid = report.mapping[kind === 'story' ? 'stories' : 'roles'][s.contentId];
            const work = wid
                ? (await c.findWork([wid]))
                    .rows[0]
                : null;
            if (!work)
                report.unresolved.push({
                    kind: 'conversation',
                    id: s.id,
                    reason: 'missing_work_preserved_snapshot',
                });
            const persona = (state.masks || []).find((p) => p.id === s.maskId);
            // Preserve the conversation's own saved settings, not today's edited card.
            const snapshot: {
                kind: string;
                name: string;
                content: WorkContent;
            } = {
                kind,
                name: s.roleSnapshot?.name || s.title || work?.name || '历史会话',
                content: {
                    ...(work?.content || {}),
                    ...(kind === 'story'
                        ? { prompt: s.prompt || work?.content.prompt || '' }
                        : {
                            identity: s.prompt || work?.content.identity || '',
                            personality: '',
                            scenario: '',
                            before: '',
                            after: '',
                        }),
                },
            };
            delete snapshot.content.castIds;
            if (kind === 'character') {
                // Display settings belong to the saved session. A newly edited card
                // must not silently add its templates to an older legacy conversation.
                delete snapshot.content.presentation;
                if (s.roleSnapshot) {
                    delete snapshot.content.variables;
                    if (s.roleSnapshot.presentation !== undefined)
                        snapshot.content.presentation = structuredClone(s.roleSnapshot.presentation);
                    if (s.roleSnapshot.variables !== undefined)
                        snapshot.content.variables = structuredClone(s.roleSnapshot.variables);
                }
            }
            validatePresentationSnapshot(snapshot);
            const initialState = initialVariables(snapshot);
            const convId = id('conv');
            let seq = 1;
            await c.insertConversation([
                convId,
                account.id,
                wid || null,
                s.title || snapshot.name,
                kind,
                JSON.stringify(snapshot),
                JSON.stringify(persona
                    ? {
                        id: report.mapping.masks[persona.id],
                        name: persona.name,
                        description: persona.description,
                    }
                    : {}),
                s.configurationId || '',
            ]);
            await c.insertState([convId, JSON.stringify(Object.keys(initialState).length ? { variables: initialState } : {})]);
            report.mapping.sessions[s.id] = convId;
            await retainClientRef('conversations', convId, s.id);
            report.mapping.messages[s.id] = {};
            report.counts.conversations++;
            const mapped: {
                source: LegacyMessage;
                seq: number;
                active: boolean;
            }[] = [];
            let latestState;
            for (const m of s.messages || []) {
                if (!['user', 'assistant', 'narrator'].includes(m.role) ||
                    typeof m.text !== 'string') {
                    report.unresolved.push({
                        kind: 'message',
                        id: m.id,
                        conversation: s.id,
                        reason: 'invalid_message',
                    });
                    continue;
                }
                const mid = id('msg'), pending = !!s.pending && m.requestId === s.pending;
                const messageState = m.stateSnapshot === undefined
                    ? (Object.keys(initialState).length ? { variables: initialState } : {})
                    : structuredClone(m.stateSnapshot);
                requireValue(messageState && typeof messageState === 'object' && !Array.isArray(messageState), 'invalid_state', '消息状态快照必须是对象。');
                validateVariables(snapshot, messageState.variables || {});
                if (!pending && m.stateSnapshot !== undefined)
                    latestState = messageState;
                await c.insertMessage([mid, convId, seq, m.role, m.text, m.requestId || null,
                    JSON.stringify(messageState), !pending]);
                report.mapping.messages[s.id][m.id] = mid;
                mapped.push({ source: m, seq, active: !pending });
                seq++;
                report.counts.messages++;
                if (pending)
                    report.unresolved.push({
                        kind: 'request',
                        id: s.pending,
                        conversation: s.id,
                        reason: 'unconfirmed_legacy_request',
                    });
                if (m.candidates?.length)
                    report.unresolved.push({
                        kind: 'candidate',
                        id: m.id,
                        conversation: s.id,
                        reason: 'legacy_candidates_preserved_in_backup',
                    });
            }
            if (latestState)
                await c.updateState([convId, JSON.stringify(latestState)]);
            await c.updateSequence([
                convId,
                seq,
            ]);
            const checkpoint = Number(s.checkpoint) || 0;
            if (s.summary &&
                checkpoint > 0 &&
                checkpoint <= mapped.length &&
                mapped.slice(0, checkpoint).every((m) => m.active)) {
                await c.insertSummary([convId, s.summary, mapped[checkpoint - 1].seq]);
                report.counts.summaries++;
            }
            else if (s.summary)
                report.unresolved.push({
                    kind: 'summary',
                    conversation: s.id,
                    reason: 'unverifiable_coverage_preserved_in_backup',
                });
            for (const memory of (state.memories || []).filter((m) => m.roleId === s.contentId)) {
                const sources = (memory.sourceMessageIds || [])
                    .map((mid) => report.mapping.messages[s.id][mid])
                    .filter(Boolean);
                await c.insertMemory([
                    id('mem'),
                    convId,
                    memory.text || '',
                    memory.enabled !== false,
                    JSON.stringify(sources),
                    JSON.stringify({
                        source,
                        legacy_role_id: memory.roleId,
                        legacy_memory_id: memory.id,
                    }),
                ]);
                report.counts.memories++;
            }
        }
        for (const memory of state.memories || [])
            if (!(state.sessions || []).some((s) => s.contentId === memory.roleId))
                report.unresolved.push({
                    kind: 'memory',
                    id: memory.id,
                    reason: 'no_matching_conversation',
                });
        const preferences = {
            ...(state.preferences || {}),
            library: {
                albums: state.albums || [],
                collections: (state.collections || []).map((item) => ({
                    ...item,
                    contentId: report.mapping.roles[item.contentId] ||
                        report.mapping.stories[item.contentId] ||
                        item.contentId,
                })),
                drafts: state.drafts || {},
            },
        };
        report.preferences = preferences;
        // Other tokens can map to the same account. Never overwrite an established
        // profile or preferences when importing another token's legacy workspace.
        await c.preserveAccount([
            account.id,
            JSON.stringify(state.profile || {}),
            JSON.stringify(preferences),
        ]);
    }
    await c.recordImport([account.id, source, digest, JSON.stringify(report)]);
    return report;
}
