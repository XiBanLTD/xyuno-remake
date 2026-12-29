import { randomUUID } from 'node:crypto';
import { hasTaxonomyContent, projectTaxonomyContent, resolveTaxonomyWrite, taxonomyContentChanged, type TaxonomySnapshotReader } from '../taxonomy/resolver.js';
import type { Work, WorkContent, Snapshot, WorkScope, WorkAccount, Safety, Preferences, DraftRow, Publication, Draft } from '../ports/works.js';
const id = (prefix: string) => `${prefix}_${randomUUID()}`;
async function owned(scope: WorkScope, account: WorkAccount, table: 'personal_works', id: unknown, lock?: boolean): Promise<Work>;
async function owned(scope: WorkScope, account: WorkAccount, table: 'shared_works', id: unknown, lock?: boolean): Promise<Publication>;
async function owned(scope: WorkScope, account: WorkAccount, table: 'personal_works' | 'shared_works', id: unknown, lock = false) {
    const row = table === 'personal_works' ? await scope.works.findPersonal(account.id, id, lock) : await scope.works.findPublication(account.id, id, lock);
    if (!row)
        throw new BusinessError('missing', 'not_found', '内容不存在或无权访问。');
    return row;
}
import { BusinessError, fields, text, requireValue, revision, } from '../rules.js';
import { page } from '../pagination.js';
import { imageIds } from '../assets/images.js';
import { variableDefinitions, validateVariables } from '../context/variables.js';
import { validateContextPolicy } from '../context/policy.js';
import { inspectPresentation, renderPresentation } from '@xinyuzhou/contracts/role-presentation';
import { inspectAuthoringFields } from '@xinyuzhou/contracts/status-bar-rules';
import { semanticAssetIds } from '@xinyuzhou/contracts/semantic-prose';
import { CHARACTER_EXTRA_FIELDS, validateCharacterExtras, characterNameOf, protagonistFields } from '@xinyuzhou/contracts/character-contract';
import { storyKeys, storyFromRoot, selectedContent, authorLimit, authorSaveLimit, authorUnits, STORY_LINE_LIMIT, STORY_TITLE_LIMIT, STORY_INTRO_LIMIT, type StoryLine } from '@xinyuzhou/contracts/story-lines';
function validateCharacterContract(snapshot: Snapshot) {
    if (snapshot.kind !== 'character')
        return;
    try {
        validateCharacterExtras(snapshot.content || {});
    }
    catch (error) {
        throw new BusinessError('invalid', 'invalid_character', (error as Error).message);
    }
}
function validateRolePresentation(snapshot: Snapshot) {
    if (!Object.hasOwn(snapshot.content || {}, 'presentation'))
        return;
    requireValue(snapshot.kind === 'character', 'invalid_presentation', '展示模板仅适用于角色卡。');
    variableDefinitions(snapshot);
    const result = inspectPresentation(snapshot.content.presentation, snapshot.content.variables);
    if (!result.valid)
        throw new BusinessError('invalid', 'invalid_presentation', '展示模板包含不支持或不安全的内容，请按诊断修正后保存。', {
            diagnostics: result.diagnostics,
        });
    snapshot.content.presentation = result.presentation;
}
// Revalidate stored snapshots at trust boundaries too: legacy imports and
// pre-existing publications must not bypass the current presentation policy.
export function validatePresentationSnapshot<T extends Snapshot>(snapshot: T): T {
    validateCharacterContract(snapshot);
    validateRolePresentation(snapshot);
    for (const role of snapshot.content?.cast || [])
        validatePresentationSnapshot({ ...role, kind: 'character' });
    return snapshot;
}
export function validateAuthoringStyles<T extends Snapshot>(snapshot: T): T {
    if (snapshot.kind === 'character') {
        const problems = inspectAuthoringFields(snapshot.content);
        if (problems.length)
            throw new BusinessError('invalid', 'style_placement', problems[0].message);
    }
    for (const role of snapshot.content?.cast || [])
        validateAuthoringStyles({ ...role, kind: 'character' });
    return snapshot;
}
// Stored snapshots are revalidated against the presentation policy only. As in V4, the size of a
// card is limited when it is authored (checkAuthoringBudget), never again when it is read back:
// a saved card must stay usable for publication, casting and conversations. Whether it fits the
// model window is checked per conversation (validateFixedContext).
export function validateCardBudget<T extends Snapshot>(snapshot: T): T {
    validateCharacterContract(snapshot);
    validateRolePresentation(snapshot);
    for (const role of snapshot.content?.cast || [])
        validateCardBudget({ ...role, kind: 'character' });
    return snapshot;
}
// V4 author budget: authorUnits (UTF-16 units of the prompt-bearing fields) above authorSaveLimit
// is refused. authorLimit is the editor's quota and is not enforced here.
function checkAuthoringBudget(content: WorkContent) {
    const used = authorUnits(content);
    if (used > authorSaveLimit)
        throw new BusinessError('invalid', 'character_card_too_large', `Token 超出 ${used - authorSaveLimit}，请删减后再提交。`, { characters: used, limit: authorSaveLimit, unit: 'chars' });
}
const stringFields = [
    'subtitle',
    'introduction',
    'identity',
    'personality',
    'scenario',
    'opening',
    'before',
    'after',
    'prompt',
    'cover',
    'imageId',
    'configurationId',
];
// Story lines: the first line is mirrored into the root fields, and every line
// must pass the same card rules as a standalone card.
function validateStoryLines(kind: string, content: WorkContent, name: string, preview: boolean): WorkContent {
    const lines = content.stories;
    requireValue(Array.isArray(lines) && lines.length > 0, 'invalid_character', '至少保留 1 个故事');
    requireValue(lines.length <= STORY_LINE_LIMIT, 'invalid_character', `一张卡最多 ${STORY_LINE_LIMIT} 个故事`);
    const seen = new Set<string>();
    const stories = (lines as Record<string, unknown>[]).map((line, index) => {
        requireValue(line && typeof line === 'object' && !Array.isArray(line) && Object.keys(line).every(key => storyKeys.includes(key)), 'invalid_character', '世界线包含未支持的字段');
        const id = line.id ?? 'story_' + randomUUID();
        requireValue(typeof id === 'string' && /^(?:legacy|story_[a-zA-Z0-9_-]{1,80})$/.test(id) && !seen.has(id), 'invalid_character', '世界线标识无效或重复');
        seen.add(id);
        requireValue(typeof line.title === 'string' && line.title.trim(), 'invalid_character', '请填写故事名称');
        requireValue(line.title.length <= STORY_TITLE_LIMIT, 'invalid_character', `故事名称最多 ${STORY_TITLE_LIMIT} 个字`);
        text(line.intro ?? '', '故事简介', STORY_INTRO_LIMIT);
        requireValue(typeof line.opening === 'string' && line.opening.trim(), 'invalid_character', '请填写开场白');
        text(line.opening, '开场白', 100000, true);
        if (line.presentation !== undefined) {
            requireValue(line.presentation && typeof line.presentation === 'object' && !Array.isArray(line.presentation), 'invalid_presentation', '故事展示模板无效');
            const source = (line.presentation as Record<string, unknown>).statusSource;
            if (source !== undefined) {
                fields(source, ['before', 'after', 'unified']);
                text(source.before, '前置状态栏', 100000);
                text(source.after, '后置状态栏', 100000);
                requireValue(typeof source.unified === 'boolean', 'invalid_character', '状态栏格式无效');
            }
        }
        try {
            return storyFromRoot(validateContent(kind, selectedContent(content, line as unknown as StoryLine), name, { preview }), id);
        }
        catch (error) {
            if (error instanceof BusinessError && error.code === 'character_card_too_large')
                error.message = `世界线${index + 1} ${error.message}`;
            throw error;
        }
    });
    return protagonistFields({ ...selectedContent(content, stories[0]), stories }) as WorkContent;
}
export function validateContent(kind: string, input: unknown, name = '', { preview = false }: { preview?: boolean } = {}): WorkContent {
    fields(input, [
        ...stringFields,
        'variables',
        'contextPolicy',
        'tags',
        'tag_ids',
        'category_ids',
        ...(kind === 'character' ? ['categories', 'presentation', ...CHARACTER_EXTRA_FIELDS] : []),
        'allowStories',
        'chapters',
        'castIds',
        'cast',
    ]);
    const content = input as WorkContent;
    if (kind === 'character' && content.stories !== undefined)
        return validateStoryLines(kind, content, name, preview);
    for (const k of stringFields)
        if (k in content)
            text(content[k], k, k === 'cover' ? 2000 : 100000);
    if ('cover' in content)
        requireValue(!content.cover ||
            content.cover.startsWith('/webapp2/artwork/') ||
            content.cover.startsWith('/artwork/') ||
            /^https:\/\//.test(content.cover), 'invalid_cover', '封面必须是授权素材或 HTTPS 图片。');
    for (const field of ['category_ids', 'tag_ids'] as const) if (field in content)
        requireValue(Array.isArray(content[field]) && content[field]!.length <= (field === 'category_ids' ? 6 : 20) && content[field]!.every(value => typeof value === 'string' && value.length > 0 && value.length <= 160 && !value.includes('\0')), 'invalid_taxonomy_reference', '作品词条引用无效。');
    if ('tags' in content)
        requireValue(Array.isArray(content.tags) &&
            content.tags.length <= 20 &&
            content.tags.every((x) => typeof x === 'string' && x.length <= 50), 'invalid_tags', '标签最多 20 项。');
    if ('categories' in content) {
        requireValue(Array.isArray(content.categories) &&
            content.categories.length <= 6 &&
            content.categories.every((category) => typeof category === 'string' &&
                category.trim().length >= 1 &&
                category.trim().length <= 30 &&
                !category.includes('\0')), 'invalid_categories', '分类最多 6 项，每项需为 1 到 30 字符的非空文本。');
        const categories = content.categories.map((category) => category.trim());
        requireValue(new Set(categories).size === categories.length, 'invalid_categories', '分类不能重复。');
        content.categories = categories;
    }
    if ('allowStories' in content)
        requireValue(typeof content.allowStories === 'boolean', 'invalid_field', 'allowStories must be boolean');
    if ('variables' in content)
        variableDefinitions({ content });
    if ('contextPolicy' in content)
        validateContextPolicy(content.contextPolicy);
    if ('castIds' in content)
        requireValue(kind === 'story' &&
            Array.isArray(content.castIds) &&
            content.castIds.length <= 30 &&
            content.castIds.every((x) => typeof x === 'string'), 'invalid_cast', '参演角色最多 30 个。');
    if ('chapters' in content) {
        requireValue(kind === 'story' &&
            Array.isArray(content.chapters) &&
            content.chapters.length <= 100, 'invalid_chapters', '章节最多 100 个。');
        for (const chapter of content.chapters) {
            fields(chapter, ['id', 'title', 'text', 'updatedAt']);
            text(chapter.title, 'title', 200, true);
            text(chapter.text, 'text', 100000);
        }
    }
    // Cast snapshots are constructed by the server. A caller cannot inject hidden dependencies.
    requireValue(!('cast' in content), 'invalid_cast', '参演快照由服务器从自己的角色生成。');
    validateAuthoringStyles({ kind, content });
    validateCardBudget({ kind, name, content });
    if (kind === 'character' && !preview)
        checkAuthoringBudget(content);
    return content;
}
async function resolveCast(c: WorkScope, account: WorkAccount, content: WorkContent) {
    const cast = [];
    for (const roleId of [...new Set(content.castIds || [])]) {
        const role = await owned(c, account, 'personal_works', roleId);
        requireValue(role.kind === 'character', 'invalid_cast', '参演内容必须是角色。');
        requireValue(role.content.allowStories !== false, 'cast_unavailable', '该角色未允许参演。');
        validateCardBudget(role);
        cast.push({ name: role.name, content: structuredClone(role.content) });
    }
    return cast;
}
const publicContent = (content: WorkContent): WorkContent => {
    const copy = structuredClone(content);
    delete copy.configurationId;
    delete copy.castIds;
    // An upstream image ID and its signed URL are private to its original owner.
    // Publication of uploaded images is enabled only through the asset reference service.
    if (copy.imageId) {
        if (!copy.imageId.startsWith('asset_'))
            delete copy.imageId;
        delete copy.cover;
    }
    if (copy.cover?.includes('?'))
        delete copy.cover;
    if (copy.cast)
        copy.cast = copy.cast.map((r) => ({
            name: r.name,
            content: publicContent(r.content),
        }));
    return copy;
};
export class WorksService {
    constructor(private readonly db: WorkScope, private readonly taxonomy?: TaxonomySnapshotReader) { }
    private async taxonomyWrite(kind: string, content: WorkContent, previous?: WorkContent) {
        if (!this.taxonomy) return content;
        if (!taxonomyContentChanged(content, previous)) return { ...content, ...(previous?.category_ids ? { category_ids: previous.category_ids } : {}), ...(previous?.tag_ids ? { tag_ids: previous.tag_ids } : {}) };
        return resolveTaxonomyWrite(await this.taxonomy(), kind, content, previous);
    }
    private async taxonomyRows<T extends { kind?: string; content: WorkContent }>(rows: T[]): Promise<T[]> {
        if (!this.taxonomy || !rows.some(row => hasTaxonomyContent(row.content))) return rows;
        const terms = await this.taxonomy();
        return rows.map(row => ({ ...row, content: projectTaxonomyContent(terms, row.kind ?? 'character', row.content) }));
    }
    private async taxonomyRead<T extends { kind?: string; content: WorkContent }>(row: T): Promise<T> {
        if (!this.taxonomy || !hasTaxonomyContent(row.content)) return row;
        return { ...row, content: projectTaxonomyContent(await this.taxonomy(), row.kind ?? 'character', row.content) };
    }
    async preview(account: WorkAccount, body: unknown, workId?: string) {
        fields(body, ['kind', 'name', 'content', 'values', 'text']);
        const work = workId ? await owned(this.db, account, 'personal_works', workId) : null;
        const kind = 'kind' in body ? body.kind : work?.kind;
        requireValue(kind === 'character' && (!work || work.kind === 'character'), 'invalid_kind', '展示预览仅适用于角色卡。');
        const name = text('name' in body ? body.name : work?.name, 'name', 100, true);
        const supplied = structuredClone('content' in body ? body.content : work?.content ?? {});
        fields(supplied, [...stringFields, ...CHARACTER_EXTRA_FIELDS, 'categories', 'presentation', 'variables', 'contextPolicy', 'tags', 'category_ids', 'tag_ids', 'allowStories', 'chapters', 'castIds', 'cast']);
        const presentation = supplied.presentation as WorkContent['presentation'];
        delete supplied.presentation;
        // Validate ordinary card fields normally, but return presentation errors
        // alongside the sanitized document so an editor can show useful feedback.
        const content = validateContent(kind, supplied, name, { preview: true });
        const values = body.values === undefined
            ? undefined
            : validateVariables({ kind, name, content }, body.values as object);
        const sample = text('text' in body ? body.text : content.opening ?? '', 'text', 12000);
        const previewAssets: Record<string, string> = {};
        for (const assetId of [...new Set([
                ...imageIds({ ...content, presentation }),
                ...(presentation?.version === 2 ? semanticAssetIds(sample) : []),
            ])].filter((assetId) => assetId.startsWith('asset_')).sort()) {
            // Preview has the same authoring permission as saving. Public viewing
            // alone does not grant the right to embed someone else's private asset.
            await this.db.assets.privateAccess(account, assetId);
            previewAssets[assetId] = (await this.db.assets.resolve(account, assetId)).url;
        }
        return {
            ...renderPresentation({ presentation, variables: content.variables, values: values as Record<string, unknown> | undefined, character: characterNameOf({ name, content }), text: sample, opening: true, assetUrls: previewAssets }),
            budget: { characters: authorUnits(content), limit: authorLimit },
        };
    }
    async list(account: WorkAccount, { limit, cursor }: {
        limit: number;
        cursor: string;
    }, kind: string | null, client = this.db) {
        if (kind)
            requireValue(['character', 'story'].includes(kind), 'invalid_kind', 'Unknown work type');
        const { rows } = await client.works.listPersonal([account.id, cursor, kind || null, limit + 1]);
        const projected = await this.taxonomyRows(rows);
        return page(projected, limit);
    }
    async create(c: WorkScope, account: WorkAccount, body: unknown) {
        fields(body, ['kind', 'name', 'content', 'client_id']);
        requireValue(typeof body.kind === 'string' && ['character', 'story'].includes(body.kind), 'invalid_kind', 'kind must be character or story');
        const name = text(body.name, 'name', 100, true);
        const content = await this.taxonomyWrite(body.kind, validateContent(body.kind, body.content || {}, name));
        await resolveCast(c, account, content);
        const { rows } = await c.works.createPersonal([
            id('work'),
            account.id,
            body.kind,
            name,
            JSON.stringify(content),
            body.client_id === undefined
                ? null
                : text(body.client_id, 'client_id', 100, true),
        ]);
        await c.assets.references(account, 'work', rows[0].id, content);
        return rows[0];
    }
    async update(c: WorkScope, account: WorkAccount, workId: string, body: unknown) {
        fields(body, ['name', 'content', 'revision']);
        const work = await owned(c, account, 'personal_works', workId, true);
        revision(body, work.revision);
        const name = 'name' in body ? text(body.name, 'name', 100, true) : work.name;
        const content = await this.taxonomyWrite(work.kind, validateContent(work.kind, 'content' in body ? body.content : work.content, name), work.content);
        await resolveCast(c, account, content);
        await c.assets.references(account, 'work', workId, content);
        return (await c.works.updatePersonal([workId, account.id, name, JSON.stringify(content)])).rows[0];
    }
    async remove(c: WorkScope, account: WorkAccount, workId: string, body: unknown) {
        fields(body, ['revision', 'draft_retention']);
        if (body.draft_retention !== undefined)
            requireValue(typeof body.draft_retention === 'boolean', 'invalid_field', 'draft_retention must be boolean');
        const work = await owned(c, account, 'personal_works', workId, true);
        revision(body, work.revision);
        if (body.draft_retention) {
            // mutation() holds the same account transaction lock as publication and
            // editing. Never trust the browser's earlier review/status snapshot.
            // Lock publications before inspecting reviews, matching moderation order.
            await c.works.lockSourcePublicationIds([account.id, workId]);
            const drafts = (await c.works.retentionCandidates([account.id])).rows;
            const preferences = (await c.works.accountPreferences([account.id])).rows[0]?.preferences;
            const savedDrafts = preferences?.library?.drafts || {};
            const modified = (row: DraftRow) => {
                const draft = savedDrafts['role:' + (row.client_ref || row.id)] as Draft | undefined;
                return draft ? Date.parse(draft.updatedAt as string) || 0 : new Date(row.updated_at).getTime();
            };
            // Completed private works are not temporary drafts, including legacy saves.
            const candidates: {
                id: string | null;
                key: string;
                time: number;
            }[] = drafts.filter(row => {
                const key = row.client_ref || row.id;
                return savedDrafts['localWork:' + key] !== true &&
                    !(savedDrafts['publicationVisibility:' + key] === 'private' && !savedDrafts['role:' + key]);
            }).map(row => ({ id: row.id, key: row.client_ref || row.id, time: modified(row) }));
            const allWorks = (await c.works.personalOrigins([account.id])).rows;
            const copiedIds = new Set(allWorks.filter(row => row.source_publication_id)
                .flatMap(row => [row.id, row.client_ref].filter(Boolean)));
            const candidateKeys = new Set(candidates.map(row => row.key));
            for (const [key, value] of Object.entries(savedDrafts)) {
                const draft = value as Draft | undefined;
                if (!key.startsWith('role:') || !draft || typeof draft !== 'object' ||
                    typeof draft.id !== 'string' || key !== 'role:' + draft.id || draft.sourcePublicationId ||
                    candidateKeys.has(draft.id) || copiedIds.has(draft.id))
                    continue;
                // Editing drafts of completed/reviewed works consume a draft slot,
                // but can never authorize deletion of the underlying formal work.
                candidates.push({ id: null, key: draft.id, time: Date.parse(draft.updatedAt as string) || 0 });
            }
            candidates.sort((a, b) => b.time - a.time || a.key.localeCompare(b.key));
            requireValue(candidates.slice(5).some(row => row.id === workId), 'draft_retention_skipped', '作品状态或排序已变化，已保留此作品，请刷新后重试。', 'conflict');
        }
        const refs = await c.works.castReferences([account.id, workId]);
        if (refs.rows.length)
            throw new BusinessError('conflict', 'work_in_use', '该角色仍被自己的剧本引用，请先从剧本移除。');
        // Publication -> review lock order matches moderation. Copies and sessions
        // keep their snapshots; only this author's public versions are withdrawn.
        const publications = (await c.works.lockSourcePublications([account.id, workId])).rows;
        for (const publication of publications) {
            if (c.product) {
                await this.publicationUpdate(c, account, publication.id, { revision: publication.revision, visibility: 'private' });
                await c.works.deleteLikeNotifications([publication.id]);
            }
            else
                await c.works.withdrawPublication([publication.id]);
        }
        await c.works.deleteWorkReferences([account.id, workId]);
        await c.works.deletePersonal([
            workId,
            account.id,
        ]);
        return { id: workId, deleted: true };
    }
    async snapshot(c: WorkScope, account: WorkAccount, workId: unknown) {
        const work = await owned(c, account, 'personal_works', workId);
        return validateCardBudget({
            kind: work.kind,
            name: work.name,
            content: {
                ...work.content,
                cast: await resolveCast(c, account, work.content),
            },
        });
    }
    async publish(c: WorkScope, account: WorkAccount, body: unknown) {
        fields(body, ['work_id', 'visibility']);
        requireValue(typeof body.visibility === 'string' && ['private', 'unlisted', 'public'].includes(body.visibility), 'invalid_visibility', 'visibility must be private, unlisted or public');
        const authorName = body.visibility === 'private' ? null
            : await this.publicationAuthorName(c, account, body.work_id);
        const snapshot = await this.snapshot(c, account, body.work_id);
        validateAuthoringStyles(snapshot);
        const pubId = id('pub');
        await c.assets.references(account, 'publication', pubId, snapshot.content, { publication: true });
        const publication = (await c.works.createPublication([
            pubId,
            account.id,
            body.work_id,
            snapshot.kind,
            snapshot.name,
            JSON.stringify(publicContent(snapshot.content)),
            c.product ? 'private' : body.visibility,
            authorName,
        ])).rows[0];
        if (c.product && body.visibility !== 'private') {
            const source = await owned(c, account, 'personal_works', body.work_id);
            return c.product.submitPublication(account, {
                publication_id: pubId, work_id: body.work_id, snapshot,
                source_revision: source.revision, requested_visibility: body.visibility,
            });
        }
        return publication;
    }
    async publicationAuthorName(c: WorkScope, account: WorkAccount, workId: unknown) {
        // Read the current profile under a lock: cached authentication data may
        // predate a rename. Serialize same-source publications to keep one pen name.
        const owner = (await c.works.lockAuthorProfile([account.id])).rows[0];
        if (!owner?.freeze_publication_author)
            return null;
        const work = await owned(c, account, 'personal_works', workId, true);
        if (work.author_name !== null)
            return work.author_name;
        const name = owner.display?.name?.trim();
        requireValue(name, 'author_name_required', '请先在个人资料中填写本次发布使用的作者昵称。');
        await c.works.freezeWorkAuthor([workId, name]);
        return name;
    }
    async publicationUpdate(c: WorkScope, account: WorkAccount, pubId: string, body: unknown) {
        fields(body, ['revision', 'visibility', 'refresh_content']);
        const pub = await owned(c, account, 'shared_works', pubId, true);
        revision(body, pub.revision);
        const visibility = body.visibility || pub.visibility;
        requireValue(typeof visibility === 'string' && ['private', 'unlisted', 'public'].includes(visibility), 'invalid_visibility', 'Invalid visibility');
        if ('refresh_content' in body)
            requireValue(typeof body.refresh_content === 'boolean', 'invalid_field', 'refresh_content must be boolean');
        if (visibility !== 'private' && pub.author_name === null) {
            pub.author_name = await this.publicationAuthorName(c, account, pub.source_work_id);
            if (pub.author_name !== null)
                await c.works.freezePublicationAuthor([pubId, pub.author_name]);
        }
        if (c.product) {
            if (visibility === 'private') {
                const pending = (await c.works.cancelPendingReviews([pubId])).rows;
                for (const review of pending)
                    await c.works.deletePublicationReferences([account.id, review.id]);
                return (await c.works.withdrawAndReturn([pubId])).rows[0];
            }
            const source = await owned(c, account, 'personal_works', pub.source_work_id);
            const snapshot = body.refresh_content ? await this.snapshot(c, account, pub.source_work_id)
                : { kind: pub.kind, name: pub.name, content: pub.content };
            validateAuthoringStyles(snapshot);
            return c.product.submitPublication(account, {
                publication_id: pubId, work_id: pub.source_work_id, snapshot,
                source_revision: source.revision, requested_visibility: visibility,
            });
        }
        let content = pub.content, name = pub.name;
        if (body.refresh_content) {
            const snapshot = await this.snapshot(c, account, pub.source_work_id);
            await c.assets.references(account, 'publication', pubId, snapshot.content, { publication: true });
            content = publicContent(snapshot.content);
            name = snapshot.name;
        }
        // Existing oversized publications may still be withdrawn, but cannot be
        // newly exposed or refreshed until their source card has been repaired.
        if (visibility !== 'private' || body.refresh_content) {
            validateAuthoringStyles({ kind: pub.kind, content });
            validateCardBudget({ kind: pub.kind, name, content });
        }
        return (await c.works.updatePublication([pubId, account.id, visibility, JSON.stringify(content), name])).rows[0];
    }
    async discovery(account: WorkAccount, { limit, cursor }: {
        limit: number;
        cursor: string;
    }, query = '', client = this.db) {
        text(query, 'q', 100);
        if (client.product) {
            const safety = await client.product.enforce(account, {});
            const { rows } = await client.works.discoverModerated([cursor, query, limit + 1, safety.youth_enabled, account.id]);
            const projected = await this.taxonomyRows(rows);
            return page(projected, limit);
        }
        const { rows } = await client.works.discoverPublic([cursor, query, limit + 1]);
        const projected = await this.taxonomyRows(rows);
        return page(projected, limit);
    }
    async publicGet(c: WorkScope, account: WorkAccount, pubId: string, lock = false, safety?: Safety) {
        if (c.product) {
            const row = await c.product.publication(account, pubId, { safety });
            if (lock)
                await c.works.lockPublication([pubId]);
            const checked = await c.product.enforce(account, { kind: row.kind === 'story' ? 'story' : 'read', work: row, safety: lock ? undefined : safety });
            requireValue(!checked.youth_enabled || row.age_rating === 'general', 'youth_restricted', '该作品尚未通过适龄审核。', 'forbidden');
            const { account_id, ...publication } = row;
            return this.taxonomyRead({ ...publication, author_id: account_id });
        }
        const { rows } = await c.works.findVisiblePublication([pubId, account.id], lock);
        if (!rows.length)
            throw new BusinessError('missing', 'not_found', '公开作品不存在或已撤回。');
        const { account_id, ...pub } = rows[0];
        return this.taxonomyRead(pub);
    }
    async copy(c: WorkScope, account: WorkAccount, pubId: string, body: unknown) {
        fields(body, []);
        const pub = await this.publicGet(c, account, pubId, true);
        try {
            validateCardBudget(pub);
        }
        catch (error) {
            if (!(error && typeof error === 'object' && 'code' in error) || error.code !== 'invalid_presentation')
                throw error;
            // The original diagnostics remain available to the owner via preview.
            // Readers cannot repair another author's template.
            throw new BusinessError('conflict', 'work_unavailable', '这个角色暂时无法对话。');
        }
        // A publication can share images with another publication in a different
        // template/cast order. Lock their complete set consistently before granting
        // references so concurrent copies by different accounts cannot deadlock.
        const assetIds = imageIds(pub.content).filter((assetId) => assetId.startsWith('asset_')).sort();
        if (assetIds.length) {
            const locked = await c.works.lockReadyAssets([assetIds]);
            requireValue(locked.rows.length === assetIds.length, 'asset_not_found', '图片不存在或正在清理。', 'missing');
        }
        const content = structuredClone(pub.content), castIds = [];
        for (const role of content.cast || []) {
            const roleId = id('work');
            for (const assetId of imageIds(role.content))
                await c.assets.grant(account, assetId, 'work', roleId);
            await c.works.insertCastCopy([
                roleId,
                account.id,
                'character',
                role.name,
                JSON.stringify(role.content),
                pubId,
            ]);
            castIds.push(roleId);
        }
        delete content.cast;
        if (pub.kind === 'story')
            content.castIds = castIds;
        const workId = id('work');
        for (const assetId of imageIds(content))
            await c.assets.grant(account, assetId, 'work', workId);
        return (await c.works.insertWorkCopy([
            workId,
            account.id,
            pub.kind,
            pub.name,
            JSON.stringify(content),
            pubId,
        ])).rows[0];
    }
}
