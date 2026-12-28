import express from 'express';
import { BusinessError, requireValue } from '../errors.js';
import { legacyAsync } from '../failures.js';
import { sendEnvelope } from '../internal-envelope.js';
import { peerNode, peerNodeHeader } from '../cases/archive-listener.js';
import type { AdminRequest } from '../router.js';
import type { IngestMetrics } from '../../business/ingest/ingest-metrics.js';
export const dataAccessStatusPath = /^\/admin\/v1\/product\/data-access\/status\/?$/;
export function dataAccessStatusAdmin(service: IngestMetrics, input: AdminRequest) {
    return legacyAsync(async () => {
        if (input.method !== 'GET') throw new BusinessError(405, 'method_not_allowed', '不支持该操作。', { allow: ['GET'] });
        return service.status(input.actor);
    });
}
/** Statistics and delivery checkpoints from the Client, through the communication node (client-to-business). */
export function registerIngestMetrics(app: express.Express, service: IngestMetrics, ready: () => Promise<void>) {
    const items = (req: express.Request) => {
        requireValue(req.body && typeof req.body === 'object' && !Array.isArray(req.body) && Object.keys(req.body).every(key => key === 'items'),
            'invalid_request', '请求内容无效。');
        return req.body.items as unknown;
    };
    // Direct loopback connections in local development carry no verified node.
    const node = (req: express.Request) => peerNode(req.get(peerNodeHeader)) ?? 'local';
    app.post('/internal/v1/ingest/metrics', express.json({ limit: '1mb' }), async (req, res) => {
        const body = items(req), sender = node(req);
        await ready();
        const results = await legacyAsync(() => service.receive(body, sender, req.query.dry_run === '1'));
        sendEnvelope(res, { results });
    });
    app.post('/internal/v1/ingest/checkpoints', express.json({ limit: '256kb' }), async (req, res) => {
        const body = items(req), sender = node(req);
        await ready();
        const results = await legacyAsync(() => service.receiveCheckpoints(body, sender));
        sendEnvelope(res, { results });
    });
}
