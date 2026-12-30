import { createHash, randomUUID } from 'node:crypto';
import { fields, requireValue, text } from '../rules.js';
import type { MediaAccount, MediaJobRow, MediaJobView, MediaJobsRepository, MediaPhase, MediaServices, VisualProvider } from '../ports/media-jobs.js';
/**
 * Images made inside a conversation (batch 6, C7). The player asks, a worker makes the image, and the image is not shown to anyone until
 * generation review approves it: it is staged privately, sent to review, and the job reports it only when its review says approved.
 *
 * What is not here, and why:
 * - Video (`video.fromText`, `video.fromImages`, `video.fromVideo`): generation review can show a reviewer images and audio, not video, so a
 *   video could be made but never lawfully shown. The three operations are refused with `video_unavailable` rather than made and held.
 * - A charge: the ledger accepts only the operations it lists (turn, replace, candidate, rewrite, summary, short, long, regenerate), and
 *   adding one means redefining ledger functions, which this batch does not do. An image is limited instead: three unfinished at a time
 *   per account, and none at all unless the model snapshot names an image model (`purposes`), which is Platform's decision to make.
 */
export const MEDIA_PROMPT_LIMIT = 2000;
export const MEDIA_ACTIVE_LIMIT = 3;
const KEY = /^[a-zA-Z0-9_.:-]{8,140}$/;
const ASSET = /^asset_[a-f0-9-]{36}$/i;
const REFERENCES: Record<string, [number, number]> = { 'image.generate': [0, 0], 'image.edit': [1, 3] };
const VIDEO = ['video.fromText', 'video.fromImages', 'video.fromVideo'];
const LEASE_SECONDS = 120;
const CONCURRENCY = 4;
const GENERATE_TIMEOUT_MS = 90_000;
const READ_TIMEOUT_MS = 60_000;
const GIVE_UP_MS = 24 * 3600_000;
const UNKNOWN = '云端受理结果未确认，已停止自动提交以免重复生成。';
export interface MediaUnit {
    repository: MediaJobsRepository;
    transaction<T>(run: (repository: MediaJobsRepository) => Promise<T>): Promise<T>;
}
const code = (error: unknown, fallback: string) => {
    const value = (error as { code?: unknown } | null)?.code;
    return typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_.-]{0,95}$/.test(value) ? value : fallback;
};
export class MediaJobs {
    readonly owner = randomUUID();
    private timer: ReturnType<typeof setInterval> | null = null;
    private scanning: Promise<void> | null = null;
    private readonly active = new Set<Promise<void>>();
    constructor(private readonly unit: MediaUnit, private readonly services: MediaServices, private readonly provider?: VisualProvider) { }
    async create(account: MediaAccount, conversationId: string, body: unknown, key: unknown) {
        requireValue(account.grants.includes('chat:text'), 'permission_denied', '当前令牌没有模型调用权限。', 'forbidden');
        requireValue(typeof key === 'string' && KEY.test(key), 'idempotency_key_required', '生成图片需要 Idempotency-Key。');
        fields(body, ['operation', 'prompt', 'asset_ids']);
        const operation = body.operation;
        requireValue(!VIDEO.includes(operation as string), 'video_unavailable', '视频生成暂未开放：生成结果必须先送审，而送审目前只能审核图片和音频。', 'conflict');
        requireValue(typeof operation === 'string' && Object.hasOwn(REFERENCES, operation), 'unsupported_operation', '请选择有效的生成方式。');
        const prompt = text(body.prompt, 'prompt', MEDIA_PROMPT_LIMIT, true).trim();
        const ids = body.asset_ids ?? [];
        const [min, max] = REFERENCES[operation as string];
        requireValue(Array.isArray(ids) && ids.length >= min && ids.length <= max && ids.every(id => typeof id === 'string' && ASSET.test(id)) && new Set(ids).size === ids.length,
            'invalid_reference', '请检查参考图片的数量。');
        requireValue(this.provider, 'media_generation_unavailable', '图片生成服务暂不可用。', 'unavailable');
        const references = ids as string[];
        const fingerprint = createHash('sha256').update(JSON.stringify([conversationId, operation, prompt, references])).digest('hex');
        const same = async (row: MediaJobRow) => {
            requireValue(row.fingerprint === fingerprint && row.conversation_id === conversationId, 'idempotency_conflict', '同一请求 ID 已用于不同内容。', 'conflict');
            return this.view(account, conversationId, row.id);
        };
        const prior = await this.unit.repository.findByKey(account.id, key as string);
        if (prior) return same(prior);
        const conversation = await this.unit.repository.lockConversation(account.id, conversationId);
        requireValue(conversation, 'not_found', '会话不存在或无权访问。', 'missing');
        const model = await this.services.model(account, conversation.configuration_id);
        requireValue(model, 'purpose_unavailable', '当前没有可用于生成图片的模型。', 'conflict');
        // A reference is the player's own image; asking for its address proves they may read it.
        for (const id of references) await this.services.reference(account, id);
        const inserted = await this.unit.transaction(async repository => {
            requireValue(await repository.lockConversation(account.id, conversationId), 'not_found', '会话不存在或无权访问。', 'missing');
            const again = await repository.findByKey(account.id, key as string);
            if (again) return { row: again, created: false };
            requireValue(await repository.countActive(account.id) < MEDIA_ACTIVE_LIMIT, 'media_busy', '还有图片在生成，请等它们完成后再试。', 'rate_limited');
            const row = await repository.insert({ id: 'media_' + randomUUID(), account_id: account.id, conversation_id: conversationId, request_key: key as string, fingerprint,
                operation: operation as MediaJobRow['operation'], prompt, reference_ids: references, model, configuration_id: conversation.configuration_id, credential: this.services.seal(account.credential) });
            return { row, created: true };
        });
        const row = inserted.row ?? await this.unit.repository.findByKey(account.id, key as string);
        requireValue(row, 'media_unavailable', '生成任务登记失败，请稍后重试。', 'unavailable');
        if (!inserted.created) return same(row);
        this.wake();
        return this.view(account, conversationId, row.id);
    }
    async get(account: MediaAccount, conversationId: string, id: string) {
        return this.view(account, conversationId, id);
    }
    async list(account: MediaAccount, conversationId: string) {
        const rows = await this.unit.repository.list(account.id, conversationId, 100);
        return { items: await Promise.all(rows.map(row => this.present(row))) };
    }
    private async view(account: MediaAccount, conversationId: string, id: string) {
        const row = await this.unit.repository.view(account.id, conversationId, id);
        requireValue(row, 'not_found', '生成任务不存在。', 'missing');
        return this.present(row);
    }
    /** What the player may see. The image's address appears only when its review is approved; nothing about a result is shown before that. */
    private async present(row: MediaJobView) {
        const review = row.phase === 'in_review' ? row.review_status : null;
        const status = row.phase === 'queued' ? 'queued'
            : ['generating', 'saving', 'submitting'].includes(row.phase) ? 'running'
            : row.phase === 'in_review' ? (review === 'approved' ? 'succeeded' : review === 'rejected' ? 'rejected' : review === 'cancelled' ? 'cancelled' : 'in_review')
            : row.phase;
        const failure = status === 'rejected' ? { code: 'review_rejected', message: '生成结果未通过审核，不予展示。' }
            : row.error_code ? { code: row.error_code, message: row.error_message } : undefined;
        return {
            id: row.id, conversation_id: row.conversation_id, operation: row.operation, prompt: row.prompt, status, created_at: row.created_at,
            ...(status === 'succeeded' && row.approved_key ? { image: { id: row.asset_id, url: await this.services.sign(row.approved_key) } } : {}),
            ...(failure ? { error: failure } : {}),
        };
    }
    start() {
        if (this.timer || !this.provider) return;
        this.timer = setInterval(() => this.wake(), 3000);
        this.timer.unref();
        this.wake();
    }
    wake() {
        if (!this.timer || this.scanning || this.active.size >= CONCURRENCY) return;
        // A missed scan is retried by the next tick; a claim that is never finished expires and is picked up again.
        this.scanning = this.scan().catch(() => { }).finally(() => { this.scanning = null; });
    }
    private async scan() {
        const rows = await this.unit.repository.claim(this.owner, CONCURRENCY - this.active.size, LEASE_SECONDS);
        for (const row of rows) {
            const work = this.process(row).catch(() => { }).finally(() => { this.active.delete(work); this.wake(); });
            this.active.add(work);
        }
    }
    async stop() {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        await this.scanning;
        await Promise.allSettled(this.active);
    }
    /** Runs one claimed job as far as it will go. Every step is recorded before the next begins, so a restart resumes from the record. */
    async process(row: MediaJobRow) {
        const repository = this.unit.repository;
        const provider = this.provider!;
        const finish = (phase: 'failed' | 'unknown', error_code: string, error_message: string) => repository.move(row.id, this.owner, phase, { error_code, error_message });
        // A worker that died while the provider was being asked may have spent the call; it is never made again.
        if (row.phase === 'generating') return void await finish('unknown', 'submission_unknown', UNKNOWN);
        const aged = () => Date.now() - Date.parse(row.created_at) > GIVE_UP_MS;
        // A step that failed for a reason that may pass (storage, the review peer) is tried again later, for a day.
        const permanent = (error: unknown) => {
            const failure = error as { kind?: string; status?: number } | null;
            return /^(invalid_|unsupported_)/.test(code(error, '')) || failure?.kind === 'invalid' || (typeof failure?.status === 'number' && failure.status >= 400 && failure.status < 500 && ![408, 409, 429].includes(failure.status));
        };
        const later = async (at: MediaPhase, error: unknown, fallback: string) => aged() || permanent(error)
            ? finish('failed', code(error, fallback), '生成结果未能保存（' + code(error, fallback) + '）。')
            : repository.move(row.id, this.owner, at, { delaySeconds: 30 });
        let account: MediaAccount;
        try {
            account = await this.services.authenticate(row.credential ?? '');
            requireValue(account.id === row.account_id && account.grants.includes('chat:text'), 'permission_denied', '任务授权已失效。', 'forbidden');
        } catch { return void await finish('failed', 'permission_denied', '任务授权已失效。'); }
        let phase = row.phase;
        let url = row.result_url, asset = row.asset_id;
        if (phase === 'queued') {
            const signal = AbortSignal.timeout(GENERATE_TIMEOUT_MS);
            let references: string[];
            try {
                await this.services.checkPrompt(account, row.model, row.prompt, { requestId: 'media:' + row.id, configuration: row.configuration_id, signal, conversationId: row.conversation_id });
                references = await Promise.all(row.reference_ids.map(id => this.services.reference(account, id)));
            } catch (error) {
                return void await finish('failed', code(error, 'content_rejected'), (error as Error).message || '内容安全检查未通过。');
            }
            if (!await repository.begin(row.id, this.owner)) return;
            try {
                url = (await provider.generate({ operation: row.operation, model: row.model, prompt: row.prompt, references, requestId: row.id, signal })).url;
                requireValue(typeof url === 'string' && url.length > 0, 'invalid_provider_response', '图片服务未返回成品。', 'upstream');
            } catch (error) {
                // Only a provider that says the request was not accepted lets the job fail cleanly; anything else may have been paid for.
                const outcome = (error as { details?: { outcome?: string } })?.details?.outcome;
                return void (outcome === 'not_sent' || outcome === 'confirmed'
                    ? await finish('failed', code(error, 'media_generation_failed'), '生成请求失败（' + code(error, 'media_generation_failed') + '）。')
                    : await finish('unknown', code(error, 'submission_unknown'), UNKNOWN));
            }
            if (!await repository.move(row.id, this.owner, 'saving', { result_url: url, keep: true, leaseSeconds: LEASE_SECONDS })) return;
            phase = 'saving';
        }
        if (phase === 'saving') {
            try {
                const bytes = await provider.download(url!, AbortSignal.timeout(READ_TIMEOUT_MS));
                asset = (await this.services.stage(account, 'media_' + row.id, bytes)).id;
            } catch (error) { return void await later('saving', error, 'media_result_unavailable'); }
            if (!await repository.move(row.id, this.owner, 'submitting', { asset_id: asset!, keep: true, leaseSeconds: LEASE_SECONDS })) return;
            phase = 'submitting';
        }
        if (phase === 'submitting') {
            let review: { id: string };
            try {
                review = await this.services.submitForReview(account, { source: 'media:' + row.id, prompt: row.prompt, references: row.reference_ids, asset: asset! });
            } catch (error) { return void await later('submitting', error, 'review_unavailable'); }
            await repository.move(row.id, this.owner, 'in_review', { review_id: review.id });
        }
    }
}
