import { BusinessError } from '../errors.js';
// An invalid report is the caller's mistake (400). A corrupted stored template is a server-side fault although the request is
// valid, so it is a 500 with its own wording (Q5). Any other failure (for example the repository throwing) is rethrown
// unchanged so the HTTP boundary maps it as before.
export async function moderationReportErrors<T>(run: () => Promise<T>): Promise<T> {
    try { return await run(); }
    catch (error) {
        if (error instanceof Error && error.message === 'invalid_moderation_report')
            throw new BusinessError(400, error.message, '检测报告无效。');
        if (error instanceof Error && error.message === 'invalid_rules')
            throw new BusinessError(500, error.message, '检测规则模板配置无效，请联系管理员处理。');
        throw error;
    }
}
