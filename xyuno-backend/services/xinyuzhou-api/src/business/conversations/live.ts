import { requireValue } from '../rules.js';
import type { LiveAccount, LiveJobs, LiveSubmission, LiveUnit } from '../ports/conversations-live.js';
export class ConversationLiveService {
    constructor(private readonly unit: LiveUnit, private readonly jobs: LiveJobs) { }
    async authorize(current: LiveAccount, previousId: string | undefined) {
        requireValue(previousId === undefined || current.id === previousId, 'permission_denied', '账号已变更。', 'forbidden');
        requireValue(current.grants.includes('history:read'), 'permission_denied', '没有任务读取权限。', 'forbidden');
        await this.unit.product?.enforce(current);
    }
    subscription(requestId: unknown, after: unknown): {
        requestId: string;
        after: number;
    } {
        requireValue(typeof requestId === 'string' && /^[a-zA-Z0-9_.:-]{8,160}$/.test(requestId), 'invalid_request_id', '请求标识无效。');
        requireValue(typeof after === 'number' && Number.isSafeInteger(after) && after >= 0, 'invalid_cursor', '事件游标无效。');
        return { requestId, after };
    }
    watch(accountId: string, requestId: string, wake: () => void) { return this.jobs.watch(accountId, requestId, wake); }
    async submit(account: LiveAccount, message: LiveSubmission, input: unknown) {
        if (this.unit.product) {
            const row = await this.unit.repository.conversationWork(message.conversation_id, account.id);
            requireValue(row, 'not_found', '会话不存在。', 'missing');
            await this.unit.product.enforce(account, { kind: row.kind === 'story' ? 'story' : 'chat', work: row.work_snapshot });
        }
        return this.jobs.enqueue(account, message.conversation_id, 'turn', { expected_revision: message.expected_revision, input, audio: !!message.audio }, message.request_id);
    }
    async startAudio(account: LiveAccount, id: unknown) {
        requireValue(account.grants.includes('chat:voice'), 'permission_denied', '没有语音权限。', 'forbidden');
        requireValue(await this.unit.repository.conversationExists(id, account.id), 'not_found', '会话不存在。', 'missing');
    }
    async cancel(account: LiveAccount, requestId: unknown) {
        const row = await this.unit.repository.requestTask(account.id, requestId);
        requireValue(row, 'not_found', '请求不存在。', 'missing');
        return this.jobs.cancel(account, row.id, 'ws-cancel:' + requestId);
    }
    async read(account: LiveAccount, requestId: string, after: number) {
        const result = await this.unit.transaction(async (scope) => {
            await scope.product?.enforce(account);
            const job = await scope.repository.subscribedTask(account.id, requestId);
            const events = job ? await scope.repository.events(job.id, after) : [];
            return { job, events };
        });
        if (result.job && this.jobs.get) {
            // Managed transports return the checked final task, never legacy event bytes.
            return {job:await this.jobs.get(account,result.job.id),events:[]};
        }
        return result;
    }
}
