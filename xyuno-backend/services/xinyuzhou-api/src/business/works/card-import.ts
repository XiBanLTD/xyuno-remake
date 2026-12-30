import { CardImportError, importCard, readCardSource, type CardImportReport } from '@xinyuzhou/contracts/card-import';
import { BusinessError, fields, requireValue, text } from '../rules.js';
import { validateContent } from './service.js';
import type { WorkContent } from '../ports/works.js';

/** 角色卡导入：解析上传的 JSON、PNG、XML，得到作品草稿与报告。保存仍走 `createWork`，与手动创建同一套校验。 */
export interface CardImport {
    work: { kind: 'character'; name: string; content: WorkContent };
    report: CardImportReport;
}
// base64 的长度上限对应 10 MiB 的文件（CARD_FILE_LIMIT）。
const MAX_BASE64 = Math.ceil(10 * 1024 * 1024 / 3) * 4;
export function prepareCardImport(body: unknown): { dryRun: boolean; card: CardImport } {
    fields(body, ['name', 'data', 'dry_run', 'tier']);
    text(body.name, 'name', 255, true);
    requireValue(body.dry_run === undefined || typeof body.dry_run === 'boolean', 'invalid_field', 'dry_run 必须是布尔值。');
    requireValue(body.tier === undefined || body.tier === 'standard' || body.tier === 'extended', 'invalid_field', 'tier 只能是 standard 或 extended。');
    requireValue(typeof body.data === 'string' && body.data.length > 0, 'invalid_field', '请提交卡片文件内容。');
    const encoded = body.data as string;
    requireValue(encoded.length <= MAX_BASE64, 'card_too_large', 'PNG / XML 文件上限为 10 MiB。', 'payload_too_large');
    const bytes = Buffer.from(encoded, 'base64');
    requireValue(bytes.toString('base64') === encoded, 'invalid_field', '文件内容必须是标准 base64。');
    try {
        const parsed = importCard(readCardSource(bytes), { tier: (body.tier as 'standard' | 'extended' | undefined) ?? 'standard' });
        return { dryRun: body.dry_run === true, card: { work: { ...parsed.work, content: parsed.work.content as WorkContent }, report: parsed.report } };
    }
    catch (error) {
        if (error instanceof CardImportError) throw new BusinessError(error.kind, error.code, error.message);
        throw error;
    }
}
/** 试运行：只解析，不保存。附带按创建规则校验的结果，让玩家在保存前看到超限或不合规的原因。 */
export function previewCardImport(body: unknown) {
    const { card } = prepareCardImport(body);
    let validation: { valid: true } | { valid: false; code: string; message: string } = { valid: true };
    try {
        validateContent('character', card.work.content, card.work.name);
    }
    catch (error) {
        if (!(error instanceof BusinessError)) throw error;
        validation = { valid: false, code: error.code, message: error.message };
    }
    return { work: card.work, report: { ...card.report, validation }, needsPlacement: false };
}
