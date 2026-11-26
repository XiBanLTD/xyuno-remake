import { requireValue } from '../rules.js';
import { ingestBatchLimit } from '../../shared/ingest.js';
import type { IngestSettingsStore } from '../ports/ingest-settings.js';
type Actor = { id: string; role: string };
/** Data-access settings: operators change them in Business, the Client worker reads them. */
export class IngestSettingsService {
    constructor(private readonly store: IngestSettingsStore) {}
    async read(actor: Actor) {
        superadmin(actor);
        return this.store.read();
    }
    async change(actor: Actor, body: Record<string, unknown>) {
        superadmin(actor);
        const minutes = body.stats_interval_minutes, revision = body.revision;
        requireValue(Object.keys(body).every(key => key === 'stats_interval_minutes' || key === 'revision'), 'invalid_field', '请求包含未知字段。');
        requireValue(typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440,
            'invalid_interval', '同步间隔须为 1 至 1440 分钟的整数。');
        requireValue(typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0, 'revision_required', '缺少设置版本。');
        const saved = await this.store.change(minutes, revision, actor.id);
        requireValue(saved, 'revision_conflict', '数据接入设置已变更，请重新读取。', 'conflict');
        return saved;
    }
    /** What the Client worker polls; no operator identity is exposed. */
    async forClient() {
        const { revision, stats_interval_minutes } = await this.store.read();
        return { revision, stats_interval_minutes, batch_items: ingestBatchLimit };
    }
}
function superadmin(actor: Actor) {
    requireValue(actor.role === 'superadmin', 'permission_denied', '只有超级管理员可以管理数据接入设置。', 'forbidden');
}
