import type { Principal } from '../ports/bootstrap.js';
import type { BenchmarkReportRepository, SyncRepository } from '../ports/inspection.js';
import { ManagementFailure } from './errors.js';
const reportFields = ['started_at', 'users', 'requests', 'successful', 'elapsed_seconds', 'max_busy_slots',
    'total_latency_seconds', 'ttft_seconds', 'second_turn_correct', 'second_turn_count', 'slot_task_counts'] as const;
export class InspectionService {
    constructor(private readonly sync: SyncRepository, private readonly report?: BenchmarkReportRepository) { }
    async readSync(actor: Principal, jobId?: string) {
        const job = await this.sync.latest(jobId || undefined, actor.role === 'superadmin' ? undefined : actor.id);
        if (jobId && !job)
            throw new ManagementFailure('not_found', '同步任务不存在。');
        return { job: job ?? null };
    }
    async readBenchmark(actor: Principal) {
        if (actor.role !== 'superadmin')
            throw new ManagementFailure('forbidden', '只有超级管理员可查看全局压测记录。');
        if (!this.report) throw new ManagementFailure('unavailable', '尚未配置本地压测报告。');
        let data: unknown;
        try {
            data = await this.report.read();
        }
        catch (error) {
            if (error instanceof SyntaxError)
                throw new ManagementFailure('invalid', '请求格式不正确。');
            throw error;
        }
        if (data === undefined)
            return { available: false };
        // Python .get on a non-object raises AttributeError (generic 500), not ValueError.
        if (data === null || typeof data !== 'object' || Array.isArray(data))
            throw new Error('Invalid benchmark report shape');
        const values = data as Record<string, unknown>;
        return { available: true, ...Object.fromEntries(reportFields.map(field => [field, values[field] ?? null])),
            ...(values.source === 'SIMULATED' ? { source_scope: { source: 'SIMULATED', note: '生成的压测报告样例，不代表实测性能。' } } : {}) };
    }
}
