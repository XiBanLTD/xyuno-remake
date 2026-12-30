import { requireValue } from '../rules.js';
import type { CreatorCenterRepository } from '../ports/creator-center.js';
import { validDay } from './settlement.js';
const dayMs = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export interface CenterQuery { range?: string; page?: string }
/** The analysis range: `days` for the last 7 or 30 days, or `from` and `to` (at most 366 days); never both. A key that is present counts, even empty. */
export interface AnalysisQuery { days?: string; from?: string; to?: string }
/** A creator's own center and work analysis (batch 5, F2). Everything is read for the account that asks; nothing names a reader. */
export class CreatorCenter {
    constructor(private readonly repository: CreatorCenterRepository) { }
    async center(account: string, query: CenterQuery) {
        requireValue(await this.repository.approved(account), 'permission_denied', '仅已通过审核的创作者可查看创作者中心。', 'forbidden');
        const range = query.range ?? 'today';
        requireValue(range === 'today' || range === '30d' || range === 'year', 'invalid_range', '统计时间无效。');
        const page = Math.max(1, Math.min(100_000, parseInt(query.page ?? '', 10) || 1));
        const { today, start } = await this.repository.range(range);
        const summary = await this.repository.summary(account, today, start);
        const entries = await this.repository.entries(account, 11, (page - 1) * 10);
        return { ...summary, today, start, page, more: entries.length > 10, entries: entries.slice(0, 10) };
    }
    /** Only the creator's own approved, visible work: anyone else's, a private one and one that is not there look the same (404). */
    async analysis(account: string, publication: string, query: AnalysisQuery) {
        const work = await this.repository.work(publication, account);
        requireValue(work, 'not_found', '作品不存在或无权查看。', 'missing');
        const custom = query.from !== undefined || query.to !== undefined, days = query.days ?? '7';
        const end = custom ? query.to : work.today;
        requireValue(['7', '30'].includes(days) && (!custom || query.days === undefined), 'invalid_range', '请选择统计周期。');
        const start = custom ? query.from : iso(Date.parse(end!) - (Number(days) - 1) * dayMs);
        requireValue(validDay(start) && validDay(end) && start <= end && end <= work.today && Date.parse(end) - Date.parse(start) < 366 * dayMs, 'invalid_range', '请选择截至今天、最多 366 天的日期范围。');
        return { ...work, ...await this.repository.stats(publication, account, start, end), start, end };
    }
}
