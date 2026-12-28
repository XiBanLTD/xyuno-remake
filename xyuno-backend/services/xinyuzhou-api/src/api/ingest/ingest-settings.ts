import type express from 'express';
import { BusinessError } from '../errors.js';
import { legacyAsync } from '../failures.js';
import { sendEnvelope } from '../internal-envelope.js';
import type { AdminRequest } from '../router.js';
import type { IngestSettingsService } from '../../business/ingest/ingest-settings.js';
/** Operator page "系统配置 → 数据接入". */
export const dataAccessSettingsPath = /^\/admin\/v1\/product\/data-access\/settings\/?$/;
export function dataAccessSettingsAdmin(service: IngestSettingsService, input: AdminRequest) {
    return legacyAsync(async () => {
        if (input.method === 'GET') return service.read(input.actor);
        if (input.method === 'PATCH') return service.change(input.actor, (input.body ?? {}) as Record<string, unknown>);
        throw new BusinessError(405, 'method_not_allowed', '不支持该操作。', { allow: ['GET', 'PATCH'] });
    });
}
/** The Client worker polls this through the communication node (client-to-business). */
export function registerIngestSettings(app: express.Express, service: IngestSettingsService, ready: () => Promise<void>) {
    app.get('/internal/v1/ingest/settings', async (_req, res) => {
        await ready();
        sendEnvelope(res.set('Cache-Control', 'no-store'), await legacyAsync(() => service.forClient()));
    });
}
