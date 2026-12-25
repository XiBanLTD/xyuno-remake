import { BusinessError } from '../errors.js';
// Invalid reports and invalid stored templates become 400; any other failure (for example the
// repository throwing) is rethrown unchanged so the HTTP boundary maps it as before.
export async function moderationReportErrors<T>(run: () => Promise<T>): Promise<T> {
    try { return await run(); }
    catch (error) {
        if (error instanceof Error && ['invalid_moderation_report', 'invalid_rules'].includes(error.message))
            throw new BusinessError(400, error.message, '检测报告无效。');
        throw error;
    }
}
